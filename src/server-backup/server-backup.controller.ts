import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { existsSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import type { Request, Response } from 'express';
import { AuthGuard, AUTH_USER_KEY } from '../auth/auth.guard';
import type { BackupDeleteScope } from '../cloud-backup/cloud-backup.types';
import type { SessionUser } from '../common/types';
import { safeTrim } from '../common/trim.util';
import { UPLOAD_LIMITS } from '../common/upload.config';
import { ServerBackupService } from './server-backup.service';
import {
  ServerBackupSchedulerService,
  type PolicyCallerContext,
} from './server-backup-scheduler.service';
import type {
  RestorePostAction,
  ServerBackupSection,
} from './server-backup.types';

@ApiTags('Server Backups')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard)
@Controller('api/server-backups')
export class ServerBackupController {
  constructor(
    private readonly backups: ServerBackupService,
    private readonly scheduler: ServerBackupSchedulerService,
  ) {}

  private caller(req: Request): PolicyCallerContext {
    const user = (req as Request & { [AUTH_USER_KEY]?: SessionUser })[
      AUTH_USER_KEY
    ];
    if (!user) throw new ForbiddenException('unauthorized');

    const isAdmin = String(user.role || '') === 'administrator';
    const hasMaintTab =
      isAdmin ||
      (Array.isArray(user.tabs) && user.tabs.includes('maintenance'));
    if (!hasMaintTab) {
      throw new ForbiddenException('backup_access_denied');
    }

    return {
      username: String(user.username || ''),
      isAdmin,
      allowedInstanceIds: Array.isArray(user.instance_ids)
        ? user.instance_ids
        : [],
      actor: user.username ? `User: ${user.username}` : 'Web',
    };
  }

  private assertCanAccessInstance(
    caller: PolicyCallerContext,
    instanceId: string,
  ): void {
    if (caller.isAdmin) return;
    if (caller.allowedInstanceIds.includes('*')) return;
    if (!caller.allowedInstanceIds.includes(instanceId)) {
      throw new ForbiddenException('forbidden_instance');
    }
  }

  @Get()
  @ApiOperation({ summary: 'List server backups with vault summary' })
  @ApiQuery({ name: 'instance_id', required: false })
  @ApiQuery({ name: 'pinned', required: false })
  @ApiQuery({ name: 'trigger_type', required: false })
  @ApiQuery({ name: 'section', required: false })
  @ApiQuery({ name: 'q', required: false })
  async list(
    @Req() req: Request,
    @Query('instance_id') instanceId?: string,
    @Query('pinned') pinned?: string,
    @Query('trigger_type') triggerType?: string,
    @Query('section') section?: string,
    @Query('q') q?: string,
  ) {
    const c = this.caller(req);
    const iid = safeTrim(instanceId);
    if (iid) this.assertCanAccessInstance(c, iid);

    const validSection: ServerBackupSection | undefined =
      section === 'save' ||
      section === 'mod_config' ||
      section === 'mods_full' ||
      section === 'server_config'
        ? section
        : undefined;

    const data = await this.backups.listRecords({
      allowedInstanceIds: c.isAdmin ? null : c.allowedInstanceIds,
      instanceId: iid || undefined,
      pinnedOnly: pinned === '1' || pinned === 'true',
      triggerType: safeTrim(triggerType) || undefined,
      section: validSection,
      search: q,
    });

    return {
      ok: true,
      ...data,
      checkStates: this.backups.getCheckStates(),
    };
  }

  @Post('reconcile')
  @ApiOperation({ summary: 'Reconcile vault files on disk with SQLite' })
  async reconcile(@Req() req: Request) {
    this.caller(req);
    const stats = await this.backups.reconcileDiskAndDb();
    return { ok: true, ...stats };
  }

  @Get('instance-stats/:instanceId')
  @ApiOperation({ summary: 'Count archived backups for an instance' })
  async instanceStats(
    @Req() req: Request,
    @Param('instanceId') instanceId: string,
  ) {
    const c = this.caller(req);
    this.assertCanAccessInstance(c, instanceId);
    const stats = await this.backups.countInstanceBackups(instanceId);
    return { ok: true, ...stats };
  }

  @Post('run')
  @ApiOperation({ summary: 'Run manual backup for one or more servers' })
  async runManual(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const c = this.caller(req);
    const rawIds: string[] = Array.isArray(body.instanceIds)
      ? (body.instanceIds as unknown[]).map((x) => safeTrim(x)).filter(Boolean)
      : safeTrim(body.instanceId)
        ? [safeTrim(body.instanceId)]
        : [];

    if (rawIds.length === 0) {
      throw new BadRequestException('instance_id_required');
    }
    for (const iid of rawIds) {
      this.assertCanAccessInstance(c, iid);
    }

    const storageTargetIds = Array.isArray(body.storageTargetIds)
      ? (body.storageTargetIds as unknown[])
          .map((x) => safeTrim(x))
          .filter(Boolean)
      : undefined;

    const results = [];
    for (const iid of rawIds) {
      const res = await this.backups.runInstanceBackup({
        instanceId: iid,
        triggerType: 'manual',
        includeSave: body.includeSave !== false,
        includeModConfig: body.includeModConfig !== false,
        modBackupMode:
          safeTrim(body.modBackupMode) === 'full_folder'
            ? 'full_folder'
            : 'config_only',
        includeServerConfig: body.includeServerConfig !== false,
        explicitSaveName: safeTrim(body.explicitSaveName) || undefined,
        skipIfUnchanged: Boolean(body.skipIfUnchanged),
        force: body.skipIfUnchanged !== true,
        customLabel: safeTrim(body.customLabel) || undefined,
        actor: c.actor,
        ...(storageTargetIds?.length ? { storageTargetIds } : {}),
      });
      results.push(res);
    }

    return { ok: true, results };
  }

  @Post('upload')
  @UseInterceptors(
    FilesInterceptor('files', 3, {
      dest: tmpdir(),
      limits: { fileSize: UPLOAD_LIMITS.modpack },
    }),
  )
  @ApiOperation({
    summary:
      'Upload Factorio save (.zip), config archive (.configs.zip), and/or full mods archive (.mods.zip)',
  })
  @ApiConsumes('multipart/form-data')
  async upload(
    @Req() req: Request,
    @UploadedFiles()
    files?: { path: string; originalname: string; size: number }[],
    @Body() body?: Record<string, unknown>,
  ) {
    const uploaded = Array.isArray(files) ? files : [];
    try {
      const c = this.caller(req);
      const instanceId = safeTrim(body?.instanceId);
      if (!instanceId) {
        throw new BadRequestException('instance_id_required');
      }
      this.assertCanAccessInstance(c, instanceId);

      const pinnedRaw = body?.pinned;
      const pinned =
        pinnedRaw === true || pinnedRaw === 'true' || pinnedRaw === '1';

      const record = await this.backups.uploadBackup({
        instanceId,
        files: uploaded.map((f) => ({
          path: f.path,
          originalname: f.originalname,
        })),
        customLabel: safeTrim(body?.customLabel) || undefined,
        pinned,
        pinNote: safeTrim(body?.pinNote) || undefined,
        actor: c.actor,
      });

      return { ok: true, record };
    } finally {
      for (const f of uploaded) {
        try {
          if (f?.path && existsSync(f.path)) unlinkSync(f.path);
        } catch {
          /* ignore temp cleanup errors */
        }
      }
    }
  }

  @Get('policies')
  @ApiOperation({ summary: 'List automatic server backup policies' })
  async listPolicies(@Req() req: Request) {
    const c = this.caller(req);
    const items = await this.scheduler.listPolicies(c);
    return { ok: true, items };
  }

  @Post('policies')
  @ApiOperation({ summary: 'Create an automatic server backup policy' })
  async createPolicy(
    @Req() req: Request,
    @Body() body: Record<string, unknown>,
  ) {
    const c = this.caller(req);
    const policy = await this.scheduler.createPolicy(body, c);
    return { ok: true, policy };
  }

  @Put('policies/:id')
  @ApiOperation({ summary: 'Update an automatic server backup policy' })
  async updatePolicy(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = this.caller(req);
    const policy = await this.scheduler.updatePolicy(id, body, c);
    return { ok: true, policy };
  }

  @Delete('policies/:id')
  @ApiOperation({ summary: 'Delete an automatic server backup policy' })
  async deletePolicy(@Req() req: Request, @Param('id') id: string) {
    const c = this.caller(req);
    await this.scheduler.deletePolicy(id, c);
    return { ok: true };
  }

  @Post('policies/:id/run-now')
  @ApiOperation({ summary: 'Execute a server backup policy immediately' })
  async runPolicyNow(@Req() req: Request, @Param('id') id: string) {
    const c = this.caller(req);
    const out = await this.scheduler.runPolicyNow(id, c);
    return { ok: true, ...out };
  }

  @Patch(':id/pin')
  @ApiOperation({ summary: 'Pin or unpin a server backup' })
  async setPin(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { pinned?: boolean; pinNote?: string },
  ) {
    const c = this.caller(req);
    const rec = await this.backups.getRecordByIdOrThrow(id);
    this.assertCanAccessInstance(c, rec.sourceInstanceId);

    const updated = await this.backups.setPin(
      id,
      Boolean(body.pinned),
      body.pinNote,
      c.actor,
    );
    return { ok: true, record: updated };
  }

  @Patch(':id/rename')
  @ApiOperation({ summary: 'Rename a server backup display name' })
  async rename(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { displayName?: string },
  ) {
    const c = this.caller(req);
    const rec = await this.backups.getRecordByIdOrThrow(id);
    this.assertCanAccessInstance(c, rec.sourceInstanceId);

    const updated = await this.backups.renameBackup(
      id,
      safeTrim(body.displayName),
      c.actor,
    );
    return { ok: true, record: updated };
  }

  @Get(':id/inspect')
  @ApiOperation({
    summary: 'Inspect backup compatibility and mod diff against target server',
  })
  @ApiQuery({ name: 'target_instance_id', required: false })
  async inspect(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('target_instance_id') targetInstanceId?: string,
  ) {
    const c = this.caller(req);
    const rec = await this.backups.getRecordByIdOrThrow(id);
    this.assertCanAccessInstance(c, rec.sourceInstanceId);

    const tid = safeTrim(targetInstanceId);
    if (tid) this.assertCanAccessInstance(c, tid);

    const uiLang = String(req.headers['x-fcc-ui-lang'] || '').slice(0, 12);
    return this.backups.inspectForTarget(id, tid || undefined, uiLang);
  }

  @Post(':id/restore')
  @ApiOperation({
    summary: 'Restore server backup into its original or any permitted server',
  })
  async restore(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const c = this.caller(req);
    const rec = await this.backups.getRecordByIdOrThrow(id);
    this.assertCanAccessInstance(c, rec.sourceInstanceId);

    const targetId = safeTrim(body.targetInstanceId) || rec.sourceInstanceId;
    this.assertCanAccessInstance(c, targetId);

    const rawPost = safeTrim(body.postAction);
    const postAction: RestorePostAction =
      rawPost === 'set_launch' || rawPost === 'restart_server'
        ? rawPost
        : 'none';

    return this.backups.restoreBackup(id, {
      targetInstanceId: targetId,
      restoreSave: Boolean(body.restoreSave),
      restoreModConfig: Boolean(body.restoreModConfig),
      restoreServerConfig: Boolean(body.restoreServerConfig),
      targetSaveName: safeTrim(body.targetSaveName) || undefined,
      overwriteSave: Boolean(body.overwriteSave),
      createPreRestoreBackup: body.createPreRestoreBackup !== false,
      restoreFullModsFolder: body.restoreFullModsFolder !== false,
      clearExistingMods: body.clearExistingMods !== false,
      downloadMissingMods: body.downloadMissingMods !== false,
      preserveTargetIdentity: body.preserveTargetIdentity !== false,
      postAction,
      actor: c.actor,
    });
  }

  @Get(':id/download-save')
  @ApiOperation({ summary: 'Download pure Factorio save (.zip) from backup' })
  @ApiParam({ name: 'id', description: 'Backup UUID' })
  async downloadSave(
    @Req() req: Request,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const c = this.caller(req);
    const rec = await this.backups.getRecordByIdOrThrow(id);
    this.assertCanAccessInstance(c, rec.sourceInstanceId);
    if (typeof this.backups.ensureRecordLocalFiles === 'function') {
      await this.backups.ensureRecordLocalFiles(rec);
    }

    const { filePath, downloadName } = this.backups.getSaveDownloadFile(rec);
    return res.download(filePath, downloadName);
  }

  @Get(':id/download-configs')
  @ApiOperation({ summary: 'Download server and mod configuration (.zip)' })
  @ApiParam({ name: 'id', description: 'Backup UUID' })
  async downloadConfigs(
    @Req() req: Request,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const c = this.caller(req);
    const rec = await this.backups.getRecordByIdOrThrow(id);
    this.assertCanAccessInstance(c, rec.sourceInstanceId);
    if (typeof this.backups.ensureRecordLocalFiles === 'function') {
      await this.backups.ensureRecordLocalFiles(rec);
    }

    const payload = this.backups.getConfigsDownloadPayload(rec, c.isAdmin);
    if (payload.filePath) {
      return res.download(
        payload.filePath,
        downloadNameOrDefault(payload.downloadName),
      );
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(payload.downloadName)}"`,
    );
    return res.send(payload.buffer);
  }

  @Get(':id/download-mods')
  @ApiOperation({ summary: 'Download full mods folder archive (.mods.zip)' })
  @ApiParam({ name: 'id', description: 'Backup UUID' })
  async downloadMods(
    @Req() req: Request,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const c = this.caller(req);
    const rec = await this.backups.getRecordByIdOrThrow(id);
    this.assertCanAccessInstance(c, rec.sourceInstanceId);
    if (typeof this.backups.ensureRecordLocalFiles === 'function') {
      await this.backups.ensureRecordLocalFiles(rec);
    }

    const { filePath, downloadName } = this.backups.getModsDownloadFile(rec);
    return res.download(filePath, downloadName);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a server backup' })
  @ApiQuery({ name: 'confirm_pinned', required: false })
  @ApiQuery({ name: 'scope', required: false })
  async remove(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('confirm_pinned') confirmPinned?: string,
    @Query('scope') scopeRaw?: string,
  ) {
    const c = this.caller(req);
    const rec = await this.backups.getRecordByIdOrThrow(id);
    this.assertCanAccessInstance(c, rec.sourceInstanceId);

    const scope: BackupDeleteScope =
      safeTrim(scopeRaw) === 'local_only' ? 'local_only' : 'everywhere';

    await this.backups.deleteBackup(
      id,
      confirmPinned === '1' || confirmPinned === 'true',
      c.actor,
      scope,
    );
    return { ok: true };
  }
}

function downloadNameOrDefault(name: string): string {
  return name || 'configs.zip';
}
