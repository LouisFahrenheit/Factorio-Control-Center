import type { InstanceItem } from '../types/instance';
import type {
  MaintenanceModsGameVersionPolicy,
  MaintenancePlayersOnlinePolicy,
  MaintenanceScheduleMode,
  MaintenanceTask,
} from '../types/maintenance';
import { INSTANCE_ALL } from '@fcc/shared/maintenance-time';
import { formatNextFireAbsolute, relativeToNextFire } from './maintenanceUtils';
import {
  getBrowserTimezone,
  hhmmForBrowserInput,
  nextFireUtcMsFromForm,
  taskTimezone,
} from './maintenanceSchedule';

export interface InstancePickState {
  all: boolean;
  ids: string[];
}

export interface MaintenanceEditorForm {
  taskId: string;
  taskName: string;
  manualOnly: boolean;
  scheduleMode: MaintenanceScheduleMode;
  intervalValue: number;
  intervalUnit: 'minutes' | 'hours';
  timeHhmm: string;
  weekdays: number[];
  repeatWeekly: boolean;
  optRcon: boolean;
  optRestart: boolean;
  optMods: boolean;
  optFactorio: boolean;
  optMaintenance: boolean;
  rconCommand: string;
  skipIfPlayersOnline: boolean;
  playersOnlinePolicy: MaintenancePlayersOnlinePolicy;
  deferIntervalMinutes: number;
  deferMaxAttempts: number;
  restartOnlyIfUpdates: boolean;
  optModsGameVersionPolicy: MaintenanceModsGameVersionPolicy;
  instancePick: InstancePickState;
}

export function resolveTaskActionFlags(opts: Record<string, unknown>): {
  runRcon: boolean;
  updateFactorio: boolean;
  updateMods: boolean;
  restartServer: boolean;
  maintenance: boolean;
} {
  const hasExplicit = 'run_rcon' in opts || 'restart_server' in opts;
  if (hasExplicit) {
    const maintenance = !!opts.maintenance;
    return {
      runRcon: !!opts.run_rcon,
      updateFactorio: !!opts.update_factorio,
      updateMods: !!opts.update_mods,
      restartServer: !maintenance && !!opts.restart_server,
      maintenance,
    };
  }
  const raw = String(opts.action_type || '').trim();
  if (raw === 'rcon_command') {
    return {
      runRcon: true,
      updateFactorio: false,
      updateMods: false,
      restartServer: false,
      maintenance: false,
    };
  }
  if (raw === 'maintenance') {
    return {
      runRcon: false,
      updateFactorio: false,
      updateMods: false,
      restartServer: false,
      maintenance: true,
    };
  }
  if (raw === 'restart') {
    return {
      runRcon: false,
      updateFactorio: false,
      updateMods: false,
      restartServer: true,
      maintenance: false,
    };
  }
  if (raw === 'update') {
    const updateFactorio = !!opts.update_factorio;
    const updateMods = !!opts.update_mods;
    return {
      runRcon: false,
      updateFactorio,
      updateMods,
      restartServer: !updateFactorio && !updateMods,
      maintenance: false,
    };
  }
  const maintenance = !!opts.maintenance;
  const updateFactorio = !maintenance && !!opts.update_factorio;
  const updateMods = !maintenance && !!opts.update_mods;
  return {
    runRcon: false,
    updateFactorio,
    updateMods,
    restartServer: !maintenance && !updateFactorio && !updateMods,
    maintenance,
  };
}

function readModsGameVersionPolicy(
  opts: Record<string, unknown>,
): MaintenanceModsGameVersionPolicy {
  const raw = String(opts.mods_game_version_policy || '').trim();
  if (raw === 'cancel' || raw === 'skip' || raw === 'force') return raw;
  return opts.update_factorio ? 'force' : 'skip';
}

function toTimeInputValue(hhmm: string): string {
  const parts = String(hhmm || '04:00')
    .trim()
    .split(':');
  if (parts.length !== 2) return '04:00';
  const h = Math.min(23, Math.max(0, parseInt(parts[0], 10) || 0));
  const m = Math.min(59, Math.max(0, parseInt(parts[1], 10) || 0));
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

export function emptyEditorForm(defaultInstanceId = ''): MaintenanceEditorForm {
  const ids = defaultInstanceId.trim() ? [defaultInstanceId.trim()] : [];
  return {
    taskId: '',
    taskName: '',
    manualOnly: false,
    scheduleMode: 'clock',
    intervalValue: 2,
    intervalUnit: 'hours',
    timeHhmm: '04:00',
    weekdays: [],
    repeatWeekly: false,
    optRcon: false,
    optRestart: true,
    optMods: false,
    optFactorio: false,
    optMaintenance: false,
    rconCommand: '',
    skipIfPlayersOnline: false,
    playersOnlinePolicy: 'skip',
    deferIntervalMinutes: 5,
    deferMaxAttempts: 24,
    restartOnlyIfUpdates: false,
    optModsGameVersionPolicy: 'skip',
    instancePick: { all: false, ids },
  };
}

export function editorFormFromTask(
  task: MaintenanceTask,
): MaintenanceEditorForm {
  const opts =
    task.options && typeof task.options === 'object' ? task.options : {};
  const rawOpts = opts as Record<string, unknown>;
  const flags = resolveTaskActionFlags(rawOpts);
  const scheduleMode: MaintenanceScheduleMode =
    opts.schedule_mode === 'interval' ? 'interval' : 'clock';
  const rawIntervalMin = Number(opts.interval_minutes || 60);
  const clampedMin = Number.isFinite(rawIntervalMin)
    ? Math.max(5, Math.min(10080, Math.round(rawIntervalMin)))
    : 60;
  const useHours = clampedMin >= 60 && clampedMin % 60 === 0;
  const intervalUnit: 'minutes' | 'hours' = useHours ? 'hours' : 'minutes';
  const intervalValue = useHours ? clampedMin / 60 : clampedMin;
  const ids = Array.isArray(task.instance_ids)
    ? task.instance_ids.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  let instancePick: InstancePickState = { all: false, ids: [] };
  if (ids.length === 1 && ids[0] === INSTANCE_ALL)
    instancePick = { all: true, ids: [] };
  else if (ids.length) instancePick = { all: false, ids };
  const timeHhmm = toTimeInputValue(
    hhmmForBrowserInput(
      String(task.time_hhmm || '04:00'),
      taskTimezone(task),
      getBrowserTimezone(),
    ),
  );
  return {
    taskId: String(task.id || ''),
    taskName: String(task.name || opts.task_name || '').trim(),
    manualOnly: !!task.manual_only,
    scheduleMode,
    intervalValue,
    intervalUnit,
    timeHhmm,
    weekdays: Array.isArray(task.weekdays)
      ? task.weekdays.slice().sort((a, b) => a - b)
      : [],
    repeatWeekly: task.repeat_weekly !== false,
    optRcon: flags.runRcon,
    optRestart: flags.restartServer,
    optMods: flags.updateMods,
    optFactorio: flags.updateFactorio,
    optMaintenance: flags.maintenance,
    rconCommand: String(opts.rcon_command || ''),
    skipIfPlayersOnline: !!opts.skip_if_players_online,
    playersOnlinePolicy:
      opts.players_online_policy === 'defer' ? 'defer' : 'skip',
    deferIntervalMinutes: Number.isFinite(Number(opts.defer_interval_minutes))
      ? Math.max(
          1,
          Math.min(60, Math.round(Number(opts.defer_interval_minutes))),
        )
      : 5,
    deferMaxAttempts: Number.isFinite(Number(opts.defer_max_attempts))
      ? Math.max(1, Math.min(144, Math.round(Number(opts.defer_max_attempts))))
      : 24,
    restartOnlyIfUpdates:
      (flags.updateMods || flags.updateFactorio) &&
      !!opts.restart_only_if_updates,
    optModsGameVersionPolicy: readModsGameVersionPolicy(rawOpts),
    instancePick,
  };
}

export function resolvedInstanceIds(pick: InstancePickState): string[] {
  if (pick.all) return [INSTANCE_ALL];
  const seen = new Set<string>();
  const out: string[] = [];
  (pick.ids || []).forEach((id) => {
    const sx = String(id || '').trim();
    if (!sx || seen.has(sx)) return;
    seen.add(sx);
    out.push(sx);
  });
  return out;
}

export function instancePickSummary(
  pick: InstancePickState,
  instances: InstanceItem[],
  t: (key: string, ...args: (string | number)[]) => string,
): string {
  const ids = resolvedInstanceIds(pick);
  if (pick.all || (ids.length === 1 && ids[0] === INSTANCE_ALL))
    return t('maintenance_instance_all');
  if (!ids.length) return t('maintenance_editor_instance_none');
  if (ids.length === 1) {
    const row = instances.find((x) => String(x.id || '') === ids[0]);
    return row ? String(row.name || ids[0]).trim() || ids[0] : ids[0];
  }
  const names = ids.map((iid) => {
    const row = instances.find((x) => String(x.id || '') === iid);
    return row ? String(row.name || iid).trim() || iid : iid;
  });
  let joined = names.join(', ');
  if (joined.length > 120) joined = joined.slice(0, 117) + '...';
  return t('maintenance_editor_instance_multi')
    .replace(/\{n\}/g, String(ids.length))
    .replace(/\{names\}/g, joined);
}

export function nextFireFromForm(form: MaintenanceEditorForm): Date | null {
  const ms = nextFireUtcMsFromForm(form, getBrowserTimezone());
  return ms != null ? new Date(ms) : null;
}

export function nextFirePreviewLabel(
  form: MaintenanceEditorForm,
  t: (key: string, ...args: (string | number)[]) => string,
): string {
  if (form.manualOnly) return t('maintenance_editor_next_manual');
  if (form.scheduleMode === 'interval') {
    const rawVal = Math.max(1, Math.round(Number(form.intervalValue) || 1));
    const mins =
      form.intervalUnit === 'hours' ? rawVal * 60 : Math.max(5, rawVal);
    return mins >= 60 && mins % 60 === 0
      ? t('maintenance_interval_every_hours', mins / 60)
      : t('maintenance_interval_every_minutes', mins);
  }
  const next = nextFireFromForm(form);
  if (!next) return '—';
  const iso = next.toISOString();
  const rel = relativeToNextFire(iso);
  const abs = formatNextFireAbsolute(iso);
  if (rel) return rel + ' · ' + abs;
  return abs;
}

export function syncScheduleDerived(
  form: MaintenanceEditorForm,
  patch: Partial<MaintenanceEditorForm>,
): MaintenanceEditorForm {
  const next = { ...form, ...patch };
  if (next.manualOnly) {
    next.weekdays = [];
    next.repeatWeekly = false;
  } else if (!next.weekdays.length) {
    next.repeatWeekly = false;
  } else if (!next.repeatWeekly && next.weekdays.length > 1) {
    next.weekdays = [next.weekdays[0]];
  }
  if (patch.optMaintenance) {
    next.optRestart = false;
  } else if (patch.optRestart) {
    next.optMaintenance = false;
  }
  if (!next.optMods && !next.optFactorio) {
    next.restartOnlyIfUpdates = false;
  }
  return next;
}

export function collectTaskFromForm(
  form: MaintenanceEditorForm,
  existingTasks: MaintenanceTask[],
): MaintenanceTask {
  const id = String(form.taskId || '').trim();
  const runRcon = !!form.optRcon;
  const updateFactorio = !!form.optFactorio;
  const updateMods = !!form.optMods;
  const maintenance = !!form.optMaintenance;
  const restartServer = !maintenance && !!form.optRestart;
  const hasUpdates = updateFactorio || updateMods;
  if (
    !runRcon &&
    !updateFactorio &&
    !updateMods &&
    !restartServer &&
    !maintenance
  ) {
    const err = new Error('maintenance_editor_action_required');
    (
      err as Error & { fccMaintenanceInstanceToast?: boolean }
    ).fccMaintenanceInstanceToast = true;
    throw err;
  }
  const rconCommand = String(form.rconCommand || '').trim();
  if (runRcon && !rconCommand) {
    const err = new Error('maintenance_rcon_command_required');
    (
      err as Error & { fccMaintenanceInstanceToast?: boolean }
    ).fccMaintenanceInstanceToast = true;
    throw err;
  }
  let weekdays = form.weekdays.slice().sort((a, b) => a - b);
  let repeatWeekly = !!form.repeatWeekly;
  if (form.manualOnly) {
    weekdays = [];
    repeatWeekly = false;
  } else if (!weekdays.length) {
    repeatWeekly = false;
  }
  const ids = resolvedInstanceIds(form.instancePick);
  if (!ids.length) {
    const err = new Error('maintenance_editor_instance_required');
    (
      err as Error & { fccMaintenanceInstanceToast?: boolean }
    ).fccMaintenanceInstanceToast = true;
    throw err;
  }
  const existing = existingTasks.find((x) => String(x.id) === id);
  const active = existing ? !!existing.active : true;
  const taskName = String(form.taskName || '')
    .trim()
    .slice(0, 80);
  const isInterval = !form.manualOnly && form.scheduleMode === 'interval';
  const rawVal = Math.max(1, Math.round(Number(form.intervalValue) || 1));
  const intervalMinutes = Math.max(
    5,
    Math.min(10080, form.intervalUnit === 'hours' ? rawVal * 60 : rawVal),
  );
  const task: MaintenanceTask = {
    id:
      id ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : String(Date.now())),
    ...(taskName ? { name: taskName } : {}),
    active,
    manual_only: form.manualOnly,
    time_hhmm: String(form.timeHhmm || '04:00').trim() || '04:00',
    timezone: getBrowserTimezone(),
    weekdays: isInterval ? [] : weekdays,
    repeat_weekly: isInterval ? true : repeatWeekly,
    options: {
      ...(taskName ? { task_name: taskName } : {}),
      ...(isInterval
        ? { schedule_mode: 'interval', interval_minutes: intervalMinutes }
        : {}),
      run_rcon: runRcon,
      update_factorio: updateFactorio,
      update_mods: updateMods,
      restart_server: restartServer,
      maintenance,
      ...(runRcon ? { rcon_command: rconCommand } : {}),
      ...(updateMods && !updateFactorio
        ? { mods_game_version_policy: form.optModsGameVersionPolicy }
        : {}),
      ...(hasUpdates && form.restartOnlyIfUpdates
        ? { restart_only_if_updates: true }
        : {}),
      ...(form.skipIfPlayersOnline
        ? {
            skip_if_players_online: true,
            players_online_policy: form.playersOnlinePolicy,
            ...(form.playersOnlinePolicy === 'defer'
              ? {
                  defer_interval_minutes: Math.max(
                    1,
                    Math.min(
                      60,
                      Math.round(Number(form.deferIntervalMinutes) || 5),
                    ),
                  ),
                  defer_max_attempts: Math.max(
                    1,
                    Math.min(
                      144,
                      Math.round(Number(form.deferMaxAttempts) || 24),
                    ),
                  ),
                }
              : {}),
          }
        : {}),
    },
    instance_ids: ids.slice(),
  };
  return task;
}

export function filterPickerIdsForUpdates(
  ids: string[],
  instances: InstanceItem[],
  wantUpdates: boolean,
  wantFactorio = false,
): string[] {
  if (!wantUpdates && !wantFactorio) return ids;
  return ids.filter((xid) => {
    const row = instances.find((r) => String(r.id || '') === String(xid));
    if (!row) return false;
    if (wantUpdates && row.blockUpdates) return false;
    if (wantFactorio && row.isHybridHeadless) return false;
    return true;
  });
}
