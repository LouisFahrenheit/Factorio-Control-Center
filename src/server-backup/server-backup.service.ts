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
import { randomUUID, createHash } from 'crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import { PathsService } from '../config/paths.service';
import { FccConfigService } from '../config/fcc-config.service';
import { InstancesService } from '../instances/instances.service';
import { AuditLogService } from '../maintenance/audit-log.service';
import { NotificationsService } from '../notifications/notifications.service';
import { isValidModSettingsBuffer } from '../ops/factorio-data-codec';
import { ModSettingsSchemaService } from '../ops/files/mod-settings-schema.service';
import { InstanceHistoryService } from '../ops/instance-history.service';
import { resolveModDisplayTitlesBatch } from '../ops/mod-display-titles.util';
import { ModPortalService } from '../ops/mod-portal/mod-portal.service';
import {
  copyFileUnique,
  ensureServerSettingsFile,
  ensureServerSettingsOptionsFromWebPanel,
  gameVersion,
  installedModVersions,
  readableSaveStamp,
  safeJoin,
  safeZipName,
} from '../ops/ops-utils';
import { PathManager } from '../ops/path-manager';
import { RuntimeService } from '../ops/runtime.service';
import {
  SaveInspectService,
  saveFactorioVersionStr,
  saveModVersionStr,
  validateFactorioSaveInspect,
} from '../ops/save-inspect/save-inspect.service';
import { safeStr, safeTrim } from '../common/trim.util';
import { ServerBackupPolicy } from './server-backup-policy.entity';
import { ServerBackupRecord } from './server-backup-record.entity';
import {
  buildRedactedConfigsZipBuffer,
  collectConfigBundleFiles,
  computeModsFolderHash,
  computeRecordIdsToPrune,
  computeSaveZipContentHash,
  extractModsFolderZipStream,
  formatBackupFileTimestamp,
  inspectUploadedModsZip,
  isFactorioVersionCompatible,
  mergeServerSettingsPreservingIdentity,
  readConfigsZipEntries,
  resolveSoftestRetentionLimits,
  sanitizeBackupStem,
  streamCopyAndHashFile,
  stripBackupTimestampPrefix,
  writeConfigsZipAtomic,
  writeModsFolderZipAtomic,
} from './server-backup-archive.util';
import type {
  BackupModsSummaryItem,
  InstanceBackupCheckState,
  ModBackupMode,
  ModVersionLockEntry,
  PolicyLastRunSummary,
  RunInstanceBackupOptions,
  RunInstanceBackupResult,
  ServerBackupInspectModDiff,
  ServerBackupInspectResult,
  ServerBackupMetaDisk,
  ServerBackupPolicyDto,
  ServerBackupRecordDto,
  ServerBackupRestoreOptions,
  ServerBackupSection,
  SourceSaveMode,
  UploadServerBackupOptions,
} from './server-backup.types';

const RCON_SAVE_SETTLE_TIMEOUT_MS = 15_000;
const RCON_SAVE_POLL_MS = 250;
const RESTORE_STOP_TIMEOUT_MS = 180_000;
const RESTORE_KILL_TIMEOUT_MS = 30_000;

const ALLOWED_CONFIG_ARCHIVE_PATHS = new Set<string>([
  'mod_config/mod-list.json',
  'mod_config/mod-settings.dat',
  'mod_config/mod-versions-lock.json',
  'server_config/server-settings.json',
  'server_config/server-adminlist.json',
  'server_config/server-banlist.json',
  'server_config/server-whitelist.json',
  'server_config/announcements.json',
]);

@Injectable()
export class ServerBackupService implements OnModuleInit {
  private readonly log = new Logger(ServerBackupService.name);
  private readonly instanceLocks = new Map<string, Promise<void>>();
  private readonly restoringInstances = new Set<string>();
  private readonly restoringRecordIds = new Set<string>();
  private readonly checkStates = new Map<string, InstanceBackupCheckState>();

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
  ) {}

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
    const clean = safeTrim(instanceId).replace(/[^a-zA-Z0-9_-]/g, '');
    if (!clean) throw new BadRequestException('invalid_instance_id');
    return join(this.paths.saveBackupsDir, clean);
  }

  mapRecordToDto(rec: ServerBackupRecord): ServerBackupRecordDto {
    const inst = this.instances.getById(rec.sourceInstanceId);
    return {
      id: rec.id,
      sourceInstanceId: rec.sourceInstanceId,
      sourceServerName:
        inst?.name || rec.sourceServerName || rec.sourceInstanceId,
      sourceServerExists: Boolean(inst),
      policyId: rec.policyId,
      triggerType: rec.triggerType,
      displayName: rec.displayName,
      sections: Array.isArray(rec.sections) ? rec.sections : [],
      originalSaveName: rec.originalSaveName,
      saveFileName: rec.saveFileName,
      configFileName: rec.configFileName,
      modsFileName: rec.modsFileName ?? null,
      saveSizeBytes: Number(rec.saveSizeBytes || 0),
      configSizeBytes: Number(rec.configSizeBytes || 0),
      modsSizeBytes: Number(rec.modsSizeBytes || 0),
      totalSizeBytes: Number(rec.totalSizeBytes || 0),
      saveSha256: rec.saveSha256,
      configSha256: rec.configSha256,
      modsSha256: rec.modsSha256 ?? null,
      pinned: Boolean(rec.pinned),
      pinNote: rec.pinNote || '',
      factorioVersion: rec.factorioVersion,
      baseMod: rec.baseMod,
      modsCount: Number(rec.modsCount || 0),
      createdAt:
        rec.createdAt instanceof Date
          ? rec.createdAt.toISOString()
          : String(rec.createdAt || ''),
    };
  }

  mapPolicyToDto(
    pol: ServerBackupPolicy,
    readOnlyForCaller = false,
  ): ServerBackupPolicyDto {
    let lastSummary: PolicyLastRunSummary | null = null;
    if (pol.lastSummaryJson) {
      try {
        lastSummary = JSON.parse(pol.lastSummaryJson) as PolicyLastRunSummary;
      } catch {
        lastSummary = null;
      }
    }
    return {
      id: pol.id,
      name: pol.name,
      enabled: Boolean(pol.enabled),
      ownerScope: pol.ownerScope || 'global_admin',
      createdByUsername: pol.createdByUsername || '',
      readOnlyForCaller,
      targetMode: pol.targetMode,
      instanceIds: Array.isArray(pol.instanceIds) ? pol.instanceIds : [],
      excludeInstanceIds: Array.isArray(pol.excludeInstanceIds)
        ? pol.excludeInstanceIds
        : [],
      includeSave: Boolean(pol.includeSave),
      includeModConfig: Boolean(pol.includeModConfig),
      modBackupMode:
        pol.modBackupMode === 'full_folder' ? 'full_folder' : 'config_only',
      includeServerConfig: Boolean(pol.includeServerConfig),
      panelIncludeMetrics: Boolean(pol.panelIncludeMetrics),
      panelIncludeLogs: Boolean(pol.panelIncludeLogs),
      scheduleType: pol.scheduleType,
      intervalMinutes: Number(pol.intervalMinutes || 60),
      timeHhmm: pol.timeHhmm || '04:00',
      weekdays: Array.isArray(pol.weekdays) ? pol.weekdays : [],
      timezone: pol.timezone ?? null,
      triggerOnServerStop: Boolean(pol.triggerOnServerStop),
      triggerBeforeMaintenance: Boolean(pol.triggerBeforeMaintenance),
      onlyWhenRunning: Boolean(pol.onlyWhenRunning),
      sourceSaveMode: pol.sourceSaveMode || 'active_or_latest',
      skipIfUnchanged: Boolean(pol.skipIfUnchanged),
      snapshotConfigsWhenSaveUnchanged: Boolean(
        pol.snapshotConfigsWhenSaveUnchanged,
      ),
      maxCountPerServer: Number(pol.maxCountPerServer ?? 15),
      maxAgeDays: pol.maxAgeDays !== null ? Number(pol.maxAgeDays) : null,
      maxTotalSizeMbPerServer:
        pol.maxTotalSizeMbPerServer !== null
          ? Number(pol.maxTotalSizeMbPerServer)
          : null,
      lastRunAt: pol.lastRunAt,
      nextRunAt: pol.nextRunAt,
      lastSummary,
      createdAt:
        pol.createdAt instanceof Date
          ? pol.createdAt.toISOString()
          : String(pol.createdAt || ''),
      updatedAt:
        pol.updatedAt instanceof Date
          ? pol.updatedAt.toISOString()
          : String(pol.updatedAt || ''),
    };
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

    const allowedSet =
      filters?.allowedInstanceIds && !filters.allowedInstanceIds.includes('*')
        ? new Set(filters.allowedInstanceIds)
        : null;

    const scoped = allowedSet
      ? all.filter((r) => allowedSet.has(r.sourceInstanceId))
      : all;

    let totalVaultBytes = 0;
    let pinnedCount = 0;
    for (const r of scoped) {
      totalVaultBytes += Number(r.totalSizeBytes || 0);
      if (r.pinned) pinnedCount += 1;
    }

    const q = safeTrim(filters?.search).toLowerCase();
    const instFilter = safeTrim(filters?.instanceId);
    const trigFilter = safeTrim(filters?.triggerType);
    const secFilter = filters?.section;

    const filtered = scoped.filter((r) => {
      if (instFilter && r.sourceInstanceId !== instFilter) return false;
      if (filters?.pinnedOnly && !r.pinned) return false;
      if (trigFilter && trigFilter !== 'all' && r.triggerType !== trigFilter) {
        return false;
      }
      if (secFilter && !(r.sections || []).includes(secFilter)) return false;
      if (q) {
        const dto = this.mapRecordToDto(r);
        const hay =
          `${dto.displayName} ${dto.sourceServerName} ${dto.originalSaveName ?? ''} ${dto.pinNote} ${dto.factorioVersion ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return {
      items: filtered.map((r) => this.mapRecordToDto(r)),
      totalVaultBytes,
      pinnedCount,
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

  async uploadBackup(
    opts: UploadServerBackupOptions,
  ): Promise<ServerBackupRecordDto> {
    const item = this.instances.getById(opts.instanceId);
    if (!item) {
      throw new BadRequestException('instance_not_found');
    }
    if (!Array.isArray(opts.files) || opts.files.length === 0) {
      throw new BadRequestException('backup_upload_empty');
    }
    if (opts.files.length > 3) {
      throw new BadRequestException('srv_backup_upload_dup_part');
    }

    let saveSource: {
      tempPath: string;
      originalSaveName: string;
      factorioVersion: string | null;
      baseMod: string | null;
      saveMods: BackupModsSummaryItem[];
    } | null = null;

    let configSource: {
      entries: { archivePath: string; content: Buffer }[];
      sectionsPresent: ServerBackupSection[];
      sha256: string;
      modLocks: ModVersionLockEntry[];
    } | null = null;

    let modsSource: {
      tempPath: string;
      modsSha256: string | null;
      modListBuf: Buffer | null;
      modSettingsBuf: Buffer | null;
      modLocks: ModVersionLockEntry[];
    } | null = null;

    for (const file of opts.files) {
      if (
        !file.path ||
        !existsSync(file.path) ||
        statSync(file.path).size <= 0
      ) {
        throw new BadRequestException('backup_upload_empty');
      }

      let matchedAsConfig = false;
      try {
        const parsedCfg = readConfigsZipEntries(file.path);
        const safeEntries: { archivePath: string; content: Buffer }[] = [];
        for (const [archivePath, content] of parsedCfg.files.entries()) {
          if (!ALLOWED_CONFIG_ARCHIVE_PATHS.has(archivePath)) continue;
          if (archivePath === 'mod_config/mod-settings.dat') {
            if (!isValidModSettingsBuffer(content)) {
              throw new BadRequestException('srv_backup_upload_invalid_zip');
            }
          } else if (archivePath.endsWith('.json')) {
            try {
              JSON.parse(content.toString('utf-8')) as unknown;
            } catch {
              throw new BadRequestException('srv_backup_upload_invalid_zip');
            }
          }
          safeEntries.push({ archivePath, content });
        }

        const hasLevelDat = parsedCfg.fileList.some((p) =>
          /(^|\/)level(-init)?\.dat/i.test(p),
        );
        if (safeEntries.length > 0 && !hasLevelDat) {
          if (configSource) {
            throw new BadRequestException('srv_backup_upload_dup_part');
          }
          safeEntries.sort((a, b) =>
            a.archivePath.localeCompare(b.archivePath),
          );
          const sectionsPresent: ServerBackupSection[] = [];
          if (
            safeEntries.some((e) => e.archivePath.startsWith('mod_config/'))
          ) {
            sectionsPresent.push('mod_config');
          }
          if (
            safeEntries.some((e) => e.archivePath.startsWith('server_config/'))
          ) {
            sectionsPresent.push('server_config');
          }
          const hash = createHash('sha256');
          for (const entry of safeEntries) {
            hash.update(entry.archivePath);
            hash.update('\0');
            hash.update(entry.content);
            hash.update('\0');
          }
          configSource = {
            entries: safeEntries,
            sectionsPresent,
            sha256: hash.digest('hex'),
            modLocks: parsedCfg.modLocks,
          };
          matchedAsConfig = true;
        }
      } catch (err: unknown) {
        if (err instanceof BadRequestException) throw err;
      }

      if (matchedAsConfig) continue;

      const inspectedMods = await inspectUploadedModsZip(file.path);
      if (inspectedMods.valid) {
        if (modsSource) {
          throw new BadRequestException('srv_backup_upload_dup_part');
        }
        modsSource = {
          tempPath: file.path,
          modsSha256: inspectedMods.modsSha256,
          modListBuf: inspectedMods.modListBuf,
          modSettingsBuf: inspectedMods.modSettingsBuf,
          modLocks: inspectedMods.modLocks,
        };
        continue;
      }

      const inspected = await this.saveInspect.inspectSaveZip(file.path);
      const valid = validateFactorioSaveInspect(inspected);
      if (!valid.ok) {
        throw new BadRequestException('srv_backup_upload_invalid_zip');
      }
      if (saveSource) {
        throw new BadRequestException('srv_backup_upload_dup_part');
      }

      const rawOriginal = Buffer.from(
        file.originalname || 'uploaded.zip',
        'latin1',
      ).toString('utf8');
      const cleanedName =
        stripBackupTimestampPrefix(
          rawOriginal
            .replace(/[\\/]/g, '_')
            .replace(/\.configs\.zip$/i, '.zip'),
        ) || 'uploaded.zip';
      const normalizedSaveName = cleanedName.toLowerCase().endsWith('.zip')
        ? cleanedName
        : `${cleanedName}.zip`;

      const fv = inspected.header
        ? saveFactorioVersionStr(inspected.header.factorio_version)
        : null;
      const baseMod = inspected.header?.base_mod || null;
      const saveMods: BackupModsSummaryItem[] = inspected.header
        ? inspected.header.mods
            .filter((m) => !this.portal.isBuiltin(m.name))
            .map((m) => ({
              name: m.name,
              version: saveModVersionStr(m.version),
              enabled: true,
            }))
        : [];

      saveSource = {
        tempPath: file.path,
        originalSaveName: normalizedSaveName,
        factorioVersion: fv,
        baseMod,
        saveMods,
      };
    }

    return this.withInstanceLock(item.id, async () => {
      const vaultDir = this.instanceVaultDir(item.id);
      mkdirSync(vaultDir, { recursive: true });

      const recordId = randomUUID();
      const shortId = recordId.slice(0, 8);
      const ts = formatBackupFileTimestamp(new Date());

      let stagingSavePath: string | null = null;
      let saveSha256: string | null = null;
      let saveSizeBytes = 0;

      if (saveSource) {
        stagingSavePath = join(vaultDir, `.upload_${recordId}.tmp`);
        const copied = await streamCopyAndHashFile(
          saveSource.tempPath,
          stagingSavePath,
        );
        saveSha256 =
          (await computeSaveZipContentHash(stagingSavePath)) ?? copied.sha256;
        saveSizeBytes = copied.sizeBytes;
      }

      let stagingModsPath: string | null = null;
      let modsSha256: string | null = null;
      let modsSizeBytes = 0;
      if (modsSource) {
        stagingModsPath = join(vaultDir, `.upload_mods_${recordId}.tmp`);
        const copiedMods = await streamCopyAndHashFile(
          modsSource.tempPath,
          stagingModsPath,
        );
        modsSha256 = modsSource.modsSha256 ?? copiedMods.sha256;
        modsSizeBytes = copiedMods.sizeBytes;

        // Synthesize lightweight mod_config bundle from .mods.zip when no separate .configs.zip was uploaded
        if (!configSource) {
          const synthEntries: { archivePath: string; content: Buffer }[] = [];
          if (modsSource.modListBuf) {
            synthEntries.push({
              archivePath: 'mod_config/mod-list.json',
              content: modsSource.modListBuf,
            });
          }
          if (modsSource.modSettingsBuf) {
            synthEntries.push({
              archivePath: 'mod_config/mod-settings.dat',
              content: modsSource.modSettingsBuf,
            });
          }
          if (modsSource.modLocks.length > 0 || synthEntries.length > 0) {
            synthEntries.push({
              archivePath: 'mod_config/mod-versions-lock.json',
              content: Buffer.from(
                JSON.stringify(
                  { version: 1, mods: modsSource.modLocks },
                  null,
                  2,
                ) + '\n',
                'utf-8',
              ),
            });
            synthEntries.sort((a, b) =>
              a.archivePath.localeCompare(b.archivePath),
            );
            const h = createHash('sha256');
            for (const e of synthEntries) {
              h.update(e.archivePath);
              h.update('\0');
              h.update(e.content);
              h.update('\0');
            }
            configSource = {
              entries: synthEntries,
              sectionsPresent: ['mod_config'],
              sha256: h.digest('hex'),
              modLocks: modsSource.modLocks,
            };
          }
        }
      }

      const modsSummary: BackupModsSummaryItem[] =
        configSource && configSource.modLocks.length > 0
          ? configSource.modLocks.map((m) => ({
              name: m.name,
              version: m.version,
              enabled: m.enabled,
            }))
          : modsSource && modsSource.modLocks.length > 0
            ? modsSource.modLocks.map((m) => ({
                name: m.name,
                version: m.version,
                enabled: m.enabled,
              }))
            : (saveSource?.saveMods ?? []);

      const factorioVersion =
        saveSource?.factorioVersion || gameVersion(item.serverPath) || null;

      const committed = await this.commitBackupArtifacts({
        recordId,
        shortId,
        ts,
        item,
        opts: {
          instanceId: item.id,
          triggerType: 'uploaded',
          customLabel: opts.customLabel,
          actor: opts.actor,
          suppressSuccessNotification: true,
        },
        vaultDir,
        stagingSavePath,
        stagingModsPath,
        precomputedModsSizeBytes: modsSizeBytes,
        modsSha256,
        originalSaveName: saveSource?.originalSaveName ?? null,
        saveSha256,
        saveSizeBytes,
        sourceSaveMtimeMs: null,
        factorioVersion,
        baseMod: saveSource?.baseMod ?? null,
        modsSummary,
        configBundle: configSource ?? {
          entries: [],
          sectionsPresent: [],
          sha256: null,
          modLocks: [],
        },
        initialPinned: Boolean(opts.pinned),
        initialPinNote: safeTrim(opts.pinNote),
      });

      if (!committed.record) {
        throw new BadRequestException('backup_upload_err');
      }

      const finalDto = committed.record;

      this.auditLog.record({
        event_kind: 'server_backup_upload',
        instance_id: item.id,
        instance_name: item.name,
        actor: opts.actor,
        trigger: 'manual',
        success: true,
        detail: {
          message: `Uploaded backup "${finalDto.displayName}" (sections: ${finalDto.sections.join(', ')})`,
          backup_id: finalDto.id,
          display_name: finalDto.displayName,
          sections: finalDto.sections,
          size_bytes: finalDto.totalSizeBytes,
        },
      });

      return finalDto;
    });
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
      this.runInstanceBackupUnlocked(item, opts),
    );
  }

  private async runInstanceBackupUnlocked(
    item: { id: string; name: string; serverPath: string; launchSave: string },
    opts: RunInstanceBackupOptions,
  ): Promise<RunInstanceBackupResult> {
    try {
      const res = await this.executeInstanceBackupUnlocked(item, opts);
      this.checkStates.set(item.id, {
        instanceId: item.id,
        checkedAt: new Date().toISOString(),
        status: res.status,
        detail: res.reason || res.error,
      });

      if (res.status === 'backed_up' && res.record) {
        this.auditLog.record({
          event_kind: 'server_backup_create',
          instance_id: item.id,
          instance_name: item.name,
          actor: opts.actor,
          trigger:
            opts.triggerType === 'manual'
              ? 'manual'
              : opts.triggerType === 'scheduled'
                ? 'scheduled'
                : 'system',
          success: true,
          detail: {
            message: `Created backup "${res.record.displayName}" (trigger: ${opts.triggerType}, sections: ${res.record.sections.join(', ')})`,
            backup_id: res.record.id,
            display_name: res.record.displayName,
            sections: res.record.sections,
            size_bytes: res.record.totalSizeBytes,
            trigger_type: opts.triggerType,
          },
        });
        if (!opts.suppressSuccessNotification) {
          void this.notifications.onServerBackupSuccess(item.id, {
            backupName: res.record.displayName,
            triggerType: opts.triggerType,
            sections: res.record.sections,
            totalSizeBytes: res.record.totalSizeBytes,
          });
        }
      }
      return res;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.error(
        `Server backup failed for "${item.name}" (${item.id}): ${msg}`,
      );
      this.checkStates.set(item.id, {
        instanceId: item.id,
        checkedAt: new Date().toISOString(),
        status: 'failed',
        detail: msg,
      });
      this.auditLog.record({
        event_kind: 'server_backup_create',
        instance_id: item.id,
        instance_name: item.name,
        actor: opts.actor,
        trigger: opts.triggerType === 'manual' ? 'manual' : 'scheduled',
        success: false,
        error: msg,
      });
      void this.notifications.onServerBackupFailed(
        item.id,
        opts.triggerType,
        msg,
      );
      return {
        instanceId: item.id,
        instanceName: item.name,
        status: 'failed',
        error: msg,
      };
    }
  }

  private async executeInstanceBackupUnlocked(
    item: { id: string; name: string; serverPath: string; launchSave: string },
    opts: RunInstanceBackupOptions,
  ): Promise<RunInstanceBackupResult> {
    const includeSave = opts.includeSave !== false;
    const includeModConfig = opts.includeModConfig !== false;
    const modBackupMode: ModBackupMode =
      includeModConfig && opts.modBackupMode === 'full_folder'
        ? 'full_folder'
        : 'config_only';
    const wantFullMods = modBackupMode === 'full_folder';
    const includeServerConfig = opts.includeServerConfig !== false;
    if (!includeSave && !includeModConfig && !includeServerConfig) {
      throw new BadRequestException('backup_no_sections_selected');
    }

    const pm = new PathManager(item.serverPath);
    const vaultDir = this.instanceVaultDir(item.id);
    mkdirSync(vaultDir, { recursive: true });

    const saveMode: SourceSaveMode = opts.sourceSaveMode ?? 'active_or_latest';
    const skipUnchanged = opts.skipIfUnchanged !== false && !opts.force;

    if (includeSave && !opts.explicitSaveName) {
      await this.flushRunningServerSave(item.id, pm);
    }

    const configBundle = collectConfigBundleFiles({
      serverPath: item.serverPath,
      announcementsPath: this.paths.announcementsPath(item.id),
      includeModConfig,
      includeServerConfig,
    });

    const modsFolderHash = wantFullMods
      ? await computeModsFolderHash(pm.modsDir)
      : null;
    const archiveFullModsDir =
      wantFullMods && modsFolderHash !== null ? pm.modsDir : null;

    const recentRecords = await this.recordRepo.find({
      where: { sourceInstanceId: item.id },
      order: { createdAt: 'DESC' },
      take: 25,
    });
    const lastSaveRec =
      recentRecords.find((r) => Boolean(r.saveSha256)) ?? null;
    const lastConfigRec =
      recentRecords.find((r) => Boolean(r.configSha256)) ?? null;
    const lastModsRec =
      recentRecords.find((r) => Boolean(r.modsSha256)) ?? null;

    const candidateSave = includeSave
      ? this.resolveCandidateSaveFile(
          item.id,
          item.launchSave,
          pm,
          saveMode,
          opts.explicitSaveName,
        )
      : null;

    if (includeSave && !candidateSave) {
      if (configBundle.entries.length === 0 && !archiveFullModsDir) {
        throw new BadRequestException('no_saves_and_no_configs');
      }
    }

    const configOnlyUnchanged =
      configBundle.sha256 === null ||
      (lastConfigRec !== null &&
        lastConfigRec.configSha256 === configBundle.sha256);
    const modsFolderUnchanged =
      !wantFullMods ||
      modsFolderHash === null ||
      (lastModsRec !== null && lastModsRec.modsSha256 === modsFolderHash);
    const configUnchanged = configOnlyUnchanged && modsFolderUnchanged;

    const recordId = randomUUID();
    const shortId = recordId.slice(0, 8);
    const ts = formatBackupFileTimestamp();

    // Case A: No save requested (or no save exists on server yet), config/mods-only backup
    if (!candidateSave) {
      if (skipUnchanged && configUnchanged) {
        return {
          instanceId: item.id,
          instanceName: item.name,
          status: 'skipped_unchanged',
          reason: 'unchanged_configs',
        };
      }
      if (configBundle.entries.length === 0 && !archiveFullModsDir) {
        throw new BadRequestException('no_saves_and_no_configs');
      }
      return this.commitBackupArtifacts({
        recordId,
        shortId,
        ts,
        item,
        opts,
        vaultDir,
        stagingSavePath: null,
        archiveFullModsDir,
        modsSha256: modsFolderHash,
        originalSaveName: null,
        saveSha256: null,
        saveSizeBytes: 0,
        sourceSaveMtimeMs: null,
        factorioVersion: gameVersion(item.serverPath) || null,
        baseMod: null,
        modsSummary: configBundle.modLocks.map((m) => ({
          name: m.name,
          version: m.version,
          enabled: m.enabled,
        })),
        configBundle,
      });
    }

    // Fast O(1) stat check before touching the save zip stream
    const statMatchesLastSave =
      skipUnchanged &&
      lastSaveRec !== null &&
      lastSaveRec.originalSaveName === candidateSave.name &&
      Number(lastSaveRec.saveSizeBytes) === candidateSave.size &&
      lastSaveRec.sourceSaveMtimeMs !== null &&
      Math.abs(lastSaveRec.sourceSaveMtimeMs - candidateSave.mtimeMs) < 1;

    if (statMatchesLastSave) {
      if (
        !configUnchanged &&
        opts.snapshotConfigsWhenSaveUnchanged !== false &&
        (configBundle.entries.length > 0 || archiveFullModsDir !== null)
      ) {
        return this.commitBackupArtifacts({
          recordId,
          shortId,
          ts,
          item,
          opts,
          vaultDir,
          stagingSavePath: null,
          archiveFullModsDir,
          modsSha256: modsFolderHash,
          originalSaveName: null,
          saveSha256: null,
          saveSizeBytes: 0,
          sourceSaveMtimeMs: null,
          factorioVersion:
            lastSaveRec.factorioVersion || gameVersion(item.serverPath) || null,
          baseMod: lastSaveRec.baseMod,
          modsSummary: configBundle.modLocks.map((m) => ({
            name: m.name,
            version: m.version,
            enabled: m.enabled,
          })),
          configBundle,
        });
      }
      return {
        instanceId: item.id,
        instanceName: item.name,
        status: 'skipped_unchanged',
        reason: 'unchanged_stat',
      };
    }

    // Fast Central Directory CRC fingerprint check (immune to RCON /save DOS header timestamps on paused servers)
    const zipContentHash = await computeSaveZipContentHash(
      candidateSave.fullPath,
    );
    if (
      skipUnchanged &&
      zipContentHash !== null &&
      lastSaveRec !== null &&
      lastSaveRec.saveSha256 === zipContentHash
    ) {
      if (
        !configUnchanged &&
        opts.snapshotConfigsWhenSaveUnchanged !== false &&
        (configBundle.entries.length > 0 || archiveFullModsDir !== null)
      ) {
        return this.commitBackupArtifacts({
          recordId,
          shortId,
          ts,
          item,
          opts,
          vaultDir,
          stagingSavePath: null,
          archiveFullModsDir,
          modsSha256: modsFolderHash,
          originalSaveName: null,
          saveSha256: null,
          saveSizeBytes: 0,
          sourceSaveMtimeMs: null,
          factorioVersion:
            lastSaveRec.factorioVersion || gameVersion(item.serverPath) || null,
          baseMod: lastSaveRec.baseMod,
          modsSummary: configBundle.modLocks.map((m) => ({
            name: m.name,
            version: m.version,
            enabled: m.enabled,
          })),
          configBundle,
        });
      }
      return {
        instanceId: item.id,
        instanceName: item.name,
        status: 'skipped_unchanged',
        reason: 'unchanged_hash',
      };
    }

    // Stream copy candidate save to staging .tmp.zip while computing outer SHA-256 fallback
    const stagingPath = join(vaultDir, `.staging_${recordId}.tmp.zip`);
    const { sha256: outerSaveSha256, sizeBytes: saveSizeBytes } =
      await streamCopyAndHashFile(candidateSave.fullPath, stagingPath);
    const saveSha256 = zipContentHash ?? outerSaveSha256;

    const hashMatchesLastSave =
      skipUnchanged &&
      lastSaveRec !== null &&
      (lastSaveRec.saveSha256 === saveSha256 ||
        lastSaveRec.saveSha256 === outerSaveSha256);

    if (hashMatchesLastSave) {
      this.safeUnlink(stagingPath);
      if (
        !configUnchanged &&
        opts.snapshotConfigsWhenSaveUnchanged !== false &&
        (configBundle.entries.length > 0 || archiveFullModsDir !== null)
      ) {
        return this.commitBackupArtifacts({
          recordId,
          shortId,
          ts,
          item,
          opts,
          vaultDir,
          stagingSavePath: null,
          archiveFullModsDir,
          modsSha256: modsFolderHash,
          originalSaveName: null,
          saveSha256: null,
          saveSizeBytes: 0,
          sourceSaveMtimeMs: null,
          factorioVersion:
            lastSaveRec.factorioVersion || gameVersion(item.serverPath) || null,
          baseMod: lastSaveRec.baseMod,
          modsSummary: configBundle.modLocks.map((m) => ({
            name: m.name,
            version: m.version,
            enabled: m.enabled,
          })),
          configBundle,
        });
      }
      return {
        instanceId: item.id,
        instanceName: item.name,
        status: 'skipped_unchanged',
        reason: 'unchanged_hash',
      };
    }

    // Validate staged Factorio save header before committing
    const inspected = await this.saveInspect.inspectSaveZip(stagingPath);
    const valid = validateFactorioSaveInspect(inspected);
    if (!valid.ok) {
      this.safeUnlink(stagingPath);
      throw new BadRequestException(valid.error);
    }

    const fv = inspected.header
      ? saveFactorioVersionStr(inspected.header.factorio_version)
      : gameVersion(item.serverPath) || null;
    const baseMod = inspected.header?.base_mod || null;
    const saveMods: BackupModsSummaryItem[] = inspected.header
      ? inspected.header.mods
          .filter((m) => !this.portal.isBuiltin(m.name))
          .map((m) => ({
            name: m.name,
            version: saveModVersionStr(m.version),
            enabled: true,
          }))
      : [];

    const modsSummary =
      configBundle.modLocks.length > 0
        ? configBundle.modLocks.map((m) => ({
            name: m.name,
            version: m.version,
            enabled: m.enabled,
          }))
        : saveMods;

    return this.commitBackupArtifacts({
      recordId,
      shortId,
      ts,
      item,
      opts,
      vaultDir,
      stagingSavePath: stagingPath,
      archiveFullModsDir,
      modsSha256: modsFolderHash,
      originalSaveName: candidateSave.name,
      saveSha256,
      saveSizeBytes,
      sourceSaveMtimeMs: Math.floor(candidateSave.mtimeMs),
      factorioVersion: fv,
      baseMod,
      modsSummary,
      configBundle,
    });
  }

  private async commitBackupArtifacts(params: {
    recordId: string;
    shortId: string;
    ts: string;
    item: { id: string; name: string; serverPath: string };
    opts: RunInstanceBackupOptions;
    vaultDir: string;
    stagingSavePath: string | null;
    stagingModsPath?: string | null;
    archiveFullModsDir?: string | null;
    precomputedModsSizeBytes?: number;
    modsSha256?: string | null;
    originalSaveName: string | null;
    saveSha256: string | null;
    saveSizeBytes: number;
    sourceSaveMtimeMs: number | null;
    factorioVersion: string | null;
    baseMod: string | null;
    modsSummary: BackupModsSummaryItem[];
    configBundle: ReturnType<typeof collectConfigBundleFiles>;
    initialPinned?: boolean;
    initialPinNote?: string;
  }): Promise<RunInstanceBackupResult> {
    const stemPart = params.originalSaveName
      ? sanitizeBackupStem(params.originalSaveName, 'save')
      : params.stagingModsPath || params.archiveFullModsDir
        ? 'mods'
        : 'configs';
    const fileStem = `${params.ts}__${stemPart}__${params.shortId}`;

    const sections: ServerBackupSection[] = [];
    let saveFileName: string | null = null;
    let configFileName: string | null = null;
    let modsFileName: string | null = null;
    let configSizeBytes = 0;
    let modsSizeBytes = 0;

    try {
      if (params.stagingSavePath) {
        saveFileName = `${fileStem}.zip`;
        renameSync(params.stagingSavePath, join(params.vaultDir, saveFileName));
        sections.push('save');
      }

      if (params.configBundle.entries.length > 0) {
        configFileName = `${fileStem}.configs.zip`;
        configSizeBytes = writeConfigsZipAtomic(
          join(params.vaultDir, configFileName),
          params.configBundle.entries,
        );
        for (const sec of params.configBundle.sectionsPresent) {
          if (!sections.includes(sec)) sections.push(sec);
        }
      }

      if (params.stagingModsPath) {
        modsFileName = `${fileStem}.mods.zip`;
        renameSync(params.stagingModsPath, join(params.vaultDir, modsFileName));
        modsSizeBytes =
          params.precomputedModsSizeBytes ??
          statSync(join(params.vaultDir, modsFileName)).size;
        if (!sections.includes('mod_config')) sections.push('mod_config');
        if (!sections.includes('mods_full')) sections.push('mods_full');
      } else if (params.archiveFullModsDir) {
        const candidateModsName = `${fileStem}.mods.zip`;
        const archived = await writeModsFolderZipAtomic(
          params.archiveFullModsDir,
          join(params.vaultDir, candidateModsName),
        );
        if (archived.filesCount > 0) {
          modsFileName = candidateModsName;
          modsSizeBytes = archived.sizeBytes;
          if (!sections.includes('mod_config')) sections.push('mod_config');
          if (!sections.includes('mods_full')) sections.push('mods_full');
        }
      }

      const defaultDisplay = params.originalSaveName
        ? `${params.originalSaveName.replace(/\.zip$/i, '')} (${params.ts})`
        : `${params.item.name} — ${modsFileName ? 'mods' : 'configs'} (${params.ts})`;
      const displayName = safeTrim(params.opts.customLabel) || defaultDisplay;
      const totalSizeBytes =
        params.saveSizeBytes + configSizeBytes + modsSizeBytes;
      const createdAt = new Date();
      const metaFileName = `${fileStem}.meta.json`;
      const effectiveModsSha = modsFileName
        ? (params.modsSha256 ?? null)
        : null;

      const meta: ServerBackupMetaDisk = {
        version: 1,
        id: params.recordId,
        sourceInstanceId: params.item.id,
        sourceServerName: params.item.name,
        policyId: params.opts.policyId ?? null,
        triggerType: params.opts.triggerType,
        displayName,
        sections,
        originalSaveName: params.originalSaveName,
        saveFileName,
        configFileName,
        modsFileName,
        saveSizeBytes: params.saveSizeBytes,
        configSizeBytes,
        modsSizeBytes,
        totalSizeBytes,
        saveSha256: params.saveSha256,
        configSha256: params.configBundle.sha256,
        modsSha256: effectiveModsSha,
        sourceSaveMtimeMs: params.sourceSaveMtimeMs,
        pinned: Boolean(params.initialPinned),
        pinNote: safeTrim(params.initialPinNote),
        factorioVersion: params.factorioVersion,
        baseMod: params.baseMod,
        modsCount: params.modsSummary.length,
        modsSummary: params.modsSummary,
        createdAt: createdAt.toISOString(),
      };
      this.writeMetaDisk(join(params.vaultDir, metaFileName), meta);

      const rec = this.recordRepo.create({
        id: params.recordId,
        sourceInstanceId: params.item.id,
        sourceServerName: params.item.name,
        policyId: params.opts.policyId ?? null,
        triggerType: params.opts.triggerType,
        displayName,
        sections,
        originalSaveName: params.originalSaveName,
        saveFileName,
        configFileName,
        modsFileName,
        metaFileName,
        saveSizeBytes: params.saveSizeBytes,
        configSizeBytes,
        modsSizeBytes,
        totalSizeBytes,
        saveSha256: params.saveSha256,
        configSha256: params.configBundle.sha256,
        modsSha256: effectiveModsSha,
        sourceSaveMtimeMs: params.sourceSaveMtimeMs,
        pinned: Boolean(params.initialPinned),
        pinNote: safeTrim(params.initialPinNote),
        factorioVersion: params.factorioVersion,
        baseMod: params.baseMod,
        modsCount: params.modsSummary.length,
        modsSummaryJson: JSON.stringify(params.modsSummary),
        createdAt,
      });

      await this.recordRepo.save(rec);
      await this.pruneInstanceBackupsUnlocked(params.item.id);

      return {
        instanceId: params.item.id,
        instanceName: params.item.name,
        status: 'backed_up',
        record: this.mapRecordToDto(rec),
      };
    } catch (err: unknown) {
      if (params.stagingSavePath) this.safeUnlink(params.stagingSavePath);
      if (params.stagingModsPath) this.safeUnlink(params.stagingModsPath);
      if (saveFileName) this.safeUnlink(join(params.vaultDir, saveFileName));
      if (configFileName)
        this.safeUnlink(join(params.vaultDir, configFileName));
      if (modsFileName) this.safeUnlink(join(params.vaultDir, modsFileName));
      throw err;
    }
  }

  private async flushRunningServerSave(
    instanceId: string,
    pm: PathManager,
  ): Promise<void> {
    if (!this.runtime.isRunning(instanceId)) return;
    const rt = this.runtime.get(instanceId);
    if (!rt?.inGame) return;

    const beforeMaxMtime = pm
      .listSaves()
      .reduce((mx, s) => Math.max(mx, s.mtime), 0);

    const rconRes = await this.runtime.rconExec(instanceId, '/save');
    if (!rconRes.ok) {
      this.log.warn(
        `Pre-backup RCON /save skipped on ${instanceId}: ${rconRes.error ?? 'rcon_error'}`,
      );
      return;
    }

    const deadline = Date.now() + RCON_SAVE_SETTLE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const hasTmp =
        existsSync(pm.savesDir) &&
        readdirSync(pm.savesDir).some((f) =>
          f.toLowerCase().endsWith('.tmp.zip'),
        );
      const curMaxMtime = pm
        .listSaves()
        .reduce((mx, s) => Math.max(mx, s.mtime), 0);
      if (!hasTmp && curMaxMtime > beforeMaxMtime) return;
      await new Promise((r) => setTimeout(r, RCON_SAVE_POLL_MS));
    }
  }

  private resolveCandidateSaveFile(
    instanceId: string,
    launchSave: string,
    pm: PathManager,
    mode: SourceSaveMode,
    explicitSaveName?: string,
  ): { name: string; fullPath: string; size: number; mtimeMs: number } | null {
    if (!existsSync(pm.savesDir)) return null;

    if (explicitSaveName) {
      const clean = safeZipName(explicitSaveName);
      if (!clean) throw new BadRequestException('invalid_save_name');
      const full = safeJoin(pm.savesDir, clean);
      if (!full || !existsSync(full)) {
        throw new NotFoundException('save_not_found');
      }
      const st = statSync(full);
      return {
        name: clean,
        fullPath: full,
        size: st.size,
        mtimeMs: st.mtimeMs,
      };
    }

    const allSaves = pm.listSaves();
    if (allSaves.length === 0) return null;

    if (mode === 'launch_save_only') {
      const wanted = safeTrim(launchSave);
      if (wanted && wanted !== 'latest') {
        const found = allSaves.find((s) => s.name === wanted);
        if (found) {
          return {
            name: found.name,
            fullPath: join(pm.savesDir, found.name),
            size: found.size,
            mtimeMs: found.mtime,
          };
        }
      }
    }

    // Both 'latest_only' and 'active_or_latest' pick the newest valid .zip
    // (which includes rolling _autosaveN.zip written while Factorio is running).
    const rt = this.runtime.get(instanceId);
    const activeName = safeTrim(rt?.saveName);
    if (mode === 'active_or_latest' && activeName) {
      const activeEntry = allSaves.find((s) => s.name === activeName);
      const newestEntry = allSaves[0];
      const chosen =
        activeEntry && activeEntry.mtime >= newestEntry.mtime
          ? activeEntry
          : newestEntry;
      return {
        name: chosen.name,
        fullPath: join(pm.savesDir, chosen.name),
        size: chosen.size,
        mtimeMs: chosen.mtime,
      };
    }

    const top = allSaves[0];
    return {
      name: top.name,
      fullPath: join(pm.savesDir, top.name),
      size: top.size,
      mtimeMs: top.mtime,
    };
  }

  async pruneInstanceBackups(instanceId: string): Promise<number> {
    return this.withInstanceLock(instanceId, () =>
      this.pruneInstanceBackupsUnlocked(instanceId),
    );
  }

  private async pruneInstanceBackupsUnlocked(
    instanceId: string,
  ): Promise<number> {
    const policies = await this.policyRepo.find({ where: { enabled: true } });
    const specific = policies.filter(
      (p) =>
        p.targetMode === 'selected' &&
        Array.isArray(p.instanceIds) &&
        p.instanceIds.includes(instanceId),
    );
    const global = policies.filter(
      (p) =>
        p.targetMode === 'all' &&
        !(
          Array.isArray(p.excludeInstanceIds) &&
          p.excludeInstanceIds.includes(instanceId)
        ),
    );

    const activePool = specific.length > 0 ? specific : global;
    if (activePool.length === 0) return 0;

    const limits = resolveSoftestRetentionLimits(activePool);

    const records = await this.recordRepo.find({
      where: { sourceInstanceId: instanceId },
      order: { createdAt: 'DESC' },
    });

    const idsToDelete = computeRecordIdsToPrune(
      records.map((r) => ({
        id: r.id,
        pinned: Boolean(r.pinned) || this.restoringRecordIds.has(r.id),
        sections: Array.isArray(r.sections) ? r.sections : [],
        totalSizeBytes: Number(r.totalSizeBytes || 0),
        createdAtMs:
          r.createdAt instanceof Date
            ? r.createdAt.getTime()
            : new Date(String(r.createdAt)).getTime(),
      })),
      limits,
    );

    if (idsToDelete.length === 0) return 0;

    const byId = new Map(records.map((r) => [r.id, r]));
    for (const id of idsToDelete) {
      const rec = byId.get(id);
      if (rec) this.deleteRecordFilesFromDisk(rec);
    }
    await this.recordRepo.delete(idsToDelete);
    return idsToDelete.length;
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
    this.syncMetaDiskFromEntity(rec);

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
    this.syncMetaDiskFromEntity(rec);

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
  ): Promise<void> {
    const rec = await this.recordRepo.findOneBy({ id });
    if (!rec) throw new NotFoundException('backup_not_found');
    if (rec.pinned && !confirmPinned) {
      throw new BadRequestException('backup_pinned_confirm_required');
    }

    await this.withInstanceLock(rec.sourceInstanceId, async () => {
      this.deleteRecordFilesFromDisk(rec);
      await this.recordRepo.delete(rec.id);
    });

    this.auditLog.record({
      event_kind: 'server_backup_delete',
      instance_id: rec.sourceInstanceId,
      instance_name: rec.sourceServerName,
      actor,
      trigger: 'manual',
      success: true,
      detail: {
        message: `Deleted backup "${rec.displayName}"`,
        backup_id: rec.id,
        display_name: rec.displayName,
        was_pinned: rec.pinned,
      },
    });
  }

  async purgeInstanceBackups(instanceId: string): Promise<number> {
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

  getSaveDownloadFile(rec: ServerBackupRecord): {
    filePath: string;
    downloadName: string;
  } {
    if (!rec.saveFileName) {
      throw new BadRequestException('backup_has_no_save');
    }
    const dir = this.instanceVaultDir(rec.sourceInstanceId);
    const full = safeJoin(dir, rec.saveFileName);
    if (!full || !existsSync(full)) {
      throw new NotFoundException('backup_file_missing');
    }
    const stem = sanitizeBackupStem(rec.displayName, 'save');
    return { filePath: full, downloadName: `${stem}.zip` };
  }

  getConfigsDownloadPayload(
    rec: ServerBackupRecord,
    isAdminUser: boolean,
  ): {
    filePath?: string;
    buffer?: Buffer;
    downloadName: string;
  } {
    if (!rec.configFileName) {
      throw new BadRequestException('backup_has_no_configs');
    }
    const dir = this.instanceVaultDir(rec.sourceInstanceId);
    const full = safeJoin(dir, rec.configFileName);
    if (!full || !existsSync(full)) {
      throw new NotFoundException('backup_file_missing');
    }
    const stem = sanitizeBackupStem(rec.displayName, 'configs');
    const downloadName = `${stem}.configs.zip`;
    if (isAdminUser) {
      return { filePath: full, downloadName };
    }
    return {
      buffer: buildRedactedConfigsZipBuffer(full),
      downloadName,
    };
  }

  getModsDownloadFile(rec: ServerBackupRecord): {
    filePath: string;
    downloadName: string;
  } {
    if (!rec.modsFileName) {
      throw new BadRequestException('backup_has_no_mods_archive');
    }
    const dir = this.instanceVaultDir(rec.sourceInstanceId);
    const full = safeJoin(dir, rec.modsFileName);
    if (!full || !existsSync(full)) {
      throw new NotFoundException('backup_file_missing');
    }
    const stem = sanitizeBackupStem(rec.displayName, 'mods');
    return { filePath: full, downloadName: `${stem}.mods.zip` };
  }

  async inspectForTarget(
    backupId: string,
    targetInstanceIdRaw?: string,
    uiLangRaw?: string,
  ): Promise<ServerBackupInspectResult> {
    const rec = await this.getRecordByIdOrThrow(backupId);
    const targetId = safeTrim(targetInstanceIdRaw) || rec.sourceInstanceId;
    const targetInst = this.instances.getById(targetId);

    const targetVer = targetInst
      ? gameVersion(targetInst.serverPath) || null
      : null;
    const targetPm = targetInst ? new PathManager(targetInst.serverPath) : null;
    const rt = targetInst ? this.runtime.get(targetInst.id) : undefined;
    const targetRunning = targetInst
      ? this.runtime.isRunning(targetInst.id)
      : false;
    const targetActiveSave = targetRunning && rt?.saveName ? rt.saveName : '';

    const hasPortalCredentials = targetPm
      ? Boolean(
          this.portal.loadCredentials(
            targetPm,
            this.config.webPanel.global_username,
            this.config.webPanel.global_token,
          ),
        )
      : false;

    let configFiles: string[] = [];
    let modEntries: { name: string; version: string; enabled: boolean }[] = [];

    const dir = this.instanceVaultDir(rec.sourceInstanceId);
    if (rec.configFileName) {
      const cfgPath = safeJoin(dir, rec.configFileName);
      if (cfgPath && existsSync(cfgPath)) {
        const parsed = readConfigsZipEntries(cfgPath);
        configFiles = parsed.fileList;
        modEntries = parsed.modLocks.map((m) => ({
          name: m.name,
          version: m.version,
          enabled: m.enabled,
        }));
      }
    }

    if (modEntries.length === 0 && rec.modsSummaryJson) {
      try {
        const arr = JSON.parse(rec.modsSummaryJson) as BackupModsSummaryItem[];
        if (Array.isArray(arr)) {
          modEntries = arr.map((m) => ({
            name: safeTrim(m.name),
            version: safeTrim(m.version),
            enabled: m.enabled !== false,
          }));
        }
      } catch {
        modEntries = [];
      }
    }

    const titles =
      targetInst && targetPm && modEntries.length > 0
        ? resolveModDisplayTitlesBatch({
            serverPath: targetInst.serverPath,
            modsDir: targetPm.modsDir,
            modNames: modEntries.map((m) => m.name),
            uiLang: safeTrim(uiLangRaw) || this.config.langCode,
            translateModNames: this.config.translateModNames,
          })
        : {};

    const mods: ServerBackupInspectModDiff[] = modEntries.map((m) => {
      const targetVersions = targetPm
        ? installedModVersions(targetPm.modsDir, m.name)
        : [];
      const status: ServerBackupInspectModDiff['status'] =
        targetVersions.includes(m.version)
          ? 'exact_match'
          : targetVersions.length > 0
            ? 'version_mismatch'
            : 'missing_on_target';
      return {
        name: m.name,
        displayName: titles[m.name] || m.name,
        backupVersion: m.version,
        enabled: m.enabled,
        targetVersions,
        status,
      };
    });

    const missingOrMismatchCount = mods.filter(
      (m) => m.status !== 'exact_match' && m.enabled,
    ).length;

    return {
      ok: true,
      backupId: rec.id,
      factorioVersion: rec.factorioVersion,
      targetFactorioVersion: targetVer,
      versionCompatible: isFactorioVersionCompatible(
        rec.factorioVersion,
        targetVer,
      ),
      targetRunning,
      targetActiveSave,
      hasPortalCredentials,
      configFiles,
      mods,
      missingOrMismatchCount,
    };
  }

  async restoreBackup(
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
    const rec = await this.getRecordByIdOrThrow(backupId);
    const targetItem = this.instances.getById(opts.targetInstanceId);
    if (!targetItem) {
      throw new NotFoundException('target_server_not_found');
    }

    const wantSave = Boolean(opts.restoreSave && rec.sections.includes('save'));
    const hasModSection =
      rec.sections.includes('mod_config') || rec.sections.includes('mods_full');
    const wantModCfg = Boolean(opts.restoreModConfig && hasModSection);
    const hasFullModsArchive = Boolean(
      rec.modsFileName && rec.sections.includes('mods_full'),
    );
    const wantFullModsArchive = Boolean(
      wantModCfg && hasFullModsArchive && opts.restoreFullModsFolder !== false,
    );
    const clearExistingMods = Boolean(
      wantFullModsArchive && opts.clearExistingMods !== false,
    );
    const wantSrvCfg = Boolean(
      opts.restoreServerConfig && rec.sections.includes('server_config'),
    );
    if (!wantSave && !wantModCfg && !wantSrvCfg) {
      throw new BadRequestException('restore_no_sections_selected');
    }

    const sourceVaultDir = this.instanceVaultDir(rec.sourceInstanceId);
    const saveSrcPath =
      wantSave && rec.saveFileName
        ? safeJoin(sourceVaultDir, rec.saveFileName)
        : null;
    if (wantSave && (!saveSrcPath || !existsSync(saveSrcPath))) {
      throw new NotFoundException('backup_save_file_missing');
    }

    const modsSrcPath =
      wantFullModsArchive && rec.modsFileName
        ? safeJoin(sourceVaultDir, rec.modsFileName)
        : null;
    if (wantFullModsArchive && (!modsSrcPath || !existsSync(modsSrcPath))) {
      throw new NotFoundException('backup_mods_file_missing');
    }

    const cfgSrcPath =
      (wantModCfg || wantSrvCfg) && rec.configFileName
        ? safeJoin(sourceVaultDir, rec.configFileName)
        : null;
    if (
      (wantSrvCfg || (wantModCfg && !wantFullModsArchive)) &&
      (!cfgSrcPath || !existsSync(cfgSrcPath))
    ) {
      throw new NotFoundException('backup_config_file_missing');
    }

    const postAction = opts.postAction ?? 'none';
    const targetPm = new PathManager(targetItem.serverPath);
    const isCrossServer = targetItem.id !== rec.sourceInstanceId;
    const preserveIdentity =
      wantSrvCfg && isCrossServer && opts.preserveTargetIdentity !== false;
    const requestedSections: ServerBackupSection[] = [
      ...(wantSave ? (['save'] as const) : []),
      ...(wantFullModsArchive
        ? (['mods_full'] as const)
        : wantModCfg
          ? (['mod_config'] as const)
          : []),
      ...(wantSrvCfg ? (['server_config'] as const) : []),
    ];
    const actorLabel = safeTrim(opts.actor) || 'system';
    const emitTargetLog = (msg: string) => {
      this.runtime.appendSystemLog?.(targetItem.id, `[Backup Restore] ${msg}`);
    };

    const rawDesiredSaveName = wantSave
      ? safeZipName(
          safeTrim(opts.targetSaveName) ||
            rec.originalSaveName ||
            stripBackupTimestampPrefix(rec.saveFileName || 'restored.zip'),
        ) || `restored_${readableSaveStamp()}.zip`
      : null;

    return this.withInstanceLock(targetItem.id, async () => {
      this.restoringInstances.add(targetItem.id);
      this.restoringRecordIds.add(rec.id);

      const restoredSections: ServerBackupSection[] = [];
      const restoredFiles: string[] = [];
      let finalSaveName: string | null = null;
      let saveOverwritten = false;
      const downloadedMods: string[] = [];
      let extractedModsFilesCount: number | undefined = undefined;
      let preRestoreStatus:
        | 'created'
        | 'skipped_unchanged'
        | 'disabled'
        | 'failed' =
        opts.createPreRestoreBackup === false
          ? 'disabled'
          : 'skipped_unchanged';
      let preRestoreBackupName: string | null = null;
      let restarted = false;

      try {
        const wasRunning = this.runtime.isRunning(targetItem.id);
        const rt = this.runtime.get(targetItem.id);
        const overwritingRunningSave =
          wasRunning &&
          wantSave &&
          Boolean(opts.overwriteSave) &&
          rawDesiredSaveName !== null &&
          rt?.saveName === rawDesiredSaveName;

        if (
          wasRunning &&
          postAction !== 'restart_server' &&
          (wantModCfg || wantSrvCfg || overwritingRunningSave)
        ) {
          throw new BadRequestException(
            'target_server_running_restart_required',
          );
        }

        const startSummary = `Starting restore of "${rec.displayName}" (source: "${rec.sourceServerName}", sections: ${requestedSections.join(', ')}, postAction: ${postAction}, actor: ${actorLabel})`;
        this.log.log(`[${targetItem.name}] ${startSummary}`);
        emitTargetLog(startSummary);

        // Optional pre-restore safety backup on target server before stopping/overwriting
        if (opts.createPreRestoreBackup !== false) {
          const targetHasExistingState =
            targetPm.listSaves().length > 0 ||
            existsSync(targetPm.serverSettings) ||
            (existsSync(targetPm.modsDir) &&
              readdirSync(targetPm.modsDir).length > 0);
          if (targetHasExistingState) {
            const preRes = await this.runInstanceBackupUnlocked(targetItem, {
              instanceId: targetItem.id,
              triggerType: 'pre_restore',
              includeSave: wantSave,
              includeModConfig: wantModCfg,
              modBackupMode: wantFullModsArchive
                ? 'full_folder'
                : 'config_only',
              includeServerConfig: wantSrvCfg,
              skipIfUnchanged: true,
              actor: opts.actor,
              suppressSuccessNotification: true,
            });
            if (preRes.status === 'backed_up' && preRes.record) {
              preRestoreStatus = 'created';
              preRestoreBackupName = preRes.record.displayName;
              emitTargetLog(
                `Pre-restore safety backup created: "${preRes.record.displayName}"`,
              );
            } else if (preRes.status === 'failed') {
              preRestoreStatus = 'failed';
              emitTargetLog(
                `Pre-restore safety backup failed (${preRes.error || 'unknown'}) — continuing restore`,
              );
            } else {
              preRestoreStatus = 'skipped_unchanged';
              emitTargetLog(
                'Pre-restore safety backup skipped (target state unchanged since last backup)',
              );
            }
          }
        }

        if (wasRunning && postAction === 'restart_server') {
          emitTargetLog('Stopping running server before applying backup...');
          const stopRes = await this.runtime.stop(targetItem.id);
          if (!stopRes.ok && stopRes.error !== 'not_running') {
            throw new BadRequestException(stopRes.error || 'stop_failed');
          }
          let stopped = await this.runtime.waitUntilStopped(
            targetItem.id,
            RESTORE_STOP_TIMEOUT_MS,
          );
          if (!stopped) {
            emitTargetLog(
              'Graceful stop timed out; force-killing server process...',
            );
            const killRes = await this.runtime.kill(targetItem.id);
            if (killRes.ok) {
              stopped = await this.runtime.waitUntilStopped(
                targetItem.id,
                RESTORE_KILL_TIMEOUT_MS,
              );
            }
          }
          if (!stopped) {
            throw new BadRequestException('restart_stop_timeout');
          }
        }

        const parsedConfigs =
          cfgSrcPath && existsSync(cfgSrcPath)
            ? readConfigsZipEntries(cfgSrcPath)
            : null;

        // 1. Restore Mods (full mods/ folder archive and/or Mod Config + optional Mod Portal downloads)
        if (wantModCfg) {
          mkdirSync(targetPm.modsDir, { recursive: true });

          if (wantFullModsArchive && modsSrcPath) {
            const extracted = await extractModsFolderZipStream(
              modsSrcPath,
              targetPm.modsDir,
              { clearExisting: clearExistingMods },
            );
            extractedModsFilesCount = extracted.extractedFilesCount;
            restoredFiles.push(
              `mods/* (${extracted.extractedFilesCount} files)`,
            );
            restoredSections.push('mods_full');
            emitTargetLog(
              `Extracted full mods/ folder archive (${extracted.extractedFilesCount} file(s)${clearExistingMods ? ', previous mods cleared' : ''})`,
            );
          }

          if (parsedConfigs) {
            if (
              opts.downloadMissingMods !== false &&
              parsedConfigs.modLocks.length > 0
            ) {
              const fetched = await this.downloadExactMissingModsForRestore(
                targetPm,
                parsedConfigs.modLocks,
              );
              downloadedMods.push(...fetched);
              if (fetched.length > 0) {
                emitTargetLog(
                  `Downloaded ${fetched.length} missing mod(s) from Mod Portal: ${fetched.join(', ')}`,
                );
              }
            }

            const modListBuf = parsedConfigs.files.get(
              'mod_config/mod-list.json',
            );
            if (modListBuf) {
              writeFileSync(targetPm.modList, modListBuf);
              if (!wantFullModsArchive) {
                restoredFiles.push('mods/mod-list.json');
              }
            }
            const modSettingsBuf = parsedConfigs.files.get(
              'mod_config/mod-settings.dat',
            );
            if (modSettingsBuf && isValidModSettingsBuffer(modSettingsBuf)) {
              writeFileSync(targetPm.modSettingsDat, modSettingsBuf);
              if (!wantFullModsArchive) {
                restoredFiles.push('mods/mod-settings.dat');
              }
            }
            if (!wantFullModsArchive) {
              emitTargetLog('Applied mod configuration files');
            }
          }

          this.modSettingsSchema.invalidateInstance(targetItem.id);
          if (!restoredSections.includes('mod_config')) {
            restoredSections.push('mod_config');
          }
        }

        // 2. Restore Server Config (preserving target identity on cross-server restore when requested)
        if (wantSrvCfg && parsedConfigs) {
          const srvSettingsBuf = parsedConfigs.files.get(
            'server_config/server-settings.json',
          );
          if (srvSettingsBuf) {
            if (preserveIdentity) {
              const wp = this.config.webPanel;
              if (!existsSync(targetPm.serverSettings)) {
                ensureServerSettingsFile(
                  targetItem.serverPath,
                  ensureServerSettingsOptionsFromWebPanel(wp),
                );
              }

              let current: Record<string, unknown> = {
                name: targetItem.name,
                visibility: {
                  public: wp.server_settings_default_public_off === false,
                  lan: true,
                },
                game_password: '',
              };
              if (existsSync(targetPm.serverSettings)) {
                try {
                  current = JSON.parse(
                    readFileSync(targetPm.serverSettings, 'utf-8'),
                  ) as Record<string, unknown>;
                } catch {
                  /* fall back to safe target identity defaults */
                }
              }

              if (wp.server_settings_apply_global_credentials !== false) {
                const gUser = safeTrim(wp.global_username);
                const gToken = safeTrim(wp.global_token);
                if (
                  gUser &&
                  gToken &&
                  !safeTrim(current.username) &&
                  !safeTrim(current.token)
                ) {
                  current.username = gUser;
                  current.token = gToken;
                  current.password = '';
                }
              }

              try {
                const incoming = JSON.parse(
                  srvSettingsBuf.toString('utf-8'),
                ) as Record<string, unknown>;
                const merged = mergeServerSettingsPreservingIdentity(
                  incoming,
                  current,
                );
                writeFileSync(
                  targetPm.serverSettings,
                  JSON.stringify(merged, null, 2) + '\n',
                  'utf-8',
                );
              } catch {
                if (!existsSync(targetPm.serverSettings)) {
                  writeFileSync(
                    targetPm.serverSettings,
                    JSON.stringify(current, null, 2) + '\n',
                    'utf-8',
                  );
                }
              }
            } else {
              writeFileSync(targetPm.serverSettings, srvSettingsBuf);
            }
            restoredFiles.push('server-settings.json');
            this.portal.clearVerifyCache();
          }

          const auxiliaryFiles: [string, string, string][] = [
            [
              'server_config/server-adminlist.json',
              targetPm.adminList,
              'server-adminlist.json',
            ],
            [
              'server_config/server-banlist.json',
              targetPm.banList,
              'server-banlist.json',
            ],
            [
              'server_config/server-whitelist.json',
              join(targetItem.serverPath, 'server-whitelist.json'),
              'server-whitelist.json',
            ],
            [
              'server_config/announcements.json',
              this.paths.announcementsPath(targetItem.id),
              'announcements.json',
            ],
          ];
          for (const [entryKey, dstPath, relLabel] of auxiliaryFiles) {
            const buf = parsedConfigs.files.get(entryKey);
            if (buf) {
              mkdirSync(join(dstPath, '..'), { recursive: true });
              writeFileSync(dstPath, buf);
              restoredFiles.push(relLabel);
            }
          }
          restoredSections.push('server_config');
          emitTargetLog(
            `Applied server configuration (${preserveIdentity ? 'target identity preserved' : 'full overwrite'})`,
          );
        }

        // 3. Restore Save (.zip)
        if (wantSave && saveSrcPath && rawDesiredSaveName) {
          mkdirSync(targetPm.savesDir, { recursive: true });
          const candidateTarget = safeJoin(
            targetPm.savesDir,
            rawDesiredSaveName,
          );
          if (!candidateTarget) {
            throw new BadRequestException('invalid_target_save_name');
          }
          const existedBefore = existsSync(candidateTarget);
          if (existedBefore && !opts.overwriteSave) {
            finalSaveName = copyFileUnique(
              saveSrcPath,
              targetPm.savesDir,
              rawDesiredSaveName,
            );
            saveOverwritten = false;
          } else {
            copyFileSync(saveSrcPath, candidateTarget);
            finalSaveName = rawDesiredSaveName;
            saveOverwritten = existedBefore;
          }
          restoredFiles.push(`saves/${finalSaveName}`);
          restoredSections.push('save');

          const setLaunch =
            postAction === 'set_launch' || postAction === 'restart_server';
          if (setLaunch) {
            await this.instances.update(targetItem.id, {
              launchSave: finalSaveName,
            });
          }
          emitTargetLog(
            `Restored world save -> saves/${finalSaveName}${setLaunch ? ' (set as launch save)' : ''}`,
          );
        }

        if (postAction === 'restart_server') {
          emitTargetLog('Starting server after restore...');
          const refreshedTarget =
            this.instances.getById(targetItem.id) ?? targetItem;
          const startRes = await this.runtime.start(refreshedTarget);
          if (!startRes.ok) {
            throw new BadRequestException(
              startRes.error || 'restore_start_failed',
            );
          }
          restarted = true;
        }

        const detailParts: string[] = [
          `backup="${rec.displayName}"`,
          `source="${rec.sourceServerName}"${isCrossServer ? ' (cross-server)' : ''}`,
          `sections=[${restoredSections.join(', ')}]`,
        ];
        if (finalSaveName) {
          detailParts.push(
            `save="${finalSaveName}"${saveOverwritten ? ' (overwritten)' : ''}`,
          );
        }
        if (extractedModsFilesCount !== undefined) {
          detailParts.push(
            `mods_archive_files=${extractedModsFilesCount}${clearExistingMods ? ' (replaced)' : ''}`,
          );
        }
        if (downloadedMods.length > 0) {
          detailParts.push(`downloaded_mods=[${downloadedMods.join(', ')}]`);
        }
        if (wantSrvCfg && isCrossServer) {
          detailParts.push(
            `identity=${preserveIdentity ? 'preserved' : 'overwritten'}`,
          );
        }
        detailParts.push(`pre_backup=${preRestoreStatus}`);
        detailParts.push(`post_action=${restarted ? 'restarted' : postAction}`);
        const summaryMessage = `Restored backup (${detailParts.join('; ')})`;

        this.log.log(`[${targetItem.name}] ${summaryMessage}`);
        emitTargetLog(`Restore completed: ${detailParts.join('; ')}`);

        this.instanceHistory?.recordBackupRestore(
          targetItem.serverPath,
          opts.actor,
          true,
          rec.displayName,
          {
            backup_id: rec.id,
            backup_name: rec.displayName,
            source_instance_id: rec.sourceInstanceId,
            source_server_name: rec.sourceServerName,
            cross_server: isCrossServer,
            restored_sections: restoredSections,
            restored_save_name: finalSaveName,
            save_overwritten: saveOverwritten,
            preserve_identity:
              wantSrvCfg && isCrossServer ? preserveIdentity : undefined,
            pre_restore_status: preRestoreStatus,
            pre_restore_backup_name: preRestoreBackupName,
            downloaded_mods: downloadedMods,
            extracted_mods_files_count: extractedModsFilesCount,
            mods_folder_cleared:
              extractedModsFilesCount !== undefined
                ? clearExistingMods
                : undefined,
            restored_files: restoredFiles,
            post_action: postAction,
            restarted,
          },
        );

        this.auditLog.record({
          event_kind: 'server_backup_restore',
          instance_id: targetItem.id,
          instance_name: targetItem.name,
          actor: opts.actor,
          trigger: 'manual',
          success: true,
          detail: {
            message: summaryMessage,
            backup_id: rec.id,
            backup_name: rec.displayName,
            source_instance_id: rec.sourceInstanceId,
            source_server_name: rec.sourceServerName,
            restored_sections: restoredSections,
            restored_save_name: finalSaveName,
            restored_files: restoredFiles,
            downloaded_mods: downloadedMods,
            downloaded_mods_count: downloadedMods.length,
            pre_restore_status: preRestoreStatus,
            restarted,
          },
        });

        return {
          ok: true,
          targetInstanceId: targetItem.id,
          targetServerName: targetItem.name,
          restoredSections,
          restoredSaveName: finalSaveName,
          downloadedMods,
          restarted,
        };
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const failSummary = `Failed to restore backup "${rec.displayName}" from "${rec.sourceServerName}" (sections: ${requestedSections.join(', ')}): ${errMsg}`;
        this.log.error(`[${targetItem.name}] ${failSummary}`);
        emitTargetLog(`Restore failed: ${errMsg}`);

        this.instanceHistory?.recordBackupRestore(
          targetItem.serverPath,
          opts.actor,
          false,
          rec.displayName,
          {
            backup_id: rec.id,
            backup_name: rec.displayName,
            source_instance_id: rec.sourceInstanceId,
            source_server_name: rec.sourceServerName,
            cross_server: isCrossServer,
            restored_sections: restoredSections,
            restored_save_name: finalSaveName,
            save_overwritten: saveOverwritten,
            preserve_identity:
              wantSrvCfg && isCrossServer ? preserveIdentity : undefined,
            pre_restore_status: preRestoreStatus,
            pre_restore_backup_name: preRestoreBackupName,
            downloaded_mods: downloadedMods,
            extracted_mods_files_count: extractedModsFilesCount,
            mods_folder_cleared:
              extractedModsFilesCount !== undefined
                ? clearExistingMods
                : undefined,
            restored_files: restoredFiles,
            post_action: postAction,
            restarted,
          },
          errMsg,
        );

        this.auditLog.record({
          event_kind: 'server_backup_restore',
          instance_id: targetItem.id,
          instance_name: targetItem.name,
          actor: opts.actor,
          trigger: 'manual',
          success: false,
          error: errMsg,
          detail: {
            message: `Restore failed for backup "${rec.displayName}" (source: "${rec.sourceServerName}", requested: [${requestedSections.join(', ')}])`,
            backup_id: rec.id,
            backup_name: rec.displayName,
            source_instance_id: rec.sourceInstanceId,
            source_server_name: rec.sourceServerName,
            restored_sections: restoredSections,
            downloaded_mods: downloadedMods,
          },
        });

        throw err;
      } finally {
        this.restoringInstances.delete(targetItem.id);
        this.restoringRecordIds.delete(rec.id);
      }
    });
  }

  private async downloadExactMissingModsForRestore(
    targetPm: PathManager,
    locks: ModVersionLockEntry[],
  ): Promise<string[]> {
    const missing = locks.filter((lock) => {
      if (!lock.enabled || this.portal.isBuiltin(lock.name)) return false;
      const localVers = installedModVersions(targetPm.modsDir, lock.name);
      return !localVers.includes(lock.version);
    });
    if (missing.length === 0) return [];

    const creds = this.portal.loadCredentials(
      targetPm,
      this.config.webPanel.global_username,
      this.config.webPanel.global_token,
    );
    if (!creds) {
      throw new BadRequestException('mod_portal_no_credentials');
    }

    const downloaded: string[] = [];
    const concurrency = Math.max(
      1,
      Math.min(6, this.config.webPanel.mod_download_concurrency || 4),
    );
    let idx = 0;

    const worker = async (): Promise<void> => {
      while (idx < missing.length) {
        const item = missing[idx++];
        const meta = await this.portal.fetchFull(item.name);
        const releases = Array.isArray(meta?.releases)
          ? (meta.releases as Record<string, unknown>[])
          : [];
        const exactRel = releases.find(
          (r) => safeTrim(r.version) === item.version,
        );
        if (!exactRel) {
          throw new BadRequestException(
            `mod_version_not_found_on_portal:${item.name}@${item.version}`,
          );
        }
        await this.portal.downloadRelease(
          exactRel,
          targetPm.modsDir,
          creds.user,
          creds.token,
        );
        this.portal.pruneOldZips(item.name, item.version, targetPm.modsDir);
        downloaded.push(`${item.name}@${item.version}`);
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, missing.length) }, () =>
        worker(),
      ),
    );
    return downloaded;
  }

  /**
   * Reconciles SQLite records with .meta.json files on disk:
   * 1) Recovers newer disk backups if the panel SQLite DB was rolled back.
   * 2) Prunes stale DB rows whose physical files were manually removed.
   */
  async reconcileDiskAndDb(): Promise<{ recovered: number; removed: number }> {
    let recovered = 0;
    let removed = 0;
    const root = this.paths.saveBackupsDir;
    if (!existsSync(root)) return { recovered, removed };

    const existingRecords = await this.recordRepo.find();
    const dbById = new Map(existingRecords.map((r) => [r.id, r]));

    // 1. Scan .meta.json files on disk to recover missing DB rows
    for (const dirent of readdirSync(root, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const instDir = join(root, dirent.name);
      for (const file of readdirSync(instDir)) {
        if (file.endsWith('.tmp.zip') || file.endsWith('.tmp')) {
          this.safeUnlink(join(instDir, file));
          continue;
        }
        if (!file.endsWith('.meta.json')) continue;
        try {
          const meta = JSON.parse(
            readFileSync(join(instDir, file), 'utf-8'),
          ) as ServerBackupMetaDisk;
          if (!meta?.id || dbById.has(meta.id)) continue;

          const hasSave =
            Boolean(meta.saveFileName) &&
            existsSync(join(instDir, String(meta.saveFileName)));
          const hasCfg =
            Boolean(meta.configFileName) &&
            existsSync(join(instDir, String(meta.configFileName)));
          const hasMods =
            Boolean(meta.modsFileName) &&
            existsSync(join(instDir, String(meta.modsFileName)));
          if (!hasSave && !hasCfg && !hasMods) continue;

          const rec = this.recordRepo.create({
            id: meta.id,
            sourceInstanceId: meta.sourceInstanceId || dirent.name,
            sourceServerName:
              meta.sourceServerName || meta.sourceInstanceId || dirent.name,
            policyId: meta.policyId ?? null,
            triggerType: meta.triggerType || 'manual',
            displayName: meta.displayName || file.replace(/\.meta\.json$/, ''),
            sections: Array.isArray(meta.sections) ? meta.sections : [],
            originalSaveName: meta.originalSaveName ?? null,
            saveFileName: hasSave ? meta.saveFileName : null,
            configFileName: hasCfg ? meta.configFileName : null,
            modsFileName: hasMods ? (meta.modsFileName ?? null) : null,
            metaFileName: file,
            saveSizeBytes: Number(meta.saveSizeBytes || 0),
            configSizeBytes: Number(meta.configSizeBytes || 0),
            modsSizeBytes: Number(meta.modsSizeBytes || 0),
            totalSizeBytes: Number(meta.totalSizeBytes || 0),
            saveSha256: meta.saveSha256 ?? null,
            configSha256: meta.configSha256 ?? null,
            modsSha256: meta.modsSha256 ?? null,
            sourceSaveMtimeMs: meta.sourceSaveMtimeMs ?? null,
            pinned: Boolean(meta.pinned),
            pinNote: safeStr(meta.pinNote),
            factorioVersion: meta.factorioVersion ?? null,
            baseMod: meta.baseMod ?? null,
            modsCount: Number(meta.modsCount || 0),
            modsSummaryJson: JSON.stringify(meta.modsSummary ?? []),
            createdAt: meta.createdAt ? new Date(meta.createdAt) : new Date(),
          });
          await this.recordRepo.save(rec);
          dbById.set(rec.id, rec);
          recovered += 1;
        } catch {
          /* ignore malformed sidecar */
        }
      }
    }

    // 2. Remove orphan DB rows whose files were manually deleted from disk
    const orphanIds: string[] = [];
    for (const rec of existingRecords) {
      const instDir = join(root, rec.sourceInstanceId);
      const saveOk =
        Boolean(rec.saveFileName) &&
        existsSync(join(instDir, String(rec.saveFileName)));
      const cfgOk =
        Boolean(rec.configFileName) &&
        existsSync(join(instDir, String(rec.configFileName)));
      const modsOk =
        Boolean(rec.modsFileName) &&
        existsSync(join(instDir, String(rec.modsFileName)));
      if (!saveOk && !cfgOk && !modsOk) {
        if (rec.metaFileName) {
          this.safeUnlink(join(instDir, rec.metaFileName));
        }
        orphanIds.push(rec.id);
      }
    }

    if (orphanIds.length > 0) {
      await this.recordRepo.delete(orphanIds);
      removed = orphanIds.length;
    }

    if (recovered > 0 || removed > 0) {
      this.log.log(
        `Server backup vault reconciled: recovered=${recovered}, removed=${removed}`,
      );
    }
    return { recovered, removed };
  }

  private writeMetaDisk(metaPath: string, meta: ServerBackupMetaDisk): void {
    const tmp = `${metaPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', 'utf-8');
    renameSync(tmp, metaPath);
  }

  private syncMetaDiskFromEntity(rec: ServerBackupRecord): void {
    if (!rec.metaFileName) return;
    const dir = this.instanceVaultDir(rec.sourceInstanceId);
    const metaPath = safeJoin(dir, rec.metaFileName);
    if (!metaPath || !existsSync(metaPath)) return;
    try {
      const existing = JSON.parse(
        readFileSync(metaPath, 'utf-8'),
      ) as ServerBackupMetaDisk;
      existing.displayName = rec.displayName;
      existing.pinned = Boolean(rec.pinned);
      existing.pinNote = rec.pinNote || '';
      this.writeMetaDisk(metaPath, existing);
    } catch {
      /* ignore */
    }
  }

  private deleteRecordFilesFromDisk(rec: ServerBackupRecord): void {
    const dir = join(this.paths.saveBackupsDir, rec.sourceInstanceId);
    for (const fname of [
      rec.saveFileName,
      rec.configFileName,
      rec.modsFileName,
      rec.metaFileName,
    ]) {
      if (!fname) continue;
      const full = safeJoin(dir, fname);
      if (full) this.safeUnlink(full);
    }
  }

  private safeUnlink(p: string): void {
    try {
      if (existsSync(p)) unlinkSync(p);
    } catch {
      /* ignore */
    }
  }
}
