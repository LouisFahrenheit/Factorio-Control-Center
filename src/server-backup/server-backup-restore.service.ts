import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import type { CloudBackupService } from '../cloud-backup/cloud-backup.service';
import type { FccConfigService } from '../config/fcc-config.service';
import type { InstancesService } from '../instances/instances.service';
import type { AuditLogService } from '../maintenance/audit-log.service';
import { isValidModSettingsBuffer } from '../ops/factorio-data-codec';
import type { ModSettingsSchemaService } from '../ops/files/mod-settings-schema.service';
import type { InstanceHistoryService } from '../ops/instance-history.service';
import { resolveModDisplayTitlesBatch } from '../ops/mod-display-titles.util';
import type { ModPortalService } from '../ops/mod-portal/mod-portal.service';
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
import type { RuntimeService } from '../ops/runtime.service';
import { safeTrim } from '../common/trim.util';
import type { ServerBackupRecord } from './server-backup-record.entity';
import {
  extractModsFolderZipStream,
  isFactorioVersionCompatible,
  mergeServerSettingsPreservingIdentity,
  readConfigsZipEntries,
  stripBackupTimestampPrefix,
} from './server-backup-archive.util';
import type { ServerBackupVaultOps } from './server-backup-vault.service';
import type {
  BackupModsSummaryItem,
  ModVersionLockEntry,
  RunInstanceBackupOptions,
  RunInstanceBackupResult,
  ServerBackupInspectModDiff,
  ServerBackupInspectResult,
  ServerBackupRestoreOptions,
  ServerBackupSection,
} from './server-backup.types';

const RESTORE_STOP_TIMEOUT_MS = 180_000;
const RESTORE_KILL_TIMEOUT_MS = 30_000;

export interface ServerBackupRestoreOpsDeps {
  log: Logger;
  config: FccConfigService;
  instances: InstancesService;
  runtime: RuntimeService;
  portal: ModPortalService;
  modSettingsSchema: ModSettingsSchemaService;
  auditLog: AuditLogService;
  instanceHistory?: InstanceHistoryService;
  restoringInstances: Set<string>;
  restoringRecordIds: Set<string>;
  vaultOps: ServerBackupVaultOps;
  cloudBackups?: CloudBackupService;
  getRecordByIdOrThrow: (id: string) => Promise<ServerBackupRecord>;
  withInstanceLock: <T>(instanceId: string, fn: () => Promise<T>) => Promise<T>;
  runInstanceBackupUnlocked: (
    item: { id: string; name: string; serverPath: string; launchSave: string },
    opts: RunInstanceBackupOptions,
  ) => Promise<RunInstanceBackupResult>;
}

export class ServerBackupRestoreOps {
  constructor(private readonly deps: ServerBackupRestoreOpsDeps) {}

  async inspectForTarget(
    backupId: string,
    targetInstanceIdRaw?: string,
    uiLangRaw?: string,
  ): Promise<ServerBackupInspectResult> {
    const rec = await this.deps.getRecordByIdOrThrow(backupId);
    const targetId = safeTrim(targetInstanceIdRaw) || rec.sourceInstanceId;
    const targetInst = this.deps.instances.getById(targetId);

    const targetVer = targetInst
      ? gameVersion(targetInst.serverPath) || null
      : null;
    const targetPm = targetInst ? new PathManager(targetInst.serverPath) : null;
    const rt = targetInst ? this.deps.runtime.get(targetInst.id) : undefined;
    const targetRunning = targetInst
      ? this.deps.runtime.isRunning(targetInst.id)
      : false;
    const targetActiveSave = targetRunning && rt?.saveName ? rt.saveName : '';

    const hasPortalCredentials = targetPm
      ? Boolean(
          this.deps.portal.loadCredentials(
            targetPm,
            this.deps.config.webPanel.global_username,
            this.deps.config.webPanel.global_token,
          ),
        )
      : false;

    let configFiles: string[] = [];
    let modEntries: { name: string; version: string; enabled: boolean }[] = [];

    if (rec.hasLocalFiles === false && this.deps.cloudBackups) {
      await this.deps.cloudBackups.ensureServerBackupLocalFiles(rec);
    }

    const dir = this.deps.vaultOps.instanceVaultDir(rec.sourceInstanceId);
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
            uiLang: safeTrim(uiLangRaw) || this.deps.config.langCode,
            translateModNames: this.deps.config.translateModNames,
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
    const rec = await this.deps.getRecordByIdOrThrow(backupId);
    const targetItem = this.deps.instances.getById(opts.targetInstanceId);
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

    if (this.deps.cloudBackups) {
      await this.deps.cloudBackups.ensureServerBackupLocalFiles(rec);
    }

    const sourceVaultDir = this.deps.vaultOps.instanceVaultDir(
      rec.sourceInstanceId,
    );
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
      this.deps.runtime.appendSystemLog?.(
        targetItem.id,
        `[Backup Restore] ${msg}`,
      );
    };

    const rawDesiredSaveName = wantSave
      ? safeZipName(
          safeTrim(opts.targetSaveName) ||
            rec.originalSaveName ||
            stripBackupTimestampPrefix(rec.saveFileName || 'restored.zip'),
        ) || `restored_${readableSaveStamp()}.zip`
      : null;

    return this.deps.withInstanceLock(targetItem.id, async () => {
      this.deps.restoringInstances.add(targetItem.id);
      this.deps.restoringRecordIds.add(rec.id);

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
        const wasRunning = this.deps.runtime.isRunning(targetItem.id);
        const rt = this.deps.runtime.get(targetItem.id);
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
        this.deps.log.log(`[${targetItem.name}] ${startSummary}`);
        emitTargetLog(startSummary);

        // Optional pre-restore safety backup on target server before stopping/overwriting
        if (opts.createPreRestoreBackup !== false) {
          const targetHasExistingState =
            targetPm.listSaves().length > 0 ||
            existsSync(targetPm.serverSettings) ||
            (existsSync(targetPm.modsDir) &&
              readdirSync(targetPm.modsDir).length > 0);
          if (targetHasExistingState) {
            const preRes = await this.deps.runInstanceBackupUnlocked(
              targetItem,
              {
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
              },
            );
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
          const stopRes = await this.deps.runtime.stop(targetItem.id);
          if (!stopRes.ok && stopRes.error !== 'not_running') {
            throw new BadRequestException(stopRes.error || 'stop_failed');
          }
          let stopped = await this.deps.runtime.waitUntilStopped(
            targetItem.id,
            RESTORE_STOP_TIMEOUT_MS,
          );
          if (!stopped) {
            emitTargetLog(
              'Graceful stop timed out; force-killing server process...',
            );
            const killRes = await this.deps.runtime.kill(targetItem.id);
            if (killRes.ok) {
              stopped = await this.deps.runtime.waitUntilStopped(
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

          this.deps.modSettingsSchema.invalidateInstance(targetItem.id);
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
              const wp = this.deps.config.webPanel;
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
            this.deps.portal.clearVerifyCache();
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
            await this.deps.instances.update(targetItem.id, {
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
            this.deps.instances.getById(targetItem.id) ?? targetItem;
          const startRes = await this.deps.runtime.start(refreshedTarget);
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

        this.deps.log.log(`[${targetItem.name}] ${summaryMessage}`);
        emitTargetLog(`Restore completed: ${detailParts.join('; ')}`);

        this.deps.instanceHistory?.recordBackupRestore(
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

        this.deps.auditLog.record({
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
        this.deps.log.error(`[${targetItem.name}] ${failSummary}`);
        emitTargetLog(`Restore failed: ${errMsg}`);

        this.deps.instanceHistory?.recordBackupRestore(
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

        this.deps.auditLog.record({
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
        this.deps.restoringInstances.delete(targetItem.id);
        this.deps.restoringRecordIds.delete(rec.id);
      }
    });
  }

  private async downloadExactMissingModsForRestore(
    targetPm: PathManager,
    locks: ModVersionLockEntry[],
  ): Promise<string[]> {
    const missing = locks.filter((lock) => {
      if (!lock.enabled || this.deps.portal.isBuiltin(lock.name)) return false;
      const localVers = installedModVersions(targetPm.modsDir, lock.name);
      return !localVers.includes(lock.version);
    });
    if (missing.length === 0) return [];

    const creds = this.deps.portal.loadCredentials(
      targetPm,
      this.deps.config.webPanel.global_username,
      this.deps.config.webPanel.global_token,
    );
    if (!creds) {
      throw new BadRequestException('mod_portal_no_credentials');
    }

    const downloaded: string[] = [];
    const concurrency = Math.max(
      1,
      Math.min(6, this.deps.config.webPanel.mod_download_concurrency || 4),
    );
    let idx = 0;

    const worker = async (): Promise<void> => {
      while (idx < missing.length) {
        const item = missing[idx++];
        const meta = await this.deps.portal.fetchFull(item.name);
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
        await this.deps.portal.downloadRelease(
          exactRel,
          targetPm.modsDir,
          creds.user,
          creds.token,
        );
        this.deps.portal.pruneOldZips(
          item.name,
          item.version,
          targetPm.modsDir,
        );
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
}
