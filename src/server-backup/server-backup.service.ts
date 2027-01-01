import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { existsSync, rmSync } from 'fs';
import { CloudBackupService } from '../cloud-backup/cloud-backup.service';
import type { BackupDeleteScope } from '../cloud-backup/cloud-backup.types';
import { PathsService } from '../config/paths.service';
import { FccConfigService } from '../config/fcc-config.service';
import { InstancesService } from '../instances/instances.service';
import { AuditLogService } from '../maintenance/audit-log.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ModSettingsSchemaService } from '../ops/files/mod-settings-schema.service';
import { InstanceHistoryService } from '../ops/instance-history.service';
import { ModPortalService } from '../ops/mod-portal/mod-portal.service';
import { RuntimeService } from '../ops/runtime.service';
import { SaveInspectService } from '../ops/save-inspect/save-inspect.service';
import { safeTrim } from '../common/trim.util';
import { ServerBackupPolicy } from './server-backup-policy.entity';
import { ServerBackupRecord } from './server-backup-record.entity';
import { ServerBackupCreateOps } from './server-backup-create.service';
import {
  filterAndSummarizeBackupRecords,
  mapBackupPolicyToDto,
  mapBackupRecordToDto,
} from './server-backup-dto.util';
import { ServerBackupRestoreOps } from './server-backup-restore.service';
import { ServerBackupVaultOps } from './server-backup-vault.service';
import type {
  InstanceBackupCheckState,
  RunInstanceBackupOptions,
  RunInstanceBackupResult,
  ServerBackupInspectResult,
  ServerBackupPolicyDto,
  ServerBackupRecordDto,
  ServerBackupRestoreOptions,
  ServerBackupSection,
  UploadServerBackupOptions,
} from './server-backup.types';

@Injectable()
export class ServerBackupService implements OnModuleInit {
  private readonly log = new Logger(ServerBackupService.name);
  private readonly instanceLocks = new Map<string, Promise<void>>();
  private readonly restoringInstances = new Set<string>();
  private readonly restoringRecordIds = new Set<string>();
  private readonly checkStates = new Map<string, InstanceBackupCheckState>();
  private readonly vaultOps: ServerBackupVaultOps;
  private readonly createOps: ServerBackupCreateOps;
  private readonly restoreOps: ServerBackupRestoreOps;

  constructor(
    @InjectRepository(ServerBackupRecord)
    private readonly recordRepo: Repository<ServerBackupRecord>,
    @InjectRepository(ServerBackupPolicy)
    private readonly policyRepo: Repository<ServerBackupPolicy>,
    private readonly paths: PathsService,
    private readonly config: FccConfigService,
    private readonly instances: InstancesService,
    private readonly runtime: RuntimeService,
    private readonly saveInspect: SaveInspectService,
    private readonly portal: ModPortalService,
    private readonly modSettingsSchema: ModSettingsSchemaService,
    private readonly auditLog: AuditLogService,
    private readonly notifications: NotificationsService,
    @Optional()
    private readonly instanceHistory?: InstanceHistoryService,
    @Optional()
    private readonly cloudBackups?: CloudBackupService,
  ) {
    this.vaultOps = new ServerBackupVaultOps({
      log: this.log,
      recordRepo: this.recordRepo,
      policyRepo: this.policyRepo,
      paths: this.paths,
      instances: this.instances,
      saveInspect: this.saveInspect,
      portal: this.portal,
      auditLog: this.auditLog,
      restoringRecordIds: this.restoringRecordIds,
      cloudBackups: this.cloudBackups,
    });
    this.createOps = new ServerBackupCreateOps({
      log: this.log,
      recordRepo: this.recordRepo,
      instances: this.instances,
      runtime: this.runtime,
      saveInspect: this.saveInspect,
      portal: this.portal,
      auditLog: this.auditLog,
      notifications: this.notifications,
      checkStates: this.checkStates,
      vaultOps: this.vaultOps,
      cloudBackups: this.cloudBackups,
    });
    this.restoreOps = new ServerBackupRestoreOps({
      log: this.log,
      config: this.config,
      instances: this.instances,
      runtime: this.runtime,
      portal: this.portal,
      modSettingsSchema: this.modSettingsSchema,
      auditLog: this.auditLog,
      instanceHistory: this.instanceHistory,
      restoringInstances: this.restoringInstances,
      restoringRecordIds: this.restoringRecordIds,
      vaultOps: this.vaultOps,
      cloudBackups: this.cloudBackups,
      getRecordByIdOrThrow: (id) => this.getRecordByIdOrThrow(id),
      withInstanceLock: (instanceId, fn) =>
        this.withInstanceLock(instanceId, fn),
      runInstanceBackupUnlocked: (item, opts) =>
        this.createOps.runInstanceBackupUnlocked(item, opts),
    });
  }

  async onModuleInit(): Promise<void> {
    await this.reconcileDiskAndDb();
  }

  private async withInstanceLock<T>(
    instanceId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = this.instanceLocks.get(instanceId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => gate);
    this.instanceLocks.set(instanceId, chained);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.instanceLocks.get(instanceId) === chained) {
        this.instanceLocks.delete(instanceId);
      }
    }
  }

  isInstanceBusy(instanceId: string): boolean {
    return this.instanceLocks.has(instanceId);
  }

  isRestoringInstance(instanceId: string): boolean {
    return this.restoringInstances.has(instanceId);
  }

  getCheckStates(): Record<string, InstanceBackupCheckState> {
    return Object.fromEntries(this.checkStates.entries());
  }

  instanceVaultDir(instanceId: string): string {
    return this.vaultOps.instanceVaultDir(instanceId);
  }

  mapRecordToDto(rec: ServerBackupRecord): ServerBackupRecordDto {
    return mapBackupRecordToDto(
      rec,
      this.instances.getById(rec.sourceInstanceId),
    );
  }

  mapPolicyToDto(
    pol: ServerBackupPolicy,
    readOnlyForCaller = false,
  ): ServerBackupPolicyDto {
    return mapBackupPolicyToDto(pol, readOnlyForCaller);
  }

  async listRecords(filters?: {
    allowedInstanceIds?: string[] | null;
    instanceId?: string;
    pinnedOnly?: boolean;
    triggerType?: string;
    section?: ServerBackupSection;
    search?: string;
  }): Promise<{
    items: ServerBackupRecordDto[];
    totalVaultBytes: number;
    pinnedCount: number;
  }> {
    const all = await this.recordRepo.find({
      order: { createdAt: 'DESC' },
    });
    const base = filterAndSummarizeBackupRecords(
      all,
      (id) => this.instances.getById(id),
      filters,
    );
    if (!this.cloudBackups || base.items.length === 0) {
      return base;
    }
    const replicaMap = await this.cloudBackups.getReplicasSummaryMap(
      'server',
      base.items.map((x) => x.id),
    );
    return {
      ...base,
      items: base.items.map((item) => ({
        ...item,
        cloudReplicas: replicaMap.get(item.id) ?? [],
      })),
    };
  }

  async countInstanceBackups(instanceId: string): Promise<{
    count: number;
    totalBytes: number;
  }> {
    const rows = await this.recordRepo.find({
      where: { sourceInstanceId: instanceId },
    });
    return {
      count: rows.length,
      totalBytes: rows.reduce(
        (sum, r) => sum + Number(r.totalSizeBytes || 0),
        0,
      ),
    };
  }

  uploadBackup(
    opts: UploadServerBackupOptions,
  ): Promise<ServerBackupRecordDto> {
    return this.vaultOps.uploadBackup(
      opts,
      (instanceId, fn) => this.withInstanceLock(instanceId, fn),
      (params) => this.createOps.commitBackupArtifacts(params),
    );
  }

  async runInstanceBackup(
    opts: RunInstanceBackupOptions,
  ): Promise<RunInstanceBackupResult> {
    const item = this.instances.getById(opts.instanceId);
    if (!item) {
      return {
        instanceId: opts.instanceId,
        instanceName: opts.instanceId,
        status: 'failed',
        error: 'instance_not_found',
      };
    }

    return this.withInstanceLock(item.id, () =>
      this.createOps.runInstanceBackupUnlocked(item, opts),
    );
  }

  pruneInstanceBackups(instanceId: string): Promise<number> {
    return this.withInstanceLock(instanceId, () =>
      this.vaultOps.pruneInstanceBackupsUnlocked(instanceId),
    );
  }

  async setPin(
    id: string,
    pinned: boolean,
    pinNoteRaw?: string,
    actor?: string,
  ): Promise<ServerBackupRecordDto> {
    const rec = await this.recordRepo.findOneBy({ id });
    if (!rec) throw new NotFoundException('backup_not_found');

    rec.pinned = Boolean(pinned);
    if (pinNoteRaw !== undefined) {
      rec.pinNote = safeTrim(pinNoteRaw).slice(0, 200);
    } else if (!rec.pinned) {
      rec.pinNote = '';
    }
    await this.recordRepo.save(rec);
    this.vaultOps.syncMetaDiskFromEntity(rec);

    this.auditLog.record({
      event_kind: rec.pinned ? 'server_backup_pin' : 'server_backup_unpin',
      instance_id: rec.sourceInstanceId,
      instance_name: rec.sourceServerName,
      actor,
      trigger: 'manual',
      success: true,
      detail: {
        message: `${rec.pinned ? 'Pinned' : 'Unpinned'} backup "${rec.displayName}"`,
        backup_id: rec.id,
        display_name: rec.displayName,
        pin_note: rec.pinNote,
      },
    });

    return this.mapRecordToDto(rec);
  }

  async renameBackup(
    id: string,
    newNameRaw: string,
    actor?: string,
  ): Promise<ServerBackupRecordDto> {
    const rec = await this.recordRepo.findOneBy({ id });
    if (!rec) throw new NotFoundException('backup_not_found');

    const clean = safeTrim(newNameRaw).slice(0, 120);
    if (!clean) throw new BadRequestException('invalid_backup_name');

    const oldName = rec.displayName;
    rec.displayName = clean;
    await this.recordRepo.save(rec);
    this.vaultOps.syncMetaDiskFromEntity(rec);

    this.auditLog.record({
      event_kind: 'server_backup_rename',
      instance_id: rec.sourceInstanceId,
      instance_name: rec.sourceServerName,
      actor,
      trigger: 'manual',
      success: true,
      detail: {
        message: `Renamed backup "${oldName}" → "${clean}"`,
        backup_id: rec.id,
        from: oldName,
        to: clean,
      },
    });

    return this.mapRecordToDto(rec);
  }

  async deleteBackup(
    id: string,
    confirmPinned = false,
    actor?: string,
    scope: BackupDeleteScope = 'everywhere',
  ): Promise<void> {
    const rec = await this.recordRepo.findOneBy({ id });
    if (!rec) throw new NotFoundException('backup_not_found');
    if (rec.pinned && !confirmPinned) {
      throw new BadRequestException('backup_pinned_confirm_required');
    }

    await this.withInstanceLock(rec.sourceInstanceId, async () => {
      this.vaultOps.deleteRecordFilesFromDisk(rec);
      const cloudRes = this.cloudBackups
        ? await this.cloudBackups.handleBackupDeletion('server', rec.id, scope)
        : { keptBidirectionalReplicas: 0 };

      if (scope === 'local_only' && cloudRes.keptBidirectionalReplicas > 0) {
        rec.hasLocalFiles = false;
        await this.recordRepo.save(rec);
      } else {
        await this.recordRepo.delete(rec.id);
      }
    });

    this.auditLog.record({
      event_kind: 'server_backup_delete',
      instance_id: rec.sourceInstanceId,
      instance_name: rec.sourceServerName,
      actor,
      trigger: 'manual',
      success: true,
      detail: {
        message: `Deleted backup "${rec.displayName}" (${scope})`,
        backup_id: rec.id,
        display_name: rec.displayName,
        was_pinned: rec.pinned,
        scope,
      },
    });
  }

  purgeInstanceBackups(instanceId: string): Promise<number> {
    return this.withInstanceLock(instanceId, async () => {
      const rows = await this.recordRepo.find({
        where: { sourceInstanceId: instanceId },
      });
      const dir = this.instanceVaultDir(instanceId);
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
      }
      if (rows.length > 0) {
        await this.recordRepo.delete(rows.map((r) => r.id));
      }
      return rows.length;
    });
  }

  async getRecordByIdOrThrow(id: string): Promise<ServerBackupRecord> {
    const rec = await this.recordRepo.findOneBy({ id });
    if (!rec) throw new NotFoundException('backup_not_found');
    return rec;
  }

  async ensureRecordLocalFiles(rec: ServerBackupRecord): Promise<void> {
    if (this.cloudBackups) {
      await this.cloudBackups.ensureServerBackupLocalFiles(rec);
    }
  }

  getSaveDownloadFile(rec: ServerBackupRecord): {
    filePath: string;
    downloadName: string;
  } {
    return this.vaultOps.getSaveDownloadFile(rec);
  }

  getConfigsDownloadPayload(
    rec: ServerBackupRecord,
    isAdminUser: boolean,
  ): {
    filePath?: string;
    buffer?: Buffer;
    downloadName: string;
  } {
    return this.vaultOps.getConfigsDownloadPayload(rec, isAdminUser);
  }

  getModsDownloadFile(rec: ServerBackupRecord): {
    filePath: string;
    downloadName: string;
  } {
    return this.vaultOps.getModsDownloadFile(rec);
  }

  inspectForTarget(
    backupId: string,
    targetInstanceIdRaw?: string,
    uiLangRaw?: string,
  ): Promise<ServerBackupInspectResult> {
    return this.restoreOps.inspectForTarget(
      backupId,
      targetInstanceIdRaw,
      uiLangRaw,
    );
  }

  restoreBackup(
    backupId: string,
    opts: ServerBackupRestoreOptions,
  ): Promise<{
    ok: true;
    targetInstanceId: string;
    targetServerName: string;
    restoredSections: ServerBackupSection[];
    restoredSaveName: string | null;
    downloadedMods: string[];
    restarted: boolean;
  }> {
    return this.restoreOps.restoreBackup(backupId, opts);
  }

  reconcileDiskAndDb(): Promise<{ recovered: number; removed: number }> {
    return this.vaultOps.reconcileDiskAndDb();
  }
}
