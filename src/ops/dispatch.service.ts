import { safeStr, safeTrim } from '../common/trim.util';
import { Inject, Injectable, forwardRef } from '@nestjs/common';
import { InstancesService } from '../instances/instances.service';
import { InstanceSummaryService } from '../instances/instance-summary.service';
import { InstanceBootstrapService } from '../instances/instance-bootstrap.service';
import { MaintenanceService } from '../maintenance/maintenance.service';
import { LocaleService } from '../locale/locale.service';
import { ServerOpsService } from './server/server-ops.service';
import type { CreateSaveOptions } from './map-gen/map-gen-ops.service';
import { SavesOpsService } from './saves/saves-ops.service';
import { FilesOpsService } from './files/files-ops.service';
import { ModSettingsSchemaService } from './files/mod-settings-schema.service';
import { PlayersOpsService } from './players/players-ops.service';
import { ModsOpsService } from './mods/mods-ops.service';
import { ModpacksOpsService } from './modpacks/modpacks-ops.service';
import { MapPresetsOpsService } from './map-presets/map-presets-ops.service';
import { FactorioUpdateService } from './factorio-update/factorio-update.service';
import { CommandsCatalogService } from './commands-catalog.service';
import { diffCommandsCatalog } from './commands-catalog-history.util';
import { ProgramOpsService } from './program/program-ops.service';
import { AuditLogService } from '../maintenance/audit-log.service';
import { WebPanelEventLogService } from '../logging/web-panel-event-log.service';
import { InstanceHistoryService } from './instance-history.service';
import { LOG_HISTORY_DEFAULT_TAIL } from './ops-utils';

function parseModEnabledFlag(value: unknown): boolean {
  if (value === false || value === 'false' || value === 0 || value === '0')
    return false;
  if (value === true || value === 'true' || value === 1 || value === '1')
    return true;
  return !!value;
}

const s = (v: unknown, fallback = '') => safeStr(v, fallback);

const AUDIT_OP_KIND: Record<string, string> = {
  write_server_settings: 'server_settings',
  mod_settings_write_json: 'mod_settings',
  write_mod_list: 'mod_list',
  mods_remove: 'mod_remove',
  upload_mod_archive: 'mod_install',
  upload_mod_settings_dat: 'mod_settings',
  mods_set_enabled: 'mod_toggle',
  mods_set_all_enabled: 'mod_toggle',
  mods_disable_conflicts: 'mod_toggle',
  mods_rollback_restore: 'mod_rollback',
  mods_rollbacks_clear: 'mod_rollback_clear',
  modpack_activate: 'modpack_activate',
  modpack_save_current: 'modpack_save',
  modpack_import_upload: 'modpack_import',
  rename_save: 'save_rename',
  delete_save: 'save_delete',
  duplicate_save: 'save_duplicate',
  set_launch_save: 'save_launch',
  upload_save_archive: 'save_upload',
  create_save: 'save_create',
  transfer_save: 'save_transfer',
  set_server_ini: 'server_config',
};

@Injectable()
export class DispatchService {
  constructor(
    private readonly instances: InstancesService,
    private readonly instanceSummary: InstanceSummaryService,
    private readonly instanceBootstrap: InstanceBootstrapService,
    private readonly server: ServerOpsService,
    private readonly saves: SavesOpsService,
    private readonly files: FilesOpsService,
    private readonly modSettingsSchema: ModSettingsSchemaService,
    private readonly players: PlayersOpsService,
    private readonly mods: ModsOpsService,
    private readonly modpacks: ModpacksOpsService,
    private readonly mapPresets: MapPresetsOpsService,
    private readonly factorioUpdate: FactorioUpdateService,
    private readonly program: ProgramOpsService,
    private readonly commands: CommandsCatalogService,
    private readonly locale: LocaleService,
    @Inject(forwardRef(() => MaintenanceService))
    private readonly maintenance: MaintenanceService,
    private readonly auditLog: AuditLogService,
    private readonly webEventLog: WebPanelEventLogService,
    private readonly instanceHistory: InstanceHistoryService,
  ) {}

  async dispatch(
    op: string,
    kwargs: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const result = await this.runDispatch(op, kwargs);
    if (!kwargs._maintenance_internal) {
      try {
        this.auditAfterOp(op, kwargs, result);
      } catch {
        /* ignore audit failures */
      }
      try {
        this.webEventLog.logDispatchOp(op, kwargs, result);
      } catch {
        /* ignore web log failures */
      }
      try {
        this.instanceHistory.recordFromDispatch(op, kwargs, result);
      } catch {
        /* ignore history failures */
      }
    }
    return result;
  }

  private async runDispatch(
    op: string,
    kwargs: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    switch (op) {
      case 'instances_list':
        return { ...this.instanceSummary.list() };
      case 'instances_add':
        return this.instances.add(kwargs);
      case 'instances_update':
        return this.instances.update(s(kwargs.id, ''), kwargs);
      case 'instances_clone':
        return this.instances.clone(s(kwargs.id, ''), s(kwargs.name, ''));
      case 'instances_remove': {
        const id = s(kwargs.id, '');
        const result = await this.instances.remove(id, {
          deleteFromDisk: !!kwargs.deleteFromDisk,
          deleteData: !!kwargs.deleteData,
          deleteBackups: !!kwargs.deleteBackups,
        });
        if (result.ok && id) this.modSettingsSchema.invalidateInstance(id);
        return result;
      }
      case 'instances_select':
        return this.instances.select(s(kwargs.id, ''));
      case 'instance_maintenance_lock':
        return this.instanceMaintenanceLock(kwargs);
      case 'instance_bootstrap_start':
        return this.instanceBootstrap.start(kwargs);
      case 'instance_bootstrap_status':
        return this.instanceBootstrap.status();
      case 'instance_bootstrap_stop':
        return this.instanceBootstrap.stop();
      case 'instance_bootstrap_windows_clients':
        return this.instanceBootstrap.discoverWindowsClients(kwargs);
      case 'instance_bootstrap_rebuild_hybrid': {
        const targetId =
          safeTrim(kwargs.instanceId) || this.instances.getSelectedId();
        if (!targetId) {
          return { ok: false, error: 'api_error_unknown_instance' };
        }
        const status = await this.instances.withInstance(targetId, () =>
          this.server.status(),
        );
        if (status?.running) {
          return { ok: false, error: 'hybrid_rebuild_stop_server_first' };
        }
        return this.instanceBootstrap.rebuildHybrid({
          ...kwargs,
          instanceId: targetId,
        });
      }
      case 'status':
        return this.server.status();
      case 'start_server': {
        const startId = safeTrim(this.instances.getSelectedId());
        const pendingManualStart = startId
          ? this.maintenance.hasPendingManual(startId)
          : false;
        const startResult = await this.server.start();
        if (
          pendingManualStart &&
          startResult.ok !== false &&
          startId &&
          !kwargs._maintenance_internal
        ) {
          this.maintenance.resumeManualWhenRunning(
            startId,
            safeTrim(kwargs.web_actor ?? kwargs.actor) || undefined,
          );
        }
        return startResult;
      }
      case 'stop_server':
        return this.server.stop();
      case 'cancel_watchdog':
        return this.server.cancelWatchdog();
      case 'restart_server': {
        const restartId = safeTrim(this.instances.getSelectedId());
        const pendingManualRestart = restartId
          ? this.maintenance.hasPendingManual(restartId)
          : false;
        const restartResult = await this.server.restart();
        if (
          pendingManualRestart &&
          restartResult.ok !== false &&
          restartId &&
          !kwargs._maintenance_internal
        ) {
          this.maintenance.resumeManualWhenRunning(
            restartId,
            safeTrim(kwargs.web_actor ?? kwargs.actor) || undefined,
          );
        }
        return restartResult;
      }
      case 'kill_server':
        return this.server.kill();
      case 'save_game':
        return this.server.saveGame();
      case 'backup':
        return this.server.backup();
      case 'create_save':
        return this.server.createSave({
          name: s(kwargs.name, ''),
          mode: kwargs.mode as CreateSaveOptions['mode'],
          preset: kwargs.preset != null ? s(kwargs.preset) : undefined,
          seed: kwargs.seed != null ? Number(kwargs.seed) : undefined,
          map_gen_settings:
            kwargs.map_gen_settings as CreateSaveOptions['map_gen_settings'],
          map_settings:
            kwargs.map_settings as CreateSaveOptions['map_settings'],
          map_exchange_string:
            kwargs.map_exchange_string != null
              ? s(kwargs.map_exchange_string)
              : undefined,
        });
      case 'rcon_exec':
        return this.server.rconExec(
          s(kwargs.command, ''),
          kwargs.source ? s(kwargs.source) : undefined,
        );
      case 'chat_send_text':
        return this.server.chatSendText(s(kwargs.message, ''));
      case 'log_tail':
        return this.server.logTail(
          Number(kwargs.tail || 500),
          s(kwargs.instance_id, ''),
        );
      case 'log_file_history':
        return this.server.logFileHistory(
          Number(kwargs.tail || LOG_HISTORY_DEFAULT_TAIL),
          s(kwargs.instance_id, ''),
          kwargs.full === true ||
            kwargs.full === 'true' ||
            kwargs.full === 1 ||
            kwargs.full === '1',
        );
      case 'program_log_history':
        return this.program.programLogHistory(
          s(kwargs.kind, ''),
          Number(kwargs.tail || LOG_HISTORY_DEFAULT_TAIL),
          kwargs.full === true ||
            kwargs.full === 'true' ||
            kwargs.full === 1 ||
            kwargs.full === '1',
        );
      case 'chat_log_tail':
        return this.server.chatLogTail(Number(kwargs.tail || 500));
      case 'list_saves':
        return this.saves.list();
      case 'get_save_download_path':
        return this.saves.downloadPath(s(kwargs.name, ''));
      case 'inspect_save':
        return this.saves.inspectSave(
          s(kwargs.name, ''),
          s(kwargs.ui_lang, ''),
        );
      case 'inspect_uploaded_save_mods':
        return this.saves.inspectUploadedSaveMods(
          s(kwargs.tmp_path, ''),
          s(kwargs.ui_lang, ''),
        );
      case 'rename_save':
        return this.saves.rename(s(kwargs.name, ''), s(kwargs.new_name, ''));
      case 'delete_save':
        return this.saves.delete(s(kwargs.name, ''));
      case 'duplicate_save':
        return this.saves.duplicate(s(kwargs.name, ''));
      case 'set_launch_save':
        return this.saves.setLaunchSave(s(kwargs.name, ''));
      case 'transfer_save':
        return this.saves.transfer(
          s(kwargs.name, ''),
          s(kwargs.target_instance_id ?? kwargs.target_server_id),
          {
            mode: kwargs.mode === 'move' ? 'move' : 'copy',
            target_name: kwargs.target_name ? s(kwargs.target_name) : undefined,
            overwrite:
              kwargs.overwrite === true ||
              kwargs.overwrite === 'true' ||
              kwargs.overwrite === 1 ||
              kwargs.overwrite === '1',
          },
        );
      case 'upload_save_archive':
        return this.saves.uploadArchive(
          s(kwargs.tmp_path, ''),
          s(kwargs.name, ''),
        );
      case 'read_server_settings':
        return this.files.readServerSettings(kwargs.actor_is_admin !== false);
      case 'create_server_settings_from_example':
        return this.files.createServerSettingsFromExample();
      case 'write_server_settings':
        return this.files.writeServerSettings(
          kwargs.data,
          kwargs.actor_is_admin !== false,
        );
      case 'read_mod_list':
        return this.files.readModList();
      case 'write_mod_list':
        return this.files.writeModList(kwargs.data);
      case 'read_admin_list':
        return this.files.readAdminList();
      case 'write_admin_list':
        return this.files.writeAdminList(
          kwargs.data,
          Boolean(kwargs.clear),
          s(kwargs.actor, 'Web'),
          kwargs.actor_is_admin !== false,
        );
      case 'read_ban_list':
        return this.files.readBanList();
      case 'read_commands_catalog':
        return this.commands.read(s(kwargs.ui_lang ?? kwargs.lang));
      case 'write_commands_catalog': {
        const lang = s(kwargs.ui_lang ?? kwargs.lang);
        const before = this.commands.read(lang);
        const result = this.commands.write(kwargs.data, lang);
        if (result.ok !== false && before.ok !== false && before.data) {
          const catalogChanges = diffCommandsCatalog(before.data, kwargs.data);
          if (catalogChanges.length) {
            return { ...result, catalog_changes: catalogChanges };
          }
        }
        return result;
      }
      case 'mod_settings_read_json':
        return this.files.modSettingsReadJson();
      case 'mod_settings_write_json':
        return this.files.modSettingsWriteJson(kwargs.data);
      case 'mod_settings_schema':
        return this.modSettingsSchema.get(
          s(kwargs.ui_lang, ''),
          !!kwargs.refresh,
        );
      case 'mod_settings_schema_status':
        return this.modSettingsSchema.status();
      case 'mod_settings_icon':
        return {
          ok: true,
          buffer: this.modSettingsSchema.getPrototypeIcon(s(kwargs.id, '')),
        };
      case 'players_summary':
        return this.players.summary();
      case 'sync_bans':
        return this.players.syncBans();
      case 'ban_player':
        return this.players.ban(
          s(kwargs.player ?? kwargs.name, ''),
          s(kwargs.reason, ''),
          s(kwargs.actor, 'Web'),
        );
      case 'unban_player':
        return this.players.unban(
          s(kwargs.player ?? kwargs.name, ''),
          s(kwargs.actor, 'Web'),
        );
      case 'bans_clear':
        return this.players.bansClear(s(kwargs.actor, 'Web'));
      case 'mute_player':
        return this.players.mute(
          s(kwargs.player ?? kwargs.name, ''),
          s(kwargs.actor, 'Web'),
        );
      case 'unmute_player':
        return this.players.unmute(
          s(kwargs.player ?? kwargs.name, ''),
          s(kwargs.actor, 'Web'),
        );
      case 'kick_player':
        return this.players.kick(
          s(kwargs.player ?? kwargs.name, ''),
          s(kwargs.reason, ''),
          s(kwargs.actor, 'Web'),
        );
      case 'purge_player':
        return this.players.purge(
          s(kwargs.player ?? kwargs.name, ''),
          s(kwargs.actor, 'Web'),
        );
      case 'whitelist_add':
        return this.players.whitelistAdd(
          s(kwargs.player ?? kwargs.name, ''),
          s(kwargs.actor, 'Web'),
        );
      case 'whitelist_remove':
        return this.players.whitelistRemove(
          s(kwargs.player ?? kwargs.name, ''),
          s(kwargs.actor, 'Web'),
        );
      case 'whitelist_clear':
        return this.players.whitelistClear(s(kwargs.actor, 'Web'));
      case 'mods_list':
        return this.mods.list(s(kwargs.ui_lang, ''));
      case 'mods_set_prefs':
        return this.mods.setPrefs(kwargs.remove_old_zips);
      case 'mods_check_updates_start':
        return this.mods.checkUpdatesStart(kwargs);
      case 'mods_check_updates_status':
        return this.mods.checkUpdatesStatus();
      case 'mods_set_enabled':
        return this.mods.setEnabled(
          s(kwargs.name, ''),
          parseModEnabledFlag(kwargs.enabled),
        );
      case 'mods_set_all_enabled':
        return this.mods.setAllNonBuiltinEnabled(
          parseModEnabledFlag(kwargs.enabled),
        );
      case 'mods_disable_conflicts':
        return this.mods.disableConflicts(kwargs.names);
      case 'mods_get_changelog':
        return this.mods.getChangelog(s(kwargs.name, ''));
      case 'mods_set_version':
        return this.mods.setVersion(s(kwargs.name, ''), s(kwargs.version, ''));
      case 'mods_remove':
        return this.mods.remove(
          s(kwargs.name, ''),
          s(kwargs.scope, 'all'),
          s(kwargs.version, ''),
        );
      case 'upload_mod_archive':
        return this.mods.uploadArchive(
          s(kwargs.tmp_path, ''),
          s(kwargs.name, ''),
          s(kwargs.actor, 'Web'),
        );
      case 'upload_mod_settings_dat':
        return this.files.uploadModSettingsDat(
          s(kwargs.tmp_path, ''),
          !!kwargs.confirm_replace,
        );
      case 'get_mod_download_path':
        return this.mods.downloadPath(s(kwargs.name, ''));
      case 'build_mods_archive':
        return this.mods.buildArchive({
          includeDisabled: kwargs.include_disabled !== false,
          includeSettings: kwargs.include_settings === true,
        });
      case 'mods_install_plan':
        return this.mods.installPlan(
          s(kwargs.mod, ''),
          kwargs.version ? s(kwargs.version) : undefined,
          kwargs.ui_lang ? s(kwargs.ui_lang) : undefined,
        );
      case 'get_mod_portal_releases':
        return this.mods.portalReleases(s(kwargs.name, ''));
      case 'mods_portal_search':
        return this.mods.searchPortal(
          s(kwargs.q, ''),
          Number(kwargs.limit) || 40,
          kwargs.only_compatible !== false,
          kwargs,
        );
      case 'mods_portal_thumbnails':
        return this.mods.portalThumbnails(kwargs.names);
      case 'mods_portal_details':
        return this.mods.portalDetails(s(kwargs.name, ''));
      case 'mods_portal_bookmark':
        return this.mods.togglePortalBookmark(
          s(kwargs.mod, ''),
          Boolean(kwargs.bookmarked),
        );
      case 'mods_install_plan_batch':
        return this.mods.installPlanBatch(
          kwargs.mods,
          kwargs.ui_lang ? s(kwargs.ui_lang) : undefined,
        );
      case 'mods_update_all_plan':
        return this.mods.updateAllPlan(
          kwargs.ui_lang ? s(kwargs.ui_lang) : undefined,
        );
      case 'mods_job_start':
        return this.mods.jobStart(s(kwargs.mode, ''), kwargs);
      case 'mods_job_status':
        return this.mods.jobStatus();
      case 'mods_job_stop':
        return this.mods.jobStop();
      case 'mods_rollbacks_list':
        return this.mods.rollbacksList();
      case 'mods_rollback_restore':
        return this.mods.rollbackRestore(
          s(kwargs.id, ''),
          s(kwargs.actor ?? kwargs.web_actor, 'Web'),
        );
      case 'mods_rollbacks_clear':
        return this.mods.rollbacksClear();
      case 'factorio_update_check':
        return this.factorioUpdate.check({
          notify: kwargs.notify !== false,
        });
      case 'factorio_update_check_all':
        return this.factorioUpdate.checkAll(kwargs);
      case 'factorio_releases':
        return this.factorioUpdate.releases();
      case 'factorio_update':
        return this.factorioUpdate.start(kwargs.target_version, kwargs);
      case 'factorio_update_status':
        return this.factorioUpdate.status();
      case 'factorio_update_stop':
        return this.factorioUpdate.stop();
      case 'modpack_list':
        return this.modpacks.list();
      case 'modpack_get':
        return this.modpacks.get(s(kwargs.name, ''), s(kwargs.ui_lang, ''));
      case 'modpack_save_current':
        return this.modpacks.saveCurrent(
          s(kwargs.name, ''),
          s(kwargs.description, ''),
          !!kwargs.include_settings,
          !!kwargs.include_disabled,
        );
      case 'modpack_activate':
        return this.modpacks.activate(
          s(kwargs.name, ''),
          !!kwargs.create_backup,
          s(kwargs.actor, 'Web'),
        );
      case 'modpack_rename':
        return this.modpacks.rename(
          s(kwargs.old ?? kwargs.name, ''),
          s(kwargs.new ?? kwargs.new_name, ''),
        );
      case 'modpack_delete':
        return this.modpacks.delete(s(kwargs.name, ''));
      case 'modpack_reset':
        return this.modpacks.reset();
      case 'modpack_export_prepare':
        return this.modpacks.exportPrepare(
          s(kwargs.name, ''),
          !!kwargs.include_settings,
          s(kwargs.description, ''),
          s(kwargs.format, 'zip'),
        );
      case 'modpack_import_preview':
        return this.modpacks.importPreviewZip(s(kwargs.tmp_path, ''));
      case 'modpack_import_upload':
        return this.modpacks.importUpload(
          s(kwargs.tmp_path, ''),
          s(kwargs.name, ''),
          !!kwargs.apply_settings,
        );
      case 'modpack_import_start_download':
        return this.modpacks.importStartDownload(s(kwargs.name, ''), kwargs);
      case 'modpack_import_download_plan':
        return this.modpacks.importDownloadPlan(
          s(kwargs.name, ''),
          s(kwargs.version_mode, ''),
          s(kwargs.target_game_version, ''),
        );
      case 'modpack_import_append_dependencies':
        return this.modpacks.importAppendDependencies(s(kwargs.name, ''));
      case 'map_preset_list':
        return this.mapPresets.list();
      case 'map_preset_save':
        return this.mapPresets.save(s(kwargs.name, ''), kwargs.state);
      case 'map_preset_delete':
        return this.mapPresets.delete(s(kwargs.id, ''));
      case 'map_preset_export_prepare':
        return this.mapPresets.exportPrepare(s(kwargs.id, ''));
      case 'map_preset_import_upload':
        return this.mapPresets.importUpload(
          s(kwargs.tmp_path, ''),
          s(kwargs.name, ''),
        );
      case 'map_preset_import_batch':
        return this.mapPresets.importBatch(
          Array.isArray(kwargs.presets)
            ? (kwargs.presets as { name?: string; state?: unknown }[])
            : [],
        );
      case 'get_program_settings':
        return this.program.get();
      case 'verify_factorio_credentials':
        return this.program.verifyGlobalFactorioCredentials();
      case 'set_program_settings':
        return this.program.set(kwargs);
      case 'restart_web_panel':
        return this.program.restartWebPanel();
      case 'upload_web_tls_file':
        return this.program.uploadWebTlsFile(
          s(kwargs.tmp_path, ''),
          s(kwargs.kind, ''),
        );
      case 'get_server_ini':
        return this.program.getServerIni();
      case 'set_server_ini':
        return this.program.setServerIni(kwargs);
      case 'maintenance_get':
        return this.maintenance.get(kwargs);
      case 'maintenance_set':
        return this.maintenance.set(kwargs);
      case 'maintenance_reports':
        return this.maintenance.reports(kwargs);
      case 'maintenance_run_now':
        return this.maintenance.runNow(kwargs);
      case 'maintenance_clear_manual':
        return this.maintenance.clearManual(kwargs);
      case 'get_locale':
        return this.locale.getLocale(s(kwargs.lang ?? kwargs.language));
      default:
        return { ok: false, error: `unknown web op: ${op}` };
    }
  }

  dispatchWithInstance(
    instanceId: string | undefined,
    op: string,
    kwargs: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const iid = safeTrim(instanceId);
    if (!iid) return this.dispatch(op, kwargs);
    return this.instances.withInstance(iid, () => this.dispatch(op, kwargs));
  }

  private auditAfterOp(
    op: string,
    kwargs: Record<string, unknown>,
    result: Record<string, unknown>,
  ): void {
    const eventKind = AUDIT_OP_KIND[op];
    if (!eventKind) return;
    const inst = this.instances.getSelected();
    const actor = safeTrim(kwargs.actor) || undefined;
    const triggerRaw = safeTrim(kwargs._audit_trigger);
    const trigger =
      triggerRaw === 'scheduled'
        ? 'scheduled'
        : actor
          ? 'manual'
          : ('system' as const);
    const detail = this.auditDetail(op, kwargs, result);
    if (
      (eventKind === 'server_settings' || eventKind === 'server_config') &&
      Array.isArray(detail.changes) &&
      !(detail.changes as unknown[]).length
    ) {
      return;
    }
    this.auditLog.record({
      event_kind: eventKind,
      instance_id: inst?.id,
      instance_name: inst?.name,
      actor,
      trigger,
      success: result.ok !== false,
      error: result.ok === false ? safeStr(result.error) : undefined,
      message_key: `audit_event_${eventKind}`,
      detail,
    });
  }

  private auditDetail(
    op: string,
    kwargs: Record<string, unknown>,
    result: Record<string, unknown>,
  ): Record<string, unknown> {
    switch (op) {
      case 'mods_remove':
        return {
          name: s(kwargs.name, ''),
          scope: s(kwargs.scope, 'all'),
          version: s(kwargs.version, ''),
        };
      case 'upload_mod_archive':
        return { name: s(kwargs.name ?? result.name) };
      case 'mods_set_enabled':
        return {
          name: s(kwargs.name, ''),
          enabled: parseModEnabledFlag(kwargs.enabled),
        };
      case 'mods_set_all_enabled':
        return {
          enabled: parseModEnabledFlag(kwargs.enabled),
          changed: Number(result.changed || 0),
        };
      case 'mods_rollback_restore':
        return {
          id: s(kwargs.id, ''),
          changes: Number(result.changes_count || 0),
        };
      case 'mods_rollbacks_clear':
        return {
          deleted: Number(result.deleted_count || 0),
        };
      case 'modpack_activate':
      case 'modpack_save_current':
        return { name: s(kwargs.name ?? result.name) };
      case 'modpack_import_preview':
        return {
          count: Array.isArray(result.mods) ? result.mods.length : 0,
        };
      case 'modpack_import_upload':
        return {
          name: s(kwargs.name ?? result.name),
          create_backup: kwargs.create_backup,
          include_settings: kwargs.include_settings,
          include_disabled: kwargs.include_disabled,
          apply_settings: kwargs.apply_settings,
        };
      case 'rename_save':
        return {
          name: s(kwargs.name, ''),
          new_name: s(kwargs.new_name ?? result.new_name),
        };
      case 'delete_save':
      case 'duplicate_save':
      case 'set_launch_save':
      case 'create_save':
        return { name: s(kwargs.name ?? result.name) };
      case 'upload_save_archive':
        return { name: s(kwargs.name ?? result.name) };
      case 'write_server_settings':
      case 'set_server_ini':
      case 'mod_settings_write_json':
        return {
          changes: Array.isArray(result.settings_changes)
            ? result.settings_changes
            : [],
        };
      default:
        return {};
    }
  }

  private async instanceMaintenanceLock(
    kwargs: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!kwargs._maintenance_internal) return { ok: false, error: 'forbidden' };
    const id = safeTrim(
      kwargs.instance_id ?? kwargs.id ?? this.instances.getSelectedId(),
    );
    const item = id ? this.instances.getById(id) : undefined;
    if (!item) return { ok: false, error: 'instance_not_found' };
    const locked = !!kwargs.locked;
    const patch = { ...item, maintenanceLock: locked };
    if (locked) patch.autoEnterPanel = false;
    else delete (patch as { maintenanceLock?: boolean }).maintenanceLock;
    await this.instances.update(id, patch);
    return { ok: true };
  }
}
