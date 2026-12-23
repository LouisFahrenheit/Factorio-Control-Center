import {
  Controller,
  Post,
  Get,
  Delete,
  Patch,
  Put,
  Body,
  Param,
  Req,
  Res,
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
  ApiConsumes,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { unlinkSync } from 'fs';
import { diskUpload, UPLOAD_LIMITS } from '../common/upload.config';
import { AdminGuard } from '../auth/admin.guard';
import { AuthGuard, AUTH_USER_KEY } from '../auth/auth.guard';
import type { SessionUser } from '../common/types';
import { safeStr } from '../common/trim.util';
import { BackupService } from './backup.service';
import type { BackupOptions, RestoreOptions } from './backup.service';
import { BackupSchedulerService } from './backup-scheduler.service';

@ApiTags('Backup')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard, AdminGuard)
@Controller('api/backup')
export class BackupController {
  constructor(
    private readonly backups: BackupService,
    private readonly scheduler: BackupSchedulerService,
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
    const items = await this.backups.listBackups();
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
  download(@Req() req: Request, @Param('id') id: string, @Res() res: Response) {
    this.requireAdmin(req);
    const p = this.backups.getBackupPath(id);
    return res.download(p, id);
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
  remove(@Req() req: Request, @Param('id') id: string) {
    this.requireAdmin(req);
    this.backups.deleteBackup(id);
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
