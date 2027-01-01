import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'fs';
import { join } from 'path';
import type { CloudBackupService } from '../cloud-backup/cloud-backup.service';
import type { InstancesService } from '../instances/instances.service';
import type { AuditLogService } from '../maintenance/audit-log.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { ModPortalService } from '../ops/mod-portal/mod-portal.service';
import { gameVersion, safeJoin, safeZipName } from '../ops/ops-utils';
import { PathManager } from '../ops/path-manager';
import type { RuntimeService } from '../ops/runtime.service';
import {
  type SaveInspectService,
  saveFactorioVersionStr,
  saveModVersionStr,
  validateFactorioSaveInspect,
} from '../ops/save-inspect/save-inspect.service';
import { safeTrim } from '../common/trim.util';
import type { ServerBackupRecord } from './server-backup-record.entity';
import {
  collectConfigBundleFiles,
  computeModsFolderHash,
  computeSaveZipContentHash,
  formatBackupFileTimestamp,
  sanitizeBackupStem,
  streamCopyAndHashFile,
  writeConfigsZipAtomic,
  writeModsFolderZipAtomic,
} from './server-backup-archive.util';
import { mapBackupRecordToDto } from './server-backup-dto.util';
import type {
  CommitBackupArtifactsParams,
  ServerBackupVaultOps,
} from './server-backup-vault.service';
import type {
  BackupModsSummaryItem,
  InstanceBackupCheckState,
  ModBackupMode,
  RunInstanceBackupOptions,
  RunInstanceBackupResult,
  ServerBackupMetaDisk,
  ServerBackupSection,
  SourceSaveMode,
} from './server-backup.types';

const RCON_SAVE_SETTLE_TIMEOUT_MS = 15_000;
const RCON_SAVE_POLL_MS = 250;

export interface ServerBackupCreateOpsDeps {
  log: Logger;
  recordRepo: Repository<ServerBackupRecord>;
  instances: InstancesService;
  runtime: RuntimeService;
  saveInspect: SaveInspectService;
  portal: ModPortalService;
  auditLog: AuditLogService;
  notifications: NotificationsService;
  checkStates: Map<string, InstanceBackupCheckState>;
  vaultOps: ServerBackupVaultOps;
  cloudBackups?: CloudBackupService;
}

export class ServerBackupCreateOps {
  constructor(private readonly deps: ServerBackupCreateOpsDeps) {}

  async runInstanceBackupUnlocked(
    item: { id: string; name: string; serverPath: string; launchSave: string },
    opts: RunInstanceBackupOptions,
  ): Promise<RunInstanceBackupResult> {
    try {
      const res = await this.executeInstanceBackupUnlocked(item, opts);
      this.deps.checkStates.set(item.id, {
        instanceId: item.id,
        checkedAt: new Date().toISOString(),
        status: res.status,
        detail: res.reason || res.error,
      });

      if (res.status === 'backed_up' && res.record) {
        this.deps.auditLog.record({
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
          void this.deps.notifications.onServerBackupSuccess(item.id, {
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
      this.deps.log.error(
        `Server backup failed for "${item.name}" (${item.id}): ${msg}`,
      );
      this.deps.checkStates.set(item.id, {
        instanceId: item.id,
        checkedAt: new Date().toISOString(),
        status: 'failed',
        detail: msg,
      });
      this.deps.auditLog.record({
        event_kind: 'server_backup_create',
        instance_id: item.id,
        instance_name: item.name,
        actor: opts.actor,
        trigger: opts.triggerType === 'manual' ? 'manual' : 'scheduled',
        success: false,
        error: msg,
      });
      void this.deps.notifications.onServerBackupFailed(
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

  async executeInstanceBackupUnlocked(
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
    const vaultDir = this.deps.vaultOps.instanceVaultDir(item.id);
    mkdirSync(vaultDir, { recursive: true });

    const saveMode: SourceSaveMode = opts.sourceSaveMode ?? 'active_or_latest';
    const skipUnchanged = opts.skipIfUnchanged !== false && !opts.force;

    if (includeSave && !opts.explicitSaveName) {
      await this.flushRunningServerSave(item.id, pm);
    }

    const configBundle = collectConfigBundleFiles({
      serverPath: item.serverPath,
      includeModConfig,
      includeServerConfig,
    });

    const modsFolderHash = wantFullMods
      ? await computeModsFolderHash(pm.modsDir)
      : null;
    const archiveFullModsDir =
      wantFullMods && modsFolderHash !== null ? pm.modsDir : null;

    const recentRecords = await this.deps.recordRepo.find({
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
      this.deps.vaultOps.safeUnlink(stagingPath);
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
    const inspected = await this.deps.saveInspect.inspectSaveZip(stagingPath);
    const valid = validateFactorioSaveInspect(inspected);
    if (!valid.ok) {
      this.deps.vaultOps.safeUnlink(stagingPath);
      throw new BadRequestException(valid.error);
    }

    const fv = inspected.header
      ? saveFactorioVersionStr(inspected.header.factorio_version)
      : gameVersion(item.serverPath) || null;
    const baseMod = inspected.header?.base_mod || null;
    const saveMods: BackupModsSummaryItem[] = inspected.header
      ? inspected.header.mods
          .filter((m) => !this.deps.portal.isBuiltin(m.name))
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

  async commitBackupArtifacts(
    params: CommitBackupArtifactsParams,
  ): Promise<RunInstanceBackupResult> {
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
      this.deps.vaultOps.writeMetaDisk(
        join(params.vaultDir, metaFileName),
        meta,
      );

      const rec = this.deps.recordRepo.create({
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
        hasLocalFiles: true,
        createdAt,
      });

      await this.deps.recordRepo.save(rec);
      await this.deps.vaultOps.pruneInstanceBackupsUnlocked(params.item.id);

      if (
        this.deps.cloudBackups &&
        Array.isArray(params.opts.storageTargetIds) &&
        params.opts.storageTargetIds.length > 0
      ) {
        await this.deps.cloudBackups.enqueueServerBackup(
          rec,
          params.opts.storageTargetIds,
        );
      }

      return {
        instanceId: params.item.id,
        instanceName: params.item.name,
        status: 'backed_up',
        record: mapBackupRecordToDto(
          rec,
          this.deps.instances.getById(rec.sourceInstanceId),
        ),
      };
    } catch (err: unknown) {
      if (params.stagingSavePath)
        this.deps.vaultOps.safeUnlink(params.stagingSavePath);
      if (params.stagingModsPath)
        this.deps.vaultOps.safeUnlink(params.stagingModsPath);
      if (saveFileName)
        this.deps.vaultOps.safeUnlink(join(params.vaultDir, saveFileName));
      if (configFileName)
        this.deps.vaultOps.safeUnlink(join(params.vaultDir, configFileName));
      if (modsFileName)
        this.deps.vaultOps.safeUnlink(join(params.vaultDir, modsFileName));
      throw err;
    }
  }

  private async flushRunningServerSave(
    instanceId: string,
    pm: PathManager,
  ): Promise<void> {
    if (!this.deps.runtime.isRunning(instanceId)) return;
    const rt = this.deps.runtime.get(instanceId);
    if (!rt?.inGame) return;

    const beforeMaxMtime = pm
      .listSaves()
      .reduce((mx, s) => Math.max(mx, s.mtime), 0);

    const rconRes = await this.deps.runtime.rconExec(instanceId, '/save');
    if (!rconRes.ok) {
      this.deps.log.warn(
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
    const rt = this.deps.runtime.get(instanceId);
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
}
