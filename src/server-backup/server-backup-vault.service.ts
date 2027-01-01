import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { createHash, randomUUID } from 'crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import type { CloudBackupService } from '../cloud-backup/cloud-backup.service';
import type { PathsService } from '../config/paths.service';
import type { InstancesService } from '../instances/instances.service';
import type { AuditLogService } from '../maintenance/audit-log.service';
import { isValidModSettingsBuffer } from '../ops/factorio-data-codec';
import type { ModPortalService } from '../ops/mod-portal/mod-portal.service';
import { gameVersion, safeJoin } from '../ops/ops-utils';
import {
  type SaveInspectService,
  saveFactorioVersionStr,
  saveModVersionStr,
  validateFactorioSaveInspect,
} from '../ops/save-inspect/save-inspect.service';
import { safeStr, safeTrim } from '../common/trim.util';
import type { ServerBackupPolicy } from './server-backup-policy.entity';
import type { ServerBackupRecord } from './server-backup-record.entity';
import {
  buildRedactedConfigsZipBuffer,
  type collectConfigBundleFiles,
  computeRecordIdsToPrune,
  computeSaveZipContentHash,
  formatBackupFileTimestamp,
  inspectUploadedModsZip,
  readConfigsZipEntries,
  resolveSoftestRetentionLimits,
  sanitizeBackupStem,
  streamCopyAndHashFile,
  stripBackupTimestampPrefix,
} from './server-backup-archive.util';
import { resolveInstanceVaultDir } from './server-backup-dto.util';
import type {
  BackupModsSummaryItem,
  ModVersionLockEntry,
  RunInstanceBackupOptions,
  RunInstanceBackupResult,
  ServerBackupMetaDisk,
  ServerBackupRecordDto,
  ServerBackupSection,
  UploadServerBackupOptions,
} from './server-backup.types';

const ALLOWED_CONFIG_ARCHIVE_PATHS = new Set<string>([
  'mod_config/mod-list.json',
  'mod_config/mod-settings.dat',
  'mod_config/mod-versions-lock.json',
  'server_config/server-settings.json',
  'server_config/server-adminlist.json',
  'server_config/server-banlist.json',
  'server_config/server-whitelist.json',
]);

export interface CommitBackupArtifactsParams {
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
}

export interface ServerBackupVaultOpsDeps {
  log: Logger;
  recordRepo: Repository<ServerBackupRecord>;
  policyRepo: Repository<ServerBackupPolicy>;
  paths: PathsService;
  instances: InstancesService;
  saveInspect: SaveInspectService;
  portal: ModPortalService;
  auditLog: AuditLogService;
  restoringRecordIds: ReadonlySet<string>;
  cloudBackups?: CloudBackupService;
}

export class ServerBackupVaultOps {
  constructor(private readonly deps: ServerBackupVaultOpsDeps) {}

  instanceVaultDir(instanceId: string): string {
    return resolveInstanceVaultDir(this.deps.paths.saveBackupsDir, instanceId);
  }

  async uploadBackup(
    opts: UploadServerBackupOptions,
    withInstanceLock: <T>(
      instanceId: string,
      fn: () => Promise<T>,
    ) => Promise<T>,
    commitBackupArtifacts: (
      params: CommitBackupArtifactsParams,
    ) => Promise<RunInstanceBackupResult>,
  ): Promise<ServerBackupRecordDto> {
    const item = this.deps.instances.getById(opts.instanceId);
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

      const inspected = await this.deps.saveInspect.inspectSaveZip(file.path);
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
            .filter((m) => !this.deps.portal.isBuiltin(m.name))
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

    return withInstanceLock(item.id, async () => {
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

      const committed = await commitBackupArtifacts({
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

      this.deps.auditLog.record({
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

  async pruneInstanceBackupsUnlocked(instanceId: string): Promise<number> {
    const policies = await this.deps.policyRepo.find({
      where: { enabled: true },
    });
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

    const records = (
      await this.deps.recordRepo.find({
        where: { sourceInstanceId: instanceId },
        order: { createdAt: 'DESC' },
      })
    ).filter((r) => r.hasLocalFiles !== false);

    const idsToDelete = computeRecordIdsToPrune(
      records.map((r) => ({
        id: r.id,
        pinned: Boolean(r.pinned) || this.deps.restoringRecordIds.has(r.id),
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

    const cloudBidirIds = this.deps.cloudBackups
      ? await this.deps.cloudBackups.getSyncedBidirectionalBackupIdSet('server')
      : new Set<string>();

    const byId = new Map(records.map((r) => [r.id, r]));
    const dbDeleteIds: string[] = [];
    for (const id of idsToDelete) {
      const rec = byId.get(id);
      if (!rec) continue;
      this.deleteRecordFilesFromDisk(rec);
      if (cloudBidirIds.has(id)) {
        rec.hasLocalFiles = false;
        await this.deps.recordRepo.save(rec);
      } else {
        dbDeleteIds.push(id);
      }
    }
    if (dbDeleteIds.length > 0) {
      await this.deps.recordRepo.delete(dbDeleteIds);
    }
    return idsToDelete.length;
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

  async reconcileDiskAndDb(): Promise<{ recovered: number; removed: number }> {
    let recovered = 0;
    let removed = 0;
    const root = this.deps.paths.saveBackupsDir;
    if (!existsSync(root)) return { recovered, removed };

    const existingRecords = await this.deps.recordRepo.find();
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

          const rec = this.deps.recordRepo.create({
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
          await this.deps.recordRepo.save(rec);
          dbById.set(rec.id, rec);
          recovered += 1;
        } catch {
          /* ignore malformed sidecar */
        }
      }
    }

    // 2. Remove orphan DB rows whose files were manually deleted from disk
    const cloudBidirIds = this.deps.cloudBackups
      ? await this.deps.cloudBackups.getSyncedBidirectionalBackupIdSet('server')
      : new Set<string>();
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
        if (cloudBidirIds.has(rec.id)) {
          if (rec.hasLocalFiles !== false) {
            rec.hasLocalFiles = false;
            await this.deps.recordRepo.save(rec);
          }
        } else {
          orphanIds.push(rec.id);
        }
      } else if (rec.hasLocalFiles === false) {
        rec.hasLocalFiles = true;
        await this.deps.recordRepo.save(rec);
      }
    }

    if (orphanIds.length > 0) {
      await this.deps.recordRepo.delete(orphanIds);
      removed = orphanIds.length;
    }

    if (recovered > 0 || removed > 0) {
      this.deps.log.log(
        `Server backup vault reconciled: recovered=${recovered}, removed=${removed}`,
      );
    }
    return { recovered, removed };
  }

  writeMetaDisk(metaPath: string, meta: ServerBackupMetaDisk): void {
    const tmp = `${metaPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', 'utf-8');
    renameSync(tmp, metaPath);
  }

  syncMetaDiskFromEntity(rec: ServerBackupRecord): void {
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

  deleteRecordFilesFromDisk(rec: ServerBackupRecord): void {
    const dir = join(this.deps.paths.saveBackupsDir, rec.sourceInstanceId);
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

  safeUnlink(p: string): void {
    try {
      if (existsSync(p)) unlinkSync(p);
    } catch {
      /* ignore */
    }
  }
}
