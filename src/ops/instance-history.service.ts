import { Injectable } from '@nestjs/common';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { panelTimestamp } from '../common/datetime.util';
import { writeJsonFile } from '../common/json-store';
import { InstancesService } from '../instances/instances.service';
import type { CommandsCatalogHistoryChange } from './commands-catalog-history.util';
import { safeStr, safeTrim } from '../common/trim.util';

export interface HistoryChange {
  key: string;
  from: string;
  to: string;
}

export interface InstanceHistoryEvent {
  action: string;
  date: string;
  actor?: string;
  success?: boolean;
  error?: string;
  target?: string;
  changes?: HistoryChange[];
  detail?: Record<string, unknown>;
}

export interface BackupRestoreHistoryDetail {
  backup_id: string;
  backup_name: string;
  source_instance_id: string;
  source_server_name: string;
  cross_server: boolean;
  restored_sections: string[];
  restored_save_name?: string | null;
  save_overwritten?: boolean;
  preserve_identity?: boolean;
  pre_restore_status?: 'created' | 'skipped_unchanged' | 'disabled' | 'failed';
  pre_restore_backup_name?: string | null;
  downloaded_mods?: string[];
  extracted_mods_files_count?: number;
  mods_folder_cleared?: boolean;
  restored_files?: string[];
  post_action: string;
  restarted: boolean;
}

const HISTORY_TAIL = 2000;
const HISTORY_READ = 200;

const SERVER_OPS = new Set([
  'start_server',
  'stop_server',
  'kill_server',
  'restart_server',
  'save_game',
  'backup',
  'set_server_ini',
  'set_launch_save',
  'create_save',
  'delete_save',
  'duplicate_save',
  'rename_save',
  'upload_save_archive',
  'write_server_settings',
  'create_server_settings_from_example',
]);

const MODS_OPS = new Set([
  'upload_mod_archive',
  'mods_remove',
  'mods_set_enabled',
  'mods_set_all_enabled',
  'mods_set_version',
  'mods_rollback_restore',
  'mods_rollbacks_clear',
  'modpack_activate',
  'modpack_save_current',
  'modpack_delete',
  'modpack_reset',
  'modpack_import_upload',
  'modpack_rename',
  'mods_set_prefs',
  'set_program_settings',
  'mod_settings_write_json',
  'upload_mod_settings_dat',
]);

const COMMANDS_OPS = new Set(['rcon_exec', 'write_commands_catalog']);

function historyActor(kwargs: Record<string, unknown>): string {
  return safeTrim(kwargs.actor || kwargs.web_actor) || 'system';
}

const RAW_HISTORY_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/;

function extractHistoryModName(raw: string): string {
  const s = safeTrim(raw);
  if (!s) return '';
  const parenIdx = s.indexOf(' (');
  const colonIdx = s.indexOf(':');
  let cut = s.length;
  if (parenIdx > 0 && parenIdx < cut) cut = parenIdx;
  if (colonIdx > 0 && colonIdx < cut) cut = colonIdx;
  return s.slice(0, cut).trim();
}

function summarizeHistoryTargets(names: string[]): string | undefined {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const clean = safeTrim(raw);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(clean);
  }
  if (unique.length === 0) return undefined;
  if (unique.length <= 2) return unique.join(', ');
  return `${unique[0]}, ${unique[1]} (+${unique.length - 2})`;
}

@Injectable()
export class InstanceHistoryService {
  constructor(private readonly instances: InstancesService) {}

  tailServer(serverPath: string): InstanceHistoryEvent[] {
    return this.readTail(serverPath, 'server_history');
  }

  tailMods(serverPath: string): InstanceHistoryEvent[] {
    return this.readTail(serverPath, 'mods_history');
  }

  tailCommands(serverPath: string): InstanceHistoryEvent[] {
    return this.readTail(serverPath, 'commands_history');
  }

  recordInGameCommand(
    serverPath: string,
    actor: string,
    command: string,
    success = true,
    error?: string,
  ): void {
    this.append(serverPath, 'commands_history', {
      action: 'execute',
      date: panelTimestamp(),
      actor,
      success,
      error,
      target: command,
      detail: { source: 'in_game' },
    });
  }

  recordStartupError(
    serverPath: string,
    detail: { exit_code?: number; missing_deps?: string[] },
  ): void {
    this.append(serverPath, 'server_history', {
      action: 'startup_error',
      date: panelTimestamp(),
      actor: 'system',
      success: false,
      detail,
    });
  }

  recordFromDispatch(
    op: string,
    kwargs: Record<string, unknown>,
    result: Record<string, unknown>,
  ): void {
    const inst = this.instances.getSelected();
    if (!inst?.serverPath) return;
    const actor = historyActor(kwargs);
    const success = result.ok !== false;
    const error = success ? undefined : safeStr(result.error);
    const base = {
      date: panelTimestamp(),
      actor,
      success,
      error: error || undefined,
    };

    if (SERVER_OPS.has(op)) {
      const event = this.buildServerEvent(op, kwargs, result, base);
      if (event) this.append(inst.serverPath, 'server_history', event);
      return;
    }

    if (MODS_OPS.has(op)) {
      const event = this.buildModsEvent(op, kwargs, result, base);
      if (event) this.append(inst.serverPath, 'mods_history', event);
      return;
    }

    if (COMMANDS_OPS.has(op)) {
      if (op === 'write_commands_catalog') {
        this.recordCommandsCatalogChanges(inst.serverPath, result, base);
        return;
      }
      const event = this.buildCommandsEvent(op, kwargs, result, base);
      if (event) this.append(inst.serverPath, 'commands_history', event);
    }
  }

  recordModsJob(
    mode: string,
    params: Record<string, unknown>,
    summary: {
      installed: string[];
      updated: string[];
      failed: string[];
      phase: string;
      error?: string;
    },
  ): void {
    const inst = this.instances.getSelected();
    if (!inst?.serverPath) return;
    const phase = String(summary.phase || '');
    if (phase === 'preparing' || phase === 'idle') return;

    const actor = historyActor(params);
    const success = phase === 'done' && !summary.error;
    const isUpdate =
      mode === 'update_one' ||
      mode === 'update_all' ||
      (mode !== 'import_modpack' &&
        summary.updated.length > 0 &&
        summary.installed.length === 0);
    let action = 'install';
    if (mode === 'import_modpack') action = 'modpack_import';
    else if (isUpdate) action = 'update';

    const modpackTarget = safeTrim(params.modpack_name);
    const saveTarget = safeTrim(params.save_name);
    const summaryTargets = [
      ...summary.updated,
      ...summary.installed,
      ...summary.failed,
    ]
      .map(extractHistoryModName)
      .filter(Boolean);
    const fallbackParamMod = safeTrim(params.name || params.mod).split('@')[0];
    const resolvedTarget =
      modpackTarget ||
      saveTarget ||
      summarizeHistoryTargets(
        summaryTargets.length > 0
          ? summaryTargets
          : fallbackParamMod
            ? [fallbackParamMod]
            : [],
      );

    this.append(inst.serverPath, 'mods_history', {
      action,
      date: panelTimestamp(),
      actor,
      success,
      error: success ? undefined : String(summary.error || phase),
      target: resolvedTarget || undefined,
      detail: {
        mode,
        installed: summary.installed,
        updated: summary.updated,
        failed: summary.failed,
      },
    });
  }

  recordFactorioUpdate(
    serverPath: string,
    actor: string | undefined,
    success: boolean,
    detail: { from?: string; to?: string; partial?: boolean; error?: string },
  ): void {
    const path = String(serverPath || '').trim();
    if (!path) return;
    this.append(path, 'server_history', {
      action: 'update',
      date: panelTimestamp(),
      actor: actor || 'system',
      success,
      error: success ? undefined : detail.error,
      changes:
        detail.from || detail.to
          ? [
              {
                key: 'version',
                from: String(detail.from || '—'),
                to: String(detail.to || '—'),
              },
            ]
          : undefined,
      detail: detail.partial ? { partial: true } : undefined,
    });
  }

  recordBackupRestore(
    serverPath: string,
    actor: string | undefined,
    success: boolean,
    targetBackupName: string,
    detail: BackupRestoreHistoryDetail,
    error?: string,
  ): void {
    const path = safeTrim(serverPath);
    if (!path) return;
    this.append(path, 'server_history', {
      action: 'backup_restore',
      date: panelTimestamp(),
      actor: safeTrim(actor) || 'system',
      success,
      error: success ? undefined : error,
      target: safeTrim(targetBackupName) || undefined,
      detail: detail as unknown as Record<string, unknown>,
    });
  }

  private buildServerEvent(
    op: string,
    kwargs: Record<string, unknown>,
    result: Record<string, unknown>,
    base: Omit<InstanceHistoryEvent, 'action'>,
  ): InstanceHistoryEvent | null {
    switch (op) {
      case 'start_server':
        return { ...base, action: 'start' };
      case 'stop_server':
        return { ...base, action: 'stop' };
      case 'restart_server':
        return { ...base, action: 'restart' };
      case 'kill_server':
        return { ...base, action: 'kill' };
      case 'save_game':
        return { ...base, action: 'save' };
      case 'backup':
        return { ...base, action: 'backup' };
      case 'set_server_ini':
        return this.settingsChangeEvent(base, 'config_change', result);
      case 'set_launch_save':
        return this.settingsChangeEvent(base, 'save_launch', result);
      case 'create_save':
        return this.saveFileEvent(
          base,
          'save_create',
          kwargs,
          result,
          'create',
        );
      case 'delete_save':
        return this.saveFileEvent(
          base,
          'save_delete',
          kwargs,
          result,
          'delete',
        );
      case 'duplicate_save':
        return this.saveFileEvent(
          base,
          'save_duplicate',
          kwargs,
          result,
          'duplicate',
        );
      case 'rename_save':
        return this.saveFileEvent(
          base,
          'save_rename',
          kwargs,
          result,
          'rename',
        );
      case 'upload_save_archive':
        return this.saveFileEvent(
          base,
          'save_upload',
          kwargs,
          result,
          'upload',
        );
      case 'write_server_settings':
        return this.settingsChangeEvent(base, 'settings_write', result);
      case 'create_server_settings_from_example':
        return { ...base, action: 'settings_reset' };
      default:
        return null;
    }
  }

  private recordCommandsCatalogChanges(
    serverPath: string,
    result: Record<string, unknown>,
    base: Omit<InstanceHistoryEvent, 'action'>,
  ): void {
    if (base.success === false) return;
    const raw = result.catalog_changes;
    if (!Array.isArray(raw) || !raw.length) return;
    for (const row of raw as CommandsCatalogHistoryChange[]) {
      const action = String(row?.action || '').trim();
      if (!action) continue;
      this.append(serverPath, 'commands_history', {
        ...base,
        action,
        target: String(row.target || '').trim() || undefined,
        detail:
          row.detail && typeof row.detail === 'object' ? row.detail : undefined,
      });
    }
  }

  private buildCommandsEvent(
    op: string,
    kwargs: Record<string, unknown>,
    result: Record<string, unknown>,
    base: Omit<InstanceHistoryEvent, 'action'>,
  ): InstanceHistoryEvent | null {
    if (op === 'rcon_exec') {
      const command = safeTrim(kwargs.command);
      if (!command) return null;
      const source = safeTrim(kwargs.source) || 'console';
      const response = safeTrim(result.output || result.response);
      const commandName = safeTrim(kwargs.command_name);
      const commandId = safeTrim(kwargs.command_id);
      const detail: Record<string, unknown> = { source };
      if (commandId) detail.command_id = commandId;
      if (commandName) detail.command_name = commandName;
      if (response) detail.response = response;
      return { ...base, action: 'execute', target: command, detail };
    }
    return null;
  }

  private buildModsEvent(
    op: string,
    kwargs: Record<string, unknown>,
    result: Record<string, unknown>,
    base: Omit<InstanceHistoryEvent, 'action'>,
  ): InstanceHistoryEvent | null {
    switch (op) {
      case 'upload_mod_archive':
        return {
          ...base,
          action: 'install',
          target: safeStr(kwargs.name || result.name),
        };
      case 'mods_remove':
        return {
          ...base,
          action: 'remove',
          target: safeStr(kwargs.name),
          detail: {
            scope: safeStr(kwargs.scope, 'all'),
            version: safeStr(kwargs.version),
          },
        };
      case 'mods_set_enabled': {
        const enabled =
          kwargs.enabled !== false &&
          kwargs.enabled !== 'false' &&
          kwargs.enabled !== 0;
        return {
          ...base,
          action: enabled ? 'enable' : 'disable',
          target: safeStr(kwargs.name),
        };
      }
      case 'mods_set_all_enabled': {
        const enabled =
          kwargs.enabled !== false &&
          kwargs.enabled !== 'false' &&
          kwargs.enabled !== 0;
        const changed = Number(result.changed || 0);
        if (base.success !== false && changed <= 0) return null;
        return {
          ...base,
          action: enabled ? 'enable_all' : 'disable_all',
          detail: { changed },
        };
      }
      case 'mods_set_version':
        return {
          ...base,
          action: 'update',
          target: safeStr(kwargs.name),
          changes: [{ key: 'version', from: '—', to: safeStr(kwargs.version) }],
        };
      case 'mods_rollback_restore': {
        const applied = Array.isArray(result.applied_changes)
          ? (result.applied_changes as Record<string, unknown>[])
          : [];
        const changedNames = applied
          .map((c) => safeTrim(c?.name))
          .filter(Boolean);
        const rawTriggerDetail = safeTrim(result.restored_trigger_detail);
        const cleanTriggerDetail =
          rawTriggerDetail && !RAW_HISTORY_TIMESTAMP_RE.test(rawTriggerDetail)
            ? rawTriggerDetail
            : '';
        const target =
          summarizeHistoryTargets(changedNames) ||
          cleanTriggerDetail ||
          safeTrim(result.restored_modpack) ||
          undefined;
        return {
          ...base,
          action: 'mod_rollback',
          target,
          detail: {
            trigger: safeTrim(result.restored_trigger) || undefined,
            trigger_detail: cleanTriggerDetail || undefined,
            snapshot_date: safeTrim(result.restored_label) || undefined,
            active_modpack: safeTrim(result.restored_modpack) || undefined,
            changes: applied,
          },
        };
      }
      case 'mods_rollbacks_clear': {
        const deleted = Number(result.deleted_count || 0);
        if (base.success !== false && deleted <= 0) return null;
        return {
          ...base,
          action: 'mod_rollback_clear',
          detail: { deleted },
        };
      }
      case 'modpack_activate':
        return {
          ...base,
          action: 'modpack_activate',
          target: safeStr(kwargs.name || result.name),
        };
      case 'modpack_save_current':
        return {
          ...base,
          action: 'modpack_create',
          target: safeStr(kwargs.name || result.name),
        };
      case 'modpack_delete':
        return {
          ...base,
          action: 'modpack_delete',
          target: safeStr(kwargs.name),
        };
      case 'modpack_reset':
        return { ...base, action: 'modpack_reset' };
      case 'modpack_import_upload':
        return {
          ...base,
          action: 'modpack_add',
          target: safeStr(kwargs.name || result.name),
        };
      case 'modpack_rename':
        return {
          ...base,
          action: 'modpack_rename',
          target: safeStr(kwargs.new),
          changes: [
            {
              key: 'name',
              from: safeStr(kwargs.old),
              to: safeStr(kwargs.new),
            },
          ],
        };
      case 'mods_set_prefs':
        if (!('remove_old_zips' in kwargs)) return null;
        return this.settingsChangeEvent(base, 'remove_old_zips_pref', result);
      case 'set_program_settings':
        if (
          'modpack_activate_use_symlinks' in kwargs ||
          Array.isArray(result.settings_changes)
        ) {
          const fromResult = this.settingsChangeEvent(
            base,
            'symlink_pref',
            result,
          );
          if (fromResult) return fromResult;
          if (!('modpack_activate_use_symlinks' in kwargs)) return null;
          return {
            ...base,
            action: 'symlink_pref',
            changes: [
              {
                key: 'modpack_activate_use_symlinks',
                from: '—',
                to: kwargs.modpack_activate_use_symlinks ? 'true' : 'false',
              },
            ],
          };
        }
        return null;
      case 'mod_settings_write_json':
        return this.settingsChangeEvent(base, 'mod_settings_change', result);
      case 'upload_mod_settings_dat':
        return {
          ...base,
          action: 'mod_settings_upload',
        };
      default:
        return null;
    }
  }

  private saveFileEvent(
    base: Omit<InstanceHistoryEvent, 'action'>,
    action: string,
    kwargs: Record<string, unknown>,
    result: Record<string, unknown>,
    mode: 'create' | 'delete' | 'duplicate' | 'rename' | 'upload',
  ): InstanceHistoryEvent {
    const name = safeTrim(kwargs.name);
    const resultName = safeTrim(result.name);
    let changes: HistoryChange[] | undefined;
    switch (mode) {
      case 'create':
      case 'upload': {
        const to = resultName || name;
        if (to) changes = [{ key: 'save', from: '—', to }];
        break;
      }
      case 'delete':
        if (name) changes = [{ key: 'save', from: name, to: '—' }];
        break;
      case 'duplicate':
        if (name && resultName)
          changes = [{ key: 'save', from: name, to: resultName }];
        break;
      case 'rename': {
        const newName = safeTrim(kwargs.new_name || resultName);
        if (name && newName)
          changes = [{ key: 'name', from: name, to: newName }];
        break;
      }
    }
    return changes?.length ? { ...base, action, changes } : { ...base, action };
  }

  private settingsChangeEvent(
    base: Omit<InstanceHistoryEvent, 'action'>,
    action: string,
    result: Record<string, unknown>,
  ): InstanceHistoryEvent | null {
    const raw = Array.isArray(result.settings_changes)
      ? result.settings_changes
      : [];
    const changes = raw
      .map((c) => {
        if (!c || typeof c !== 'object') return null;
        const row = c as Record<string, unknown>;
        return {
          key: safeStr(row.key),
          from: safeStr(row.from, '—'),
          to: safeStr(row.to, '—'),
        };
      })
      .filter((c): c is HistoryChange => !!c && !!c.key);
    if (!changes.length) return null;
    return { ...base, action, changes };
  }

  private readTail(serverPath: string, key: string): InstanceHistoryEvent[] {
    const path = join(serverPath, 'server-history.json');
    if (!existsSync(path)) return [];
    try {
      const doc = JSON.parse(readFileSync(path, 'utf-8')) as Record<
        string,
        unknown
      >;
      const arr = Array.isArray(doc[key])
        ? (doc[key] as InstanceHistoryEvent[])
        : [];
      return arr.slice(-HISTORY_READ).reverse();
    } catch {
      return [];
    }
  }

  private append(
    serverPath: string,
    key: string,
    event: InstanceHistoryEvent,
  ): void {
    const path = join(serverPath, 'server-history.json');
    let doc: Record<string, unknown> = {};
    if (existsSync(path)) {
      try {
        doc = JSON.parse(readFileSync(path, 'utf-8')) as Record<
          string,
          unknown
        >;
      } catch {
        doc = {};
      }
    }
    const arr = Array.isArray(doc[key])
      ? (doc[key] as InstanceHistoryEvent[])
      : [];
    arr.push(event);
    doc[key] = arr.slice(-HISTORY_TAIL);
    writeJsonFile(path, doc);
  }
}
