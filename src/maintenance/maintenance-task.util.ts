import { randomUUID } from 'crypto';
import { safeTrim } from '../common/trim.util';
import type { MaintenanceSchedule } from './maintenance-schedule.entity';
import {
  INSTANCE_ALL,
  normalizeTaskInstanceIds,
  taskTargetInstanceIds,
  validateIanaZone,
} from './maintenance-time.util';

export const MAINTENANCE_PANEL_ACTOR = 'System: Panel';
export const DEFAULT_DEFER_INTERVAL_MIN = 5;
export const DEFAULT_DEFER_MAX_ATTEMPTS = 24;

export const WARN_DELTAS_SEC = [3600, 1800, 300, 60] as const;
export const WARN_KEYS = [
  'maintenance_chat_60m',
  'maintenance_chat_30m',
  'maintenance_chat_5m',
  'maintenance_chat_1m',
] as const;

export const WARN_FALLBACKS: Record<string, string> = {
  maintenance_chat_60m: 'Maintenance will start in 1 hour.',
  maintenance_chat_30m: 'Maintenance will start in 30 minutes.',
  maintenance_chat_5m: 'Maintenance will start in 5 minutes.',
  maintenance_chat_1m:
    'Maintenance started. Server will be stopped in 1 minute.',
};

export type MaintenanceActionType =
  | 'update'
  | 'restart'
  | 'rcon_command'
  | 'maintenance';

export type MaintenancePlayersOnlinePolicy = 'skip' | 'defer';

export type MaintenanceScheduleMode = 'clock' | 'interval';

export interface MaintenanceTask {
  id: string;
  name?: string;
  active: boolean;
  time_hhmm: string;
  weekdays: number[];
  repeat_weekly: boolean;
  manual_only: boolean;
  timezone?: string;
  instance_ids: string[];
  options: {
    task_name?: string;
    schedule_mode?: MaintenanceScheduleMode;
    interval_minutes?: number;
    action_type?: MaintenanceActionType;
    run_rcon?: boolean;
    restart_server?: boolean;
    update_mods?: boolean;
    update_factorio?: boolean;
    maintenance?: boolean;
    rcon_command?: string;
    skip_if_players_online?: boolean;
    players_online_policy?: MaintenancePlayersOnlinePolicy;
    defer_interval_minutes?: number;
    defer_max_attempts?: number;
    restart_only_if_updates?: boolean;
    mods_game_version_policy?: 'cancel' | 'skip' | 'force';
  };
  last_run_key?: string;
  next_fire_iso?: string | null;
}

export interface MaintenanceScope {
  all: boolean;
  ids: Set<string>;
}

export interface WarnState {
  fire_iso: string;
  sent: Set<number>;
}

export interface QueuedInstanceJob {
  task: MaintenanceTask;
  fireIso: string;
  taskId: string;
  applyOneshot: boolean;
  webActor: string;
  attempt: number;
  resolve?: (ok: boolean) => void;
}

export interface DeferredRun {
  key: string;
  instanceId: string;
  task: MaintenanceTask;
  fireIso: string;
  taskId: string;
  applyOneshot: boolean;
  webActor: string;
  attempt: number;
  nextAttemptMs: number;
}

export function normalizeMaintenanceOptions(
  raw: unknown,
): MaintenanceTask['options'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      run_rcon: false,
      restart_server: true,
      update_mods: false,
      update_factorio: false,
      maintenance: false,
      skip_if_players_online: false,
      restart_only_if_updates: false,
    };
  }
  const r = raw as Record<string, unknown>;
  const taskName = safeTrim(r.task_name).slice(0, 80);
  const schedMode: MaintenanceScheduleMode =
    safeTrim(r.schedule_mode) === 'interval' ? 'interval' : 'clock';
  const rawInterval = Number(r.interval_minutes);
  const intervalMinutes = Number.isFinite(rawInterval)
    ? Math.max(5, Math.min(10080, Math.round(rawInterval)))
    : 60;
  const skipIfPlayers = !!r.skip_if_players_online;
  const playersPol: MaintenancePlayersOnlinePolicy =
    safeTrim(r.players_online_policy) === 'defer' ? 'defer' : 'skip';
  const rawDeferInterval = Number(r.defer_interval_minutes);
  const deferIntervalMinutes = Number.isFinite(rawDeferInterval)
    ? Math.max(1, Math.min(60, Math.round(rawDeferInterval)))
    : DEFAULT_DEFER_INTERVAL_MIN;
  const rawDeferAttempts = Number(r.defer_max_attempts);
  const deferMaxAttempts = Number.isFinite(rawDeferAttempts)
    ? Math.max(1, Math.min(144, Math.round(rawDeferAttempts)))
    : DEFAULT_DEFER_MAX_ATTEMPTS;
  const rconCommand = safeTrim(r.rcon_command);

  const hasExplicitChecklist = 'run_rcon' in r || 'restart_server' in r;
  let runRcon = false;
  let updateFactorio = false;
  let updateMods = false;
  let maintenance = false;
  let restartServer = false;

  if (hasExplicitChecklist) {
    runRcon = !!r.run_rcon;
    updateFactorio = !!r.update_factorio;
    updateMods = !!r.update_mods;
    maintenance = !!r.maintenance;
    restartServer = !maintenance && !!r.restart_server;
  } else {
    const actionRaw = safeTrim(r.action_type);
    if (actionRaw === 'rcon_command') {
      runRcon = true;
    } else if (actionRaw === 'maintenance') {
      maintenance = true;
    } else if (actionRaw === 'restart') {
      restartServer = true;
    } else if (actionRaw === 'update') {
      updateFactorio = !!r.update_factorio;
      updateMods = !!r.update_mods;
      if (!updateFactorio && !updateMods) restartServer = true;
    } else {
      maintenance = !!r.maintenance;
      updateFactorio = !maintenance && !!r.update_factorio;
      updateMods = !maintenance && !!r.update_mods;
      if (!maintenance && !updateFactorio && !updateMods) {
        restartServer = true;
      }
    }
  }

  const hasUpdates = updateFactorio || updateMods;
  const policyRaw = safeTrim(r.mods_game_version_policy);
  const modsPolicy: 'cancel' | 'skip' | 'force' =
    policyRaw === 'cancel' || policyRaw === 'skip' || policyRaw === 'force'
      ? policyRaw
      : updateFactorio
        ? 'force'
        : 'skip';

  return {
    ...(taskName ? { task_name: taskName } : {}),
    ...(schedMode === 'interval'
      ? { schedule_mode: 'interval', interval_minutes: intervalMinutes }
      : {}),
    run_rcon: runRcon,
    update_factorio: updateFactorio,
    update_mods: updateMods,
    restart_server: restartServer,
    maintenance,
    ...(runRcon ? { rcon_command: rconCommand } : {}),
    ...(updateMods ? { mods_game_version_policy: modsPolicy } : {}),
    ...(hasUpdates && r.restart_only_if_updates
      ? { restart_only_if_updates: true }
      : {}),
    skip_if_players_online: skipIfPlayers,
    ...(skipIfPlayers
      ? {
          players_online_policy: playersPol,
          ...(playersPol === 'defer'
            ? {
                defer_interval_minutes: deferIntervalMinutes,
                defer_max_attempts: deferMaxAttempts,
              }
            : {}),
        }
      : {}),
  };
}

export function normalizeMaintenanceTask(raw: unknown): MaintenanceTask {
  const base: MaintenanceTask = {
    id: randomUUID(),
    active: true,
    time_hhmm: '04:00',
    weekdays: [],
    repeat_weekly: true,
    manual_only: false,
    instance_ids: [],
    options: {
      update_mods: false,
      update_factorio: false,
      maintenance: false,
    },
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const r = raw as Record<string, unknown>;
  const tid = safeTrim(r.id);
  base.id = tid || randomUUID();
  base.active = r.active !== false;
  base.time_hhmm = safeTrim(r.time_hhmm) || '04:00';
  base.manual_only = !!r.manual_only;
  const days: number[] = [];
  if (Array.isArray(r.weekdays)) {
    for (const x of r.weekdays) {
      const d = parseInt(String(x), 10);
      if (Number.isFinite(d) && d >= 0 && d <= 6) days.push(d);
    }
  }
  base.weekdays = [...new Set(days)].sort((a, b) => a - b);
  base.repeat_weekly = r.repeat_weekly !== false;
  if (base.manual_only) {
    base.weekdays = [];
    base.repeat_weekly = false;
  } else if (!base.weekdays.length) {
    base.repeat_weekly = false;
  } else if (!base.repeat_weekly && base.weekdays.length > 1) {
    base.weekdays = [base.weekdays[0]];
  }
  base.instance_ids = normalizeTaskInstanceIds(r.instance_ids, r.instance_id);
  delete (base as { instance_id?: string }).instance_id;
  const rawOpts =
    r.options && typeof r.options === 'object' && !Array.isArray(r.options)
      ? { ...(r.options as Record<string, unknown>) }
      : {};
  if (typeof r.name === 'string' && !('task_name' in rawOpts)) {
    rawOpts.task_name = r.name;
  }
  base.options = normalizeMaintenanceOptions(rawOpts);
  if (base.options.task_name) {
    base.name = base.options.task_name;
  }
  const tzRaw = safeTrim(r.timezone);
  if (tzRaw) {
    if (!validateIanaZone(tzRaw)) {
      base.timezone = '';
    } else {
      base.timezone = tzRaw;
    }
  }
  return base;
}

export function mapScheduleToTask(s: MaintenanceSchedule): MaintenanceTask {
  const opts = normalizeMaintenanceOptions(s.options);
  return {
    id: s.id,
    ...(opts.task_name ? { name: opts.task_name } : {}),
    active: s.active,
    time_hhmm: s.timeHhmm,
    weekdays: Array.isArray(s.weekdays) ? s.weekdays : [],
    repeat_weekly: s.repeatWeekly,
    manual_only: s.manualOnly,
    timezone: s.timezone || undefined,
    instance_ids: Array.isArray(s.instanceIds) ? s.instanceIds : [],
    options: opts,
    last_run_key: s.lastRunKey || undefined,
  };
}

export function computeIntervalNextFireMs(
  task: MaintenanceTask,
  nowMs: number,
  intervalAnchorByTask: Map<string, number>,
): number | null {
  if (!task.active || task.manual_only) return null;
  const opts = normalizeMaintenanceOptions(task.options);
  if (opts.schedule_mode !== 'interval') return null;
  const mins = Number(opts.interval_minutes || 0);
  if (!Number.isFinite(mins) || mins < 5) return null;
  const rawKey = safeTrim(task.last_run_key);
  let anchorMs = intervalAnchorByTask.get(task.id);
  if (anchorMs == null && rawKey.startsWith('interval:')) {
    const parsed = Number.parseInt(rawKey.slice('interval:'.length), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      anchorMs = parsed;
      intervalAnchorByTask.set(task.id, anchorMs);
    }
  }
  if (anchorMs == null) {
    anchorMs = nowMs;
    intervalAnchorByTask.set(task.id, anchorMs);
  }
  return anchorMs + mins * 60_000;
}

/**
 * Per-user visibility set by the controller for non-administrators. Absent for
 * administrators and internal callers (unrestricted).
 */
export function parseMaintenanceScope(
  kwargs: Record<string, unknown>,
): MaintenanceScope | null {
  const raw = kwargs._scope;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as { all?: unknown; ids?: unknown };
  const ids = Array.isArray(r.ids)
    ? r.ids.map((x) => safeTrim(x)).filter(Boolean)
    : [];
  return { all: r.all === true, ids: new Set(ids) };
}

/** Scoped users only see/manage tasks that target concrete instances they can access. */
export function isTaskInScope(
  task: MaintenanceTask,
  scope: MaintenanceScope | null,
): boolean {
  if (!scope) return true;
  const targets = taskTargetInstanceIds(task);
  if (!targets.length || targets[0] === INSTANCE_ALL) return false;
  return scope.all || targets.every((id) => scope.ids.has(id));
}

export function reconcileTasksWithInstanceIds(
  tasks: MaintenanceTask[],
  validIds: Iterable<string>,
): { tasks: MaintenanceTask[]; changed: boolean } {
  const valid = new Set(validIds);
  let changed = false;
  const out: MaintenanceTask[] = [];
  for (const raw of tasks) {
    if (!raw || typeof raw !== 'object') continue;
    const td = { ...raw };
    const targets = taskTargetInstanceIds(td);
    if (!targets.length || targets[0] === INSTANCE_ALL) {
      out.push(td);
      continue;
    }
    const stale = targets.filter((x) => !valid.has(x));
    if (!stale.length) {
      out.push(td);
      continue;
    }
    const filtered = targets.filter((x) => valid.has(x));
    td.active = false;
    td.instance_ids = filtered;
    delete (td as { instance_id?: string }).instance_id;
    changed = true;
    out.push(td);
  }
  return { tasks: out, changed };
}

export function resolveReportWebActor(
  fireIso: string,
  initiatedBy?: string,
): string {
  if (fireIso.endsWith('-manual')) {
    return String(initiatedBy || '').trim() || MAINTENANCE_PANEL_ACTOR;
  }
  return MAINTENANCE_PANEL_ACTOR;
}

export function buildEmptyTargetReport(
  taskId: string,
  runId: string,
  task: MaintenanceTask,
  webActor: string,
): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    task_id: taskId,
    run_id: runId,
    started_at: now,
    finished_at: now,
    instance_id: '',
    instance_name: '',
    steps: [
      {
        t: now,
        kind: 'run_initiated',
        detail: {
          message_key: runId.endsWith('-manual')
            ? 'maintenance_report_run_initiated_manual'
            : 'maintenance_report_run_initiated_scheduled',
          actor: webActor,
        },
      },
    ],
    success: false,
    error: 'no_targets',
    task_options: task.options,
    run_trigger: runId.endsWith('-manual') ? 'manual' : 'scheduled',
    web_actor: webActor,
  };
}
