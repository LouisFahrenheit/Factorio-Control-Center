import {
  Controller,
  Post,
  Get,
  Delete,
  Patch,
  Put,
  Body,
  Param,
  Query,
  Req,
  Res,
  Optional,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiConsumes,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { unlinkSync } from 'fs';
import { diskUpload, UPLOAD_LIMITS } from '../common/upload.config';
import { AdminGuard } from '../auth/admin.guard';
import { AuthGuard, AUTH_USER_KEY } from '../auth/auth.guard';
import { CloudBackupService } from '../cloud-backup/cloud-backup.service';
import type { BackupDeleteScope } from '../cloud-backup/cloud-backup.types';
import type { SessionUser } from '../common/types';
import { safeStr, safeTrim } from '../common/trim.util';
import { BackupService } from './backup.service';
import type {
  BackupEntry,
  BackupOptions,
  RestoreOptions,
} from './backup.service';
import { BackupSchedulerService } from './backup-scheduler.service';

@ApiTags('Backup')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard, AdminGuard)
@Controller('api/backup')
export class BackupController {
  constructor(
    private readonly backups: BackupService,
    private readonly scheduler: BackupSchedulerService,
    @Optional()
    private readonly cloudBackups?: CloudBackupService,
  ) {}

  private requireAdmin(req: Request) {
    const user = (req as Request & { [AUTH_USER_KEY]?: SessionUser })[
      AUTH_USER_KEY
    ];
    if (String(user?.role ?? '') !== 'administrator')
      throw new ForbiddenException('admin_required');
  }

  @Get('list')
  @ApiOperation({ summary: 'List all backups' })
  async list(@Req() req: Request) {
    this.requireAdmin(req);
    const localItems = await this.backups.listBackups();
    if (!this.cloudBackups) {
      return { ok: true, items: localItems };
    }

    const localIdSet = new Set(localItems.map((x) => x.id));
    const cloudOnly =
      await this.cloudBackups.listCloudOnlyPanelBackups(localIdSet);
    const merged: BackupEntry[] = [
      ...localItems.map((x) => ({ ...x, hasLocalFiles: true })),
      ...cloudOnly.map((x) => ({ ...x, hasLocalFiles: false })),
    ];
    merged.sort((a, b) => {
      const ta = new Date(a.createdAt).getTime() || 0;
      const tb = new Date(b.createdAt).getTime() || 0;
      return tb - ta;
    });
    const replicaMap = await this.cloudBackups.getReplicasSummaryMap(
      'panel',
      merged.map((x) => x.id),
    );
    const items = merged.map((item) => ({
      ...item,
      cloudReplicas: replicaMap.get(item.id) ?? [],
    }));
    return { ok: true, items };
  }

  @Get('status')
  @ApiOperation({ summary: 'Get current backup creation status' })
  status(@Req() req: Request) {
    this.requireAdmin(req);
    return { ok: true, creating: this.backups.isCreating };
  }

  @Post('create')
  @ApiOperation({ summary: 'Create a new panel backup' })
  async create(@Req() req: Request, @Body() body: BackupOptions) {
    this.requireAdmin(req);
    const entry = await this.backups.createBackup({
      includeMetrics: !!body.includeMetrics,
      includeLogs: !!body.includeLogs,
      type: body.type === 'auto' ? 'auto' : 'manual',
    });
    if (
      this.cloudBackups &&
      Array.isArray(body.storageTargetIds) &&
      body.storageTargetIds.length > 0
    ) {
      await this.cloudBackups.enqueuePanelBackup(entry, body.storageTargetIds);
    }
    return { ok: true, entry };
  }

  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', diskUpload(UPLOAD_LIMITS.panelBackup)),
  )
  @ApiOperation({ summary: 'Upload a backup ZIP file' })
  @ApiConsumes('multipart/form-data')
  async upload(
    @Req() req: Request,
    @UploadedFile() file?: { originalname: string; path: string },
  ) {
    try {
      this.requireAdmin(req);
      if (!file?.path) throw new BadRequestException('backup_upload_empty');
      const entry = await this.backups.saveUploadedBackup(file);
      return { ok: true, entry };
    } finally {
      if (file?.path) {
        try {
          unlinkSync(file.path);
        } catch {
          /* ignore */
        }
      }
    }
  }

  @Get(':id/download')
  @ApiOperation({ summary: 'Download a backup ZIP file' })
  @ApiParam({ name: 'id', description: 'Backup filename' })
  download(
    @Req() req: Request,
    @Param('id') id: string,
    @Res() res: Response,
  ): void {
    this.requireAdmin(req);
    if (!this.cloudBackups) {
      const p = this.backups.getBackupPath(id);
      res.download(p, id);
      return;
    }
    void this.cloudBackups
      .ensurePanelBackupLocalFile(id)
      .then((p) => {
        res.download(p, id);
      })
      .catch((err: unknown) => {
        const status =
          typeof (err as { getStatus?: () => number })?.getStatus === 'function'
            ? (err as { getStatus: () => number }).getStatus()
            : 404;
        const message = err instanceof Error ? err.message : 'backup_not_found';
        res.status(status).json({ statusCode: status, message });
      });
  }

  @Patch(':id/pin')
  @ApiOperation({ summary: 'Pin or unpin a panel backup' })
  @ApiParam({ name: 'id', description: 'Backup filename' })
  setPin(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { pinned?: boolean; pinNote?: string },
  ) {
    this.requireAdmin(req);
    const res = this.backups.setPin(id, Boolean(body?.pinned), body?.pinNote);
    return { ok: true, id, ...res };
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a backup' })
  @ApiParam({ name: 'id', description: 'Backup filename' })
  @ApiQuery({ name: 'scope', required: false })
  remove(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('scope') scopeRaw?: string,
  ) {
    this.requireAdmin(req);
    if (!this.cloudBackups) {
      this.backups.deleteBackup(id);
      return { ok: true };
    }
    const scope: BackupDeleteScope =
      safeTrim(scopeRaw) === 'local_only' ? 'local_only' : 'everywhere';
    return this.removeWithCloud(id, scope);
  }

  private async removeWithCloud(
    id: string,
    scope: BackupDeleteScope,
  ): Promise<{ ok: true }> {
    const hasLocal =
      typeof this.backups.hasLocalBackup === 'function'
        ? this.backups.hasLocalBackup(id)
        : true;
    if (hasLocal) {
      this.backups.deleteBackup(id);
    } else if (scope === 'local_only') {
      return { ok: true };
    }
    await this.cloudBackups!.handleBackupDeletion('panel', id, scope);
    return { ok: true };
  }

  @Post(':id/restore')
  @ApiOperation({ summary: 'Restore panel from a backup (triggers restart)' })
  @ApiParam({ name: 'id', description: 'Backup filename' })
  async restore(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: RestoreOptions,
  ) {
    this.requireAdmin(req);
    if (this.cloudBackups) {
      await this.cloudBackups.ensurePanelBackupLocalFile(id);
    }
    await this.backups.restoreBackup(id, {
      mode: body.mode,
      restoreEnv: body.restoreEnv === true,
    });
    // Schedule graceful exit so Docker / PM2 restarts the process
    setTimeout(() => process.exit(0), 1500);
    return { ok: true, restarting: true };
  }

  @Get('settings')
  @ApiOperation({ summary: 'Get auto-backup settings' })
  getSettings(@Req() req: Request) {
    this.requireAdmin(req);
    return { ok: true, settings: this.scheduler.getSettings() };
  }

  @Put('settings')
  @ApiOperation({ summary: 'Update auto-backup settings' })
  async putSettings(
    @Req() req: Request,
    @Body() body: Record<string, unknown>,
  ) {
    this.requireAdmin(req);
    const s = this.scheduler.getSettings();
    const bool = (v: unknown, def: boolean) => (v === undefined ? def : !!v);
    const num = (v: unknown, def: number, min: number, max: number) => {
      const n = typeof v === 'number' ? v : parseInt(safeStr(v), 10);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
    };
    await this.scheduler.saveSettings({
      enabled: bool(body.enabled, s.enabled),
      intervalHours: num(body.intervalHours, s.intervalHours, 1, 8760),
      maxCount: num(body.maxCount, s.maxCount, 1, 100),
      includeMetrics: bool(body.includeMetrics, s.includeMetrics),
      includeLogs: bool(body.includeLogs, s.includeLogs),
    });
    return { ok: true, settings: this.scheduler.getSettings() };
  }
}
