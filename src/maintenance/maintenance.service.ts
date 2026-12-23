import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import { readJsonFile, writeJsonFile } from '../common/json-store';
import { PathsService } from '../config/paths.service';
import { FccConfigService } from '../config/fcc-config.service';
import { LogRotationService } from '../logging/log-rotation.service';
import { InstancesService } from '../instances/instances.service';
import { isWindowsHybridHeadlessInstall } from '../instances/windows-hybrid-headless.util';
import { LocaleService } from '../locale/locale.service';
import { DispatchService } from '../ops/dispatch.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditLogService } from './audit-log.service';
import {
  INSTANCE_ALL,
  effectiveSchedulerTz,
  effectiveTaskTz,
  fireIsoFromMs,
  normalizeTaskInstanceIds,
  nextFireUtcMs,
  parseHhmm,
  taskTargetInstanceIds,
  validateIanaZone,
} from './maintenance-time.util';
import { MaintenanceSchedule } from './maintenance-schedule.entity';
import { SystemPreference } from '../config/system-preference.entity';
import { safeStr, safeTrim } from '../common/trim.util';

export const MAINTENANCE_PANEL_ACTOR = 'System: Panel';

const WARN_DELTAS_SEC = [3600, 1800, 300, 60] as const;
const WARN_KEYS = [
  'maintenance_chat_60m',
  'maintenance_chat_30m',
  'maintenance_chat_5m',
  'maintenance_chat_1m',
] as const;

const WARN_FALLBACKS: Record<string, string> = {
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

interface WarnState {
  fire_iso: string;
  sent: Set<number>;
}

interface QueuedInstanceJob {
  task: MaintenanceTask;
  fireIso: string;
  taskId: string;
  applyOneshot: boolean;
  webActor: string;
  attempt: number;
  resolve?: (ok: boolean) => void;
}

interface DeferredRun {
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

const DEFAULT_DEFER_INTERVAL_MIN = 5;
const DEFAULT_DEFER_MAX_ATTEMPTS = 24;

@Injectable()
export class MaintenanceService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(MaintenanceService.name);
  private timer?: NodeJS.Timeout;
  private readonly runningInstances = new Set<string>();
  private readonly instanceQueues = new Map<string, QueuedInstanceJob[]>();
  private readonly deferredRuns = new Map<string, DeferredRun>();
  private readonly intervalAnchorByTask = new Map<string, number>();
  private lastFireByTask = new Map<string, string>();
  private warnByTask = new Map<string, WarnState>();
  private readonly beforeUpdateHooks: ((
    instanceId: string,
    actor: string,
  ) => Promise<void>)[] = [];

  registerBeforeUpdateHook(
    fn: (instanceId: string, actor: string) => Promise<void>,
  ): void {
    this.beforeUpdateHooks.push(fn);
  }

  constructor(
    @InjectRepository(MaintenanceSchedule)
    private readonly repo: Repository<MaintenanceSchedule>,
    @InjectRepository(SystemPreference)
    private readonly prefs: Repository<SystemPreference>,
    private readonly paths: PathsService,
    private readonly instances: InstancesService,
    private readonly config: FccConfigService,
    private readonly locale: LocaleService,
    private readonly logRotation: LogRotationService,
    @Inject(forwardRef(() => DispatchService))
    private readonly dispatch: DispatchService,
    private readonly auditLog: AuditLogService,
    @Optional()
    @Inject(forwardRef(() => NotificationsService))
    private readonly notifications?: NotificationsService,
  ) {}

  async onModuleInit(): Promise<void> {
    const tz = await this.getSchedulerTz();
    this.maintLog(
      `scheduler_started tz=${effectiveSchedulerTz(tz) || 'local'}`,
    );
    this.timer = setInterval(() => void this.schedulerTick(), 10_000);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async getSchedulerTz(): Promise<string> {
    const pref = await this.prefs.findOneBy({
      key: 'maintenance.scheduler_tz',
    });
    return pref?.value || '';
  }

  private async setSchedulerTz(tz: string): Promise<void> {
    let pref = await this.prefs.findOneBy({ key: 'maintenance.scheduler_tz' });
    if (!pref) {
      pref = this.prefs.create({ key: 'maintenance.scheduler_tz', value: tz });
    } else {
      pref.value = tz;
    }
    await this.prefs.save(pref);
  }

  private mapToTask(s: MaintenanceSchedule): MaintenanceTask {
    const opts = this.normalizedOptions(s.options);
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

  private intervalNextFireMs(
    task: MaintenanceTask,
    nowMs: number,
  ): number | null {
    if (!task.active || task.manual_only) return null;
    const opts = this.normalizedOptions(task.options);
    if (opts.schedule_mode !== 'interval') return null;
    const mins = Number(opts.interval_minutes || 0);
    if (!Number.isFinite(mins) || mins < 5) return null;
    const rawKey = safeTrim(task.last_run_key);
    let anchorMs = this.intervalAnchorByTask.get(task.id);
    if (anchorMs == null && rawKey.startsWith('interval:')) {
      const parsed = Number.parseInt(rawKey.slice('interval:'.length), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        anchorMs = parsed;
        this.intervalAnchorByTask.set(task.id, anchorMs);
      }
    }
    if (anchorMs == null) {
      anchorMs = nowMs;
      this.intervalAnchorByTask.set(task.id, anchorMs);
    }
    return anchorMs + mins * 60_000;
  }

  private mapFromTask(t: MaintenanceTask): MaintenanceSchedule {
    const s = this.repo.create({
      id: t.id,
      active: t.active,
      timeHhmm: t.time_hhmm,
      weekdays: t.weekdays,
      repeatWeekly: t.repeat_weekly,
      manualOnly: t.manual_only,
      timezone: t.timezone || '',
      instanceIds: t.instance_ids,
      options: t.options,
      lastRunKey: t.last_run_key || '',
    });
    return s;
  }

  /**
   * Per-user visibility set by the controller for non-administrators. Absent for
   * administrators and internal callers (unrestricted).
   */
  private scopeOf(
    kwargs: Record<string, unknown>,
  ): { all: boolean; ids: Set<string> } | null {
    const raw = kwargs._scope;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as { all?: unknown; ids?: unknown };
    const ids = Array.isArray(r.ids)
      ? r.ids.map((x) => safeTrim(x)).filter(Boolean)
      : [];
    return { all: r.all === true, ids: new Set(ids) };
  }

  /** Scoped users only see/manage tasks that target concrete instances they can access. */
  private taskInScope(
    task: MaintenanceTask,
    scope: { all: boolean; ids: Set<string> } | null,
  ): boolean {
    if (!scope) return true;
    const targets = taskTargetInstanceIds(task);
    if (!targets.length || targets[0] === INSTANCE_ALL) return false;
    return scope.all || targets.every((id) => scope.ids.has(id));
  }

  async get(
    kwargs: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const scope = this.scopeOf(kwargs);
    const entities = await this.repo.find();
    let tasks = entities.map((s) => this.mapToTask(s));

    const rec = this.reconcileTasksWithInstances(tasks);
    if (rec.changed) {
      await this.saveTasks(rec.tasks);
      tasks = rec.tasks;
    }
    const schedulerTz = await this.getSchedulerTz();
    const nowMs = Date.now();
    const outTasks = tasks
      .filter((t) => this.taskInScope(t, scope))
      .map((t) => {
        const isInterval = t.options?.schedule_mode === 'interval';
        const nfMs = isInterval
          ? this.intervalNextFireMs(t, nowMs)
          : nextFireUtcMs(t, effectiveTaskTz(t, schedulerTz), new Date(nowMs));
        return {
          ...t,
          next_fire_iso: nfMs != null ? fireIsoFromMs(nfMs) : null,
        };
      });
    let queuedCount = 0;
    for (const q of this.instanceQueues.values()) queuedCount += q.length;
    return {
      ok: true,
      tasks: outTasks,
      job_running: this.runningInstances.size > 0,
      running_instance_ids: [...this.runningInstances],
      queued_count: queuedCount,
      deferred_count: this.deferredRuns.size,
      scheduler_tz: schedulerTz,
    };
  }

  private async saveTasks(tasks: MaintenanceTask[]): Promise<void> {
    const entities = tasks.map((t) => this.mapFromTask(t));
    await this.repo.save(entities);
  }

  async set(kwargs: Record<string, unknown>): Promise<Record<string, unknown>> {
    const raw = kwargs.tasks;
    if (!Array.isArray(raw)) return { ok: false, error: 'tasks_required' };
    const scope = this.scopeOf(kwargs);

    const current = await this.repo.find();
    const outOfScopeIds = new Set(
      current
        .filter((c) => !this.taskInScope(this.mapToTask(c), scope))
        .map((c) => c.id),
    );

    const tasks: MaintenanceTask[] = [];
    const seen = new Set<string>();
    for (const x of raw) {
      const nt = this.normalizeTask(x);
      if (scope && (outOfScopeIds.has(nt.id) || !this.taskInScope(nt, scope)))
        return { ok: false, error: 'forbidden_instance', task_id: nt.id };
      const bad = this.taskBlockedUpdateTargetId(nt);
      if (bad)
        return {
          ok: false,
          error: 'maintenance_instance_updates_forbidden',
          instance_id: bad,
        };
      if (nt.options.schedule_mode !== 'interval' && !parseHhmm(nt.time_hhmm)) {
        return { ok: false, error: 'invalid_time', task_id: nt.id };
      }
      if (
        !nt.options.run_rcon &&
        !nt.options.update_factorio &&
        !nt.options.update_mods &&
        !nt.options.restart_server &&
        !nt.options.maintenance
      ) {
        return {
          ok: false,
          error: 'maintenance_editor_action_required',
          task_id: nt.id,
        };
      }
      if (nt.options.run_rcon && !safeTrim(nt.options.rcon_command)) {
        return {
          ok: false,
          error: 'maintenance_rcon_command_required',
          task_id: nt.id,
        };
      }
      if (seen.has(nt.id)) return { ok: false, error: 'duplicate_task_id' };
      seen.add(nt.id);
      tasks.push(nt);
    }

    const rec = this.reconcileTasksWithInstances(tasks);

    // Clear old tasks not in the new list (scoped users only touch their own)
    const newIds = new Set(rec.tasks.map((t) => t.id));
    const toDelete = current
      .filter((c) => !newIds.has(c.id) && !outOfScopeIds.has(c.id))
      .map((c) => c.id);
    if (toDelete.length > 0) {
      await this.repo.delete(toDelete);
    }
    await this.saveTasks(rec.tasks);
    const activeIds = new Set([
      ...rec.tasks.filter((t) => t.active).map((t) => t.id),
      ...outOfScopeIds,
    ]);
    for (const [key, def] of this.deferredRuns.entries()) {
      if (!activeIds.has(def.taskId)) {
        this.deferredRuns.delete(key);
      }
    }

    if ('scheduler_tz' in kwargs && !scope) {
      const s =
        kwargs.scheduler_tz == null ? '' : safeTrim(kwargs.scheduler_tz);
      if (s && !validateIanaZone(s))
        return { ok: false, error: 'invalid_scheduler_tz' };
      await this.setSchedulerTz(s);
    }
    return this.get(kwargs);
  }

  reports(kwargs: Record<string, unknown> = {}): Record<string, unknown> {
    const scope = this.scopeOf(kwargs);
    let reports = this.auditLog.listReports();
    if (scope && !scope.all) {
      reports = reports.filter((r) => {
        const iid = safeTrim(r.instance_id);
        return Boolean(iid && scope.ids.has(iid));
      });
    }
    return { ok: true, reports, items: reports };
  }

  async runNow(
    kwargs: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const taskId = safeTrim(kwargs.task_id || kwargs.id);
    const current = await this.repo.findOneBy({ id: taskId });
    if (!current) return { ok: false, error: 'task_not_found' };
    const task = this.mapToTask(current);
    if (!this.taskInScope(task, this.scopeOf(kwargs)))
      return { ok: false, error: 'forbidden_instance' };

    const runId = `${new Date().toISOString()}-manual`;
    const initiatedBy = safeTrim(kwargs.actor || kwargs.web_actor) || undefined;
    const targets = taskTargetInstanceIds(task);
    const anyQueued = targets.some((id) => this.runningInstances.has(id));
    void this.runJob(task, runId, task.id, initiatedBy);
    return {
      ok: true,
      started: true,
      ...(anyQueued ? { queued: true } : {}),
      run_id: runId,
    };
  }

  hasPendingManual(instanceId: string): boolean {
    const iid = String(instanceId || '').trim();
    if (!iid) return false;
    const data = readJsonFile<Record<string, unknown>>(
      this.paths.maintenancePendingPath,
      {},
    );
    const ent = data[iid];
    if (typeof ent === 'string') return !!ent.trim();
    if (ent && typeof ent === 'object' && !Array.isArray(ent)) {
      return !!String((ent as { run_id?: string }).run_id || '').trim();
    }
    return false;
  }

  clearManual(kwargs: Record<string, unknown>): Record<string, unknown> {
    const iid = safeTrim(kwargs.instance_id);
    const actor = safeTrim(kwargs.actor) || undefined;
    const scope = this.scopeOf(kwargs);
    if (scope && !scope.all) {
      if (iid && !scope.ids.has(iid))
        return { ok: false, error: 'forbidden_instance' };
    }
    const data = readJsonFile<Record<string, unknown>>(
      this.paths.maintenancePendingPath,
      {},
    );
    if (iid) {
      this.auditLog.endManualSession(iid, actor);
      delete data[iid];
    } else {
      for (const key of Object.keys(data)) {
        if (scope && !scope.all && !scope.ids.has(key)) continue;
        this.auditLog.endManualSession(key, actor);
        delete data[key];
      }
    }
    writeJsonFile(this.paths.maintenancePendingPath, data);
    return { ok: true };
  }

  resumeManualOnStart(
    kwargs: Record<string, unknown>,
  ): Record<string, unknown> {
    const iid = safeTrim(kwargs.instance_id);
    if (!iid || !this.hasPendingManual(iid))
      return { ok: true, cleared: false };
    const actor = safeTrim(kwargs.actor || kwargs.web_actor) || undefined;
    this.auditLog.appendManualResumeStep(iid, actor);
    this.auditLog.endManualSession(iid, actor);
    const data = readJsonFile<Record<string, unknown>>(
      this.paths.maintenancePendingPath,
      {},
    );
    delete data[iid];
    writeJsonFile(this.paths.maintenancePendingPath, data);
    return { ok: true, cleared: true };
  }

  resumeManualWhenRunning(instanceId: string, actor?: string): void {
    const iid = String(instanceId || '').trim();
    if (!iid || !this.hasPendingManual(iid)) return;
    void this.waitAndResumeManual(iid, actor);
  }

  private async waitAndResumeManual(
    iid: string,
    actor?: string,
  ): Promise<void> {
    try {
      const ok = await this.waitStatus(iid, ['running'], 200);
      if (ok && this.hasPendingManual(iid)) {
        this.resumeManualOnStart({ instance_id: iid, actor });
      }
    } catch {
      /* ignore */
    }
  }

  private async schedulerTick(): Promise<void> {
    const entities = await this.repo.find();
    let tasks = entities.map((e) => this.mapToTask(e));

    const rec = this.reconcileTasksWithInstances(tasks);
    if (rec.changed) {
      await this.saveTasks(rec.tasks);
      tasks = rec.tasks;
    }

    const schedulerTz = await this.getSchedulerTz();
    const nowMs = Date.now();
    const activeTaskIds = new Set(
      tasks.filter((t) => t.active && !t.manual_only).map((t) => t.id),
    );
    this.tickDeferredRuns(nowMs, activeTaskIds);
    for (const task of tasks) {
      if (!task.active || task.manual_only) continue;
      if (task.options?.schedule_mode === 'interval') {
        const nfMs = this.intervalNextFireMs(task, nowMs);
        if (nfMs == null) continue;
        try {
          await this.tickWarnsForTask(task, nfMs);
          if (nowMs >= nfMs) {
            const fireIso = new Date(nowMs).toISOString();
            this.intervalAnchorByTask.set(task.id, nowMs);
            if (typeof this.repo.update === 'function') {
              void this.repo
                .update(task.id, { lastRunKey: `interval:${nowMs}` })
                .catch(() => {});
            }
            this.maintLog(
              `interval_fire_start task_id=${task.id} interval_min=${task.options.interval_minutes}`,
            );
            void this.runJob(task, fireIso, task.id);
          }
        } catch (e) {
          this.maintLog(
            `tick_exception task_id=${task.id} err=${e instanceof Error ? e.message : String(e)}`,
          );
        }
        continue;
      }
      const tz = effectiveTaskTz(task, schedulerTz);
      const nfMs = nextFireUtcMs(task, tz, new Date(nowMs));
      if (nfMs == null) continue;
      try {
        const deltaSec = (nfMs - nowMs) / 1000;
        if (deltaSec >= -120 && deltaSec <= 240) {
          this.maintLog(
            `tick task_id=${task.id} active tz=${tz || 'local'} next_fire=${fireIsoFromMs(nfMs)} delta_sec=${deltaSec.toFixed(1)}`,
          );
        }
        await this.tickWarnsForTask(task, nfMs);
        this.tickFireForTask(task, nfMs);
      } catch (e) {
        this.maintLog(
          `tick_exception task_id=${task.id} next_fire=${fireIsoFromMs(nfMs)} err=${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }

  private tickDeferredRuns(nowMs: number, activeTaskIds: Set<string>): void {
    for (const [key, def] of this.deferredRuns.entries()) {
      if (!activeTaskIds.has(def.taskId)) {
        this.deferredRuns.delete(key);
        this.maintLog(
          `defer_cancelled_inactive task_id=${def.taskId} instance_id=${def.instanceId}`,
        );
        continue;
      }
      if (def.nextAttemptMs > nowMs) continue;
      this.deferredRuns.delete(key);
      this.maintLog(
        `defer_retry task_id=${def.taskId} instance_id=${def.instanceId} fire_iso=${def.fireIso}`,
      );
      this.enqueueInstanceJob(def.instanceId, {
        task: def.task,
        fireIso: def.fireIso,
        taskId: def.taskId,
        applyOneshot: def.applyOneshot,
        webActor: def.webActor,
        attempt: def.attempt,
      });
    }
  }

  private async hasPendingUpdates(
    iid: string,
    opts: MaintenanceTask['options'],
  ): Promise<boolean> {
    const updateFactorio = !!opts.update_factorio;
    const updateMods = !!opts.update_mods;
    if (!updateFactorio && !updateMods) return false;
    const dispatch = (op: string, payload: Record<string, unknown> = {}) =>
      iid
        ? this.dispatch.dispatchWithInstance(iid, op, {
            ...payload,
            _maintenance_internal: true,
          })
        : this.dispatch.dispatch(op, {
            ...payload,
            _maintenance_internal: true,
          });

    if (updateFactorio) {
      const chk = await dispatch('factorio_update_check', { notify: false });
      if (chk.ok !== false) {
        const updates = Array.isArray(chk.updates) ? chk.updates : [];
        if (updates.length > 0) return true;
      }
    }
    if (updateMods) {
      const plan = await dispatch('mods_update_all_plan');
      if (plan.ok !== false) {
        const policy = updateFactorio
          ? 'force'
          : opts.mods_game_version_policy || 'skip';
        const needsGame = Array.isArray(plan.mods_needing_game_update)
          ? plan.mods_needing_game_update
          : [];
        const cancelledByPolicy = policy === 'cancel' && needsGame.length > 0;
        const count = Number(plan.updates_count || 0);
        if (!cancelledByPolicy && (plan.has_updates === true || count > 0)) {
          return true;
        }
      }
    }
    return false;
  }

  private async tickWarnsForTask(
    task: MaintenanceTask,
    nfMs: number,
  ): Promise<void> {
    const opts = this.normalizedOptions(task.options);
    const needsStop = !!(
      opts.update_factorio ||
      opts.update_mods ||
      opts.restart_server ||
      opts.maintenance
    );
    if (!needsStop) return;
    if (opts.skip_if_players_online) return;
    const onlyIfUpdates = !!(
      opts.restart_only_if_updates &&
      (opts.update_factorio || opts.update_mods)
    );
    const taskId = task.id;
    const targets = taskTargetInstanceIds(task);
    if (!targets.length || !targets[0]) return;

    const fireIso = fireIsoFromMs(nfMs);
    let st = this.warnByTask.get(taskId);
    if (!st || st.fire_iso !== fireIso) {
      st = { fire_iso: fireIso, sent: new Set() };
      this.warnByTask.set(taskId, st);
    }

    const nowMs = Date.now();
    const intervalHalfSec =
      opts.schedule_mode === 'interval' && opts.interval_minutes
        ? Math.floor((opts.interval_minutes * 60) / 2)
        : Number.POSITIVE_INFINITY;
    for (let i = 0; i < WARN_DELTAS_SEC.length; i += 1) {
      const sec = WARN_DELTAS_SEC[i];
      if (st.sent.has(sec)) continue;
      if ((onlyIfUpdates && sec > 300) || sec >= intervalHalfSec) {
        st.sent.add(sec);
        continue;
      }
      const thresholdMs = nfMs - sec * 1000;
      if (thresholdMs <= nowMs && nowMs < thresholdMs + 120_000) {
        const key = WARN_KEYS[i];
        const targetIds =
          targets[0] === INSTANCE_ALL ? this.allInstanceIds() : targets;
        for (const sub of targetIds) {
          if (this.runningInstances.has(sub)) continue;
          if (onlyIfUpdates && !(await this.hasPendingUpdates(sub, opts))) {
            continue;
          }
          await this.sendWarnChat(key, sub);
        }
        this.maintLog(
          `warn_emit task_id=${taskId} key=${key} next_fire=${fireIso} targets=${targets.join(',')}`,
        );
        st.sent.add(sec);
      }
    }
  }

  private tickFireForTask(task: MaintenanceTask, nfMs: number): void {
    const taskId = task.id;
    const fireIso = fireIsoFromMs(nfMs);
    const nowMs = Date.now();
    const fireSlopEarlyMs = 15_000;
    const fireWindowMs = 3 * 60_000;
    if (!(nfMs - fireSlopEarlyMs <= nowMs && nowMs < nfMs + fireWindowMs))
      return;

    if (
      task.last_run_key === fireIso ||
      this.lastFireByTask.get(taskId) === fireIso
    ) {
      this.maintLog(
        `fire_skip last_fire_same task_id=${taskId} fire_iso=${fireIso}`,
      );
      return;
    }

    this.lastFireByTask.set(taskId, fireIso);
    if (typeof this.repo.update === 'function') {
      void this.repo.update(taskId, { lastRunKey: fireIso }).catch(() => {});
    }
    this.maintLog(`fire_start task_id=${taskId} fire_iso=${fireIso}`);
    void this.runJob(task, fireIso, taskId);
  }

  private reportWebActor(fireIso: string, initiatedBy?: string): string {
    if (fireIso.endsWith('-manual')) {
      return String(initiatedBy || '').trim() || MAINTENANCE_PANEL_ACTOR;
    }
    return MAINTENANCE_PANEL_ACTOR;
  }

  private async runJob(
    task: MaintenanceTask,
    fireIso: string,
    taskId: string,
    initiatedBy?: string,
  ): Promise<void> {
    const webActor = this.reportWebActor(fireIso, initiatedBy);
    const targets = taskTargetInstanceIds(task);
    if (!targets.length || !targets[0]) {
      this.appendReport(
        this.emptyTargetReport(taskId, fireIso, task, webActor),
      );
      return;
    }

    const opts = this.normalizedOptions(task.options);
    const um = !!opts.update_mods;
    const uf = !!opts.update_factorio;
    let resolvedTargets: string[];

    if (targets[0] === INSTANCE_ALL) {
      let subs = this.allInstanceIds();
      if (subs.length && (um || uf)) {
        subs = subs.filter((sid) => {
          const inst = this.instances.getById(sid);
          if (inst?.blockUpdates) return false;
          if (
            uf &&
            inst?.serverPath &&
            isWindowsHybridHeadlessInstall(inst.serverPath)
          ) {
            return false;
          }
          return true;
        });
      }
      if (!subs.length) {
        const now = new Date().toISOString();
        const manual = fireIso.endsWith('-manual');
        this.appendReport({
          task_id: taskId,
          run_id: fireIso,
          started_at: now,
          finished_at: now,
          instance_id: INSTANCE_ALL,
          instance_name: 'All servers',
          steps: [
            {
              t: now,
              kind: 'run_initiated',
              detail: {
                message_key: manual
                  ? 'maintenance_report_run_initiated_manual'
                  : 'maintenance_report_run_initiated_scheduled',
                actor: webActor,
              },
            },
          ],
          success: false,
          error: um || uf ? 'all_instances_updates_blocked' : 'no_instances',
          task_options: opts,
          run_trigger: manual ? 'manual' : 'scheduled',
          web_actor: webActor,
        });
        return;
      }
      resolvedTargets = subs;
    } else {
      resolvedTargets = targets;
    }

    const waitPromises: Promise<boolean>[] = [];
    for (const sub of resolvedTargets) {
      const singleTask = { ...task, instance_ids: [sub] };
      waitPromises.push(
        new Promise<boolean>((resolve) => {
          this.enqueueInstanceJob(sub, {
            task: singleTask,
            fireIso,
            taskId,
            applyOneshot: false,
            webActor,
            attempt: 0,
            resolve,
          });
        }),
      );
    }
    const results = await Promise.all(waitPromises);
    if (results.length > 0 && results.every(Boolean)) {
      await this.maybeDisableOneshotTask(taskId);
    }
  }

  private enqueueInstanceJob(instanceId: string, job: QueuedInstanceJob): void {
    const iid = String(instanceId || '').trim() || '__global__';
    let q = this.instanceQueues.get(iid);
    if (!q) {
      q = [];
      this.instanceQueues.set(iid, q);
    }
    q.push(job);
    if (!this.runningInstances.has(iid)) {
      this.runningInstances.add(iid);
      void this.drainInstanceQueue(iid);
    } else {
      this.maintLog(
        `job_queued instance_id=${iid} task_id=${job.taskId} queue_len=${q.length}`,
      );
    }
  }

  private async drainInstanceQueue(iid: string): Promise<void> {
    try {
      while (true) {
        const q = this.instanceQueues.get(iid);
        const next = q?.shift();
        if (!next) break;
        let ok = false;
        try {
          ok = await this.runJobImpl(
            next.task,
            next.fireIso,
            next.taskId,
            next.applyOneshot,
            next.webActor,
            next.attempt,
          );
        } catch (e) {
          this.maintLog(
            `job_thread_exception instance_id=${iid} task_id=${next.taskId} fire_iso=${next.fireIso} err=${e instanceof Error ? e.message : String(e)}`,
          );
        } finally {
          next.resolve?.(ok);
        }
      }
    } finally {
      this.runningInstances.delete(iid);
      const q = this.instanceQueues.get(iid);
      if (q && q.length === 0) {
        this.instanceQueues.delete(iid);
      } else if (q && q.length > 0) {
        this.runningInstances.add(iid);
        void this.drainInstanceQueue(iid);
      }
    }
  }

  private async runJobImpl(
    task: MaintenanceTask,
    fireIso: string,
    taskId: string,
    applyOneshot: boolean,
    webActor: string,
    attempt = 0,
  ): Promise<boolean> {
    const opts = this.normalizedOptions(task.options);
    const runRcon = !!opts.run_rcon;
    const updateMods = !!opts.update_mods;
    const updateFactorio = !!opts.update_factorio;
    const maintenance = !!opts.maintenance;
    const restartServer = !maintenance && !!opts.restart_server;
    const needsStop =
      updateFactorio || updateMods || restartServer || maintenance;
    const actionSummary =
      [
        runRcon ? 'rcon' : '',
        updateFactorio ? 'update_factorio' : '',
        updateMods ? 'update_mods' : '',
        restartServer ? 'restart' : '',
        maintenance ? 'maintenance' : '',
      ]
        .filter(Boolean)
        .join('+') || 'restart';
    const isManual = fireIso.endsWith('-manual');
    const targets = taskTargetInstanceIds(task);
    const iid = targets.length === 1 ? targets[0] : '';
    const item = iid ? this.instances.getById(iid) : undefined;
    const reportRunId = iid ? `${fireIso}#${iid}` : fireIso;

    const report: Record<string, unknown> = {
      task_id: taskId,
      ...(opts.task_name ? { task_name: opts.task_name } : {}),
      run_id: reportRunId,
      started_at: new Date().toISOString(),
      finished_at: '',
      instance_id: iid,
      instance_name: item?.name || iid || '(current)',
      steps: [],
      success: false,
      error: '',
      task_options: opts,
      run_trigger: isManual ? 'manual' : 'scheduled',
      web_actor: webActor,
    };
    const steps = report.steps as Record<string, unknown>[];
    const step = (kind: string, extra: Record<string, unknown> = {}) => {
      steps.push({ t: new Date().toISOString(), kind, ...extra });
    };
    step('run_initiated', {
      detail: {
        message_key: isManual
          ? 'maintenance_report_run_initiated_manual'
          : 'maintenance_report_run_initiated_scheduled',
        actor: webActor,
      },
    });
    const dispatch = (op: string, payload: Record<string, unknown> = {}) =>
      iid
        ? this.dispatch.dispatchWithInstance(iid, op, {
            ...payload,
            _maintenance_internal: true,
          })
        : this.dispatch.dispatch(op, {
            ...payload,
            _maintenance_internal: true,
          });

    let lockedForService = false;
    let deferred = false;
    try {
      if ((updateMods || updateFactorio) && iid && item?.blockUpdates) {
        step('updates_blocked_skip', { instance_id: iid });
        report.error = 'updates_blocked_by_instance_setting';
        return false;
      }
      if (
        updateFactorio &&
        iid &&
        item?.serverPath &&
        isWindowsHybridHeadlessInstall(item.serverPath)
      ) {
        step('updates_blocked_skip', { instance_id: iid });
        report.error = 'factorio_update_hybrid_unsupported';
        return false;
      }

      const initialStatus = await dispatch('status');
      const initialKind = safeStr(initialStatus.status_kind);
      const wasRunning = initialKind === 'running';

      if (opts.skip_if_players_online) {
        const onlinePlayers = Array.isArray(initialStatus.online_players)
          ? initialStatus.online_players
          : [];
        if (wasRunning && onlinePlayers.length > 0) {
          const policy = opts.players_online_policy || 'skip';
          const deferIntervalMin =
            opts.defer_interval_minutes ?? DEFAULT_DEFER_INTERVAL_MIN;
          const deferMaxAttempts =
            opts.defer_max_attempts ?? DEFAULT_DEFER_MAX_ATTEMPTS;
          const canDefer =
            policy === 'defer' && !isManual && attempt < deferMaxAttempts;
          if (canDefer && iid) {
            const defKey = `${taskId}:${fireIso}:${iid}`;
            this.deferredRuns.set(defKey, {
              key: defKey,
              instanceId: iid,
              task,
              fireIso,
              taskId,
              applyOneshot: true,
              webActor,
              attempt: attempt + 1,
              nextAttemptMs: Date.now() + deferIntervalMin * 60_000,
            });
            this.maintLog(
              `deferred_players_online task_id=${taskId} instance_id=${iid} players=${onlinePlayers.length} attempt=${attempt + 1}/${deferMaxAttempts} interval_min=${deferIntervalMin}`,
            );
            deferred = true;
            return false;
          }
          step('skipped_players_online', {
            ok: true,
            detail: {
              message_key: 'maintenance_report_skipped_players_online',
              players_count: onlinePlayers.length,
            },
          });
          report.success = true;
          if (applyOneshot) await this.maybeDisableOneshotTask(taskId);
          return true;
        }
      }

      if (opts.restart_only_if_updates && (updateFactorio || updateMods)) {
        const hasUpd = await this.hasPendingUpdates(iid, opts);
        if (!hasUpd) {
          step('no_updates_skip', {
            ok: true,
            detail: {
              message_key: 'maintenance_report_no_updates_skip',
            },
          });
          report.success = true;
          if (applyOneshot) await this.maybeDisableOneshotTask(taskId);
          return true;
        }
      }

      if (runRcon) {
        const cmd = safeTrim(opts.rcon_command);
        if (!cmd) {
          report.error = 'maintenance_rcon_command_required';
          return false;
        }
        if (!wasRunning) {
          step('rcon_server_not_running', {
            ok: needsStop,
            detail: { status_kind: initialKind },
          });
          if (!needsStop) {
            report.error = 'server_not_running';
            return false;
          }
        } else {
          const rconRes = await dispatch('rcon_exec', { command: cmd });
          step('rcon_exec', {
            ok: rconRes.ok !== false,
            detail: {
              command: cmd,
              output: safeTrim(rconRes.output || rconRes.result || ''),
              error: rconRes.ok === false ? safeStr(rconRes.error) : '',
            },
          });
          if (rconRes.ok === false) {
            report.error = safeStr(rconRes.error, 'rcon_exec_failed');
            return false;
          }
        }
        if (!needsStop) {
          report.success = true;
          if (applyOneshot) await this.maybeDisableOneshotTask(taskId);
          return true;
        }
      }

      if (
        restartServer &&
        !updateFactorio &&
        !updateMods &&
        !maintenance &&
        !wasRunning
      ) {
        step('restart_skipped_stopped', {
          ok: true,
          detail: {
            message_key: 'maintenance_report_restart_skipped_stopped',
          },
        });
        report.success = true;
        if (applyOneshot) await this.maybeDisableOneshotTask(taskId);
        return true;
      }

      if (wasRunning || maintenance) {
        const stop = await dispatch('stop_server');
        step('stop_request', { detail: stop });
        if (
          !(await this.waitStatus(
            iid,
            ['stopped', 'error', 'maintenance', 'maintenance_manual'],
            200,
          ))
        ) {
          step('wait_stopped', { ok: false });
          report.error = 'stop_timeout';
          return false;
        }
        step('wait_stopped', { ok: true });
      }

      const needServiceLock = updateMods || updateFactorio;
      if (needServiceLock && iid) {
        const lk = await dispatch('instance_maintenance_lock', {
          instance_id: iid,
          locked: true,
        });
        step('maintenance_lock', { detail: lk });
        if (lk.ok === false) {
          report.error = safeStr(lk.error, 'maintenance_lock_failed');
          return false;
        }
        lockedForService = true;
      }

      if (
        (updateFactorio || updateMods) &&
        iid &&
        this.beforeUpdateHooks.length > 0
      ) {
        for (const hook of this.beforeUpdateHooks) {
          await hook(iid, webActor);
        }
        step('pre_maintenance_backup', { ok: true });
      }

      if (updateFactorio) {
        const start = await dispatch('factorio_update', {
          maintenance_auto: true,
          experimental: !!item?.experimentalUpdates,
        });
        step('factorio_update_start', { detail: start });
        if (start.ok === false)
          throw new Error(safeStr(start.error, 'factorio_update_failed'));
        if (start.started) {
          const fin = await this.poll(
            iid,
            'factorio_update_status',
            7200,
            'factorio_update_poll_timeout',
          );
          step('factorio_update', { detail: fin });
          if (safeStr(fin.phase) !== 'done' || fin.error)
            throw new Error(
              safeStr(fin.error || fin.phase, 'factorio_update_failed'),
            );
        } else {
          step('factorio_update', { ok: true, note: 'already_latest' });
        }
      }

      if (updateMods) {
        const gamePolicy = updateFactorio
          ? 'force'
          : opts.mods_game_version_policy || 'skip';
        let skipModUpdate = false;

        if (gamePolicy === 'cancel') {
          const planCheck = await dispatch('mods_update_all_plan');
          step('mods_update_all_plan', { detail: planCheck });
          if (planCheck.ok === false)
            throw new Error(
              safeStr(planCheck.error, 'mods_update_all_plan_failed'),
            );
          const needsGame = Array.isArray(planCheck.mods_needing_game_update)
            ? planCheck.mods_needing_game_update
            : [];
          if (needsGame.length > 0) {
            step('mods_update_skipped_game_version', {
              ok: true,
              detail: {
                message_key: 'maintenance_report_mods_cancelled_game_version',
                count: needsGame.length,
                mods: needsGame,
              },
            });
            skipModUpdate = true;
          }
        }

        if (!skipModUpdate) {
          const allowRequiresGameUpdate = gamePolicy === 'force';
          const start = await dispatch('mods_job_start', {
            mode: 'update_all',
            remove_old_zips: true,
            actor: webActor,
            maintenance_auto: true,
            allow_requires_game_update: allowRequiresGameUpdate,
          });
          step('mods_job_start', { detail: start });
          if (start.ok === false)
            throw new Error(safeStr(start.error, 'mods_job_start_failed'));
          const fin = await this.poll(
            iid,
            'mods_job_status',
            7200,
            'mods_job_poll_timeout',
          );
          step('mods_update', {
            ok: safeStr(fin.phase) === 'done',
            phase: fin.phase,
            summary: fin.summary,
            error: fin.error,
          });
          if (safeStr(fin.phase) !== 'done')
            throw new Error(safeStr(fin.error || fin.phase, 'mods_job_failed'));
        }
      }

      if (maintenance) {
        step('maintenance', {
          detail: { message_key: 'maintenance_report_stopped_mode' },
        });
        report.success = true;
        if (iid) this.pendingSet(iid, reportRunId);
        if (applyOneshot) await this.maybeDisableOneshotTask(taskId);
        return true;
      }

      if (!wasRunning) {
        step('left_stopped', {
          ok: true,
          detail: {
            message_key: 'maintenance_report_left_stopped',
          },
        });
        report.success = true;
      } else {
        const startServer = await dispatch('start_server');
        step('start_server', { detail: startServer });
        if (startServer.ok === false)
          throw new Error(safeStr(startServer.error, 'start_failed'));
        if (await this.waitStatus(iid, ['running'], 200)) {
          step('wait_running', { ok: true });
          report.success = true;
        } else {
          step('wait_running', { ok: false });
          report.error = 'start_timeout';
        }
      }

      if (applyOneshot && report.success)
        await this.maybeDisableOneshotTask(taskId);
      return !!report.success;
    } catch (e) {
      report.error = e instanceof Error ? e.message : String(e);
      report.success = false;
      steps.push({
        t: new Date().toISOString(),
        kind: 'exception',
        error: report.error,
      });
      return false;
    } finally {
      if (lockedForService && iid) {
        await dispatch('instance_maintenance_lock', {
          instance_id: iid,
          locked: false,
        });
      }
      if (!deferred) {
        report.finished_at = new Date().toISOString();
        this.appendReport(report);
        if (!report.success && report.error && iid && this.notifications) {
          void this.notifications
            .onMaintenanceFailed(iid, {
              taskName: opts.task_name,
              actionType: actionSummary,
              error: safeStr(report.error, 'maintenance_failed'),
            })
            .catch(() => {});
        }
      }
    }
  }

  private async sendWarnChat(key: string, instanceId: string): Promise<void> {
    const iid = String(instanceId || '').trim();
    if (!iid) return;
    const st = await this.dispatch.dispatchWithInstance(iid, 'status', {
      _maintenance_internal: true,
    });
    if (safeStr(st.status_kind) !== 'running') return;
    const msg = this.langText(key);
    if (!msg) return;
    try {
      await this.dispatch.dispatchWithInstance(iid, 'chat_send_text', {
        message: msg,
        _maintenance_internal: true,
      });
    } catch {
      /* ignore chat errors */
    }
  }

  private langText(key: string): string {
    const loc = this.locale.getLocale(this.config.langCode);
    const s = loc.strings[key];
    if (typeof s === 'string' && s && s !== key) return s;
    return WARN_FALLBACKS[key] || key;
  }

  private allInstanceIds(): string[] {
    return this.instances
      .load()
      .items.map((it) => String(it.id || '').trim())
      .filter(Boolean);
  }

  private reconcileTasksWithInstances(tasks: MaintenanceTask[]): {
    tasks: MaintenanceTask[];
    changed: boolean;
  } {
    const valid = new Set(this.allInstanceIds());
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

  private normalizeTask(raw: unknown): MaintenanceTask {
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
    base.options = this.normalizedOptions(rawOpts);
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

  private normalizedOptions(raw: unknown): MaintenanceTask['options'] {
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

  private taskBlockedUpdateTargetId(task: MaintenanceTask): string {
    const opts = this.normalizedOptions(task.options);
    if (!opts.update_mods && !opts.update_factorio) return '';
    const targets = taskTargetInstanceIds(task);
    if (!targets.length || targets[0] === INSTANCE_ALL) return '';
    for (const tid of targets) {
      const inst = this.instances.getById(tid);
      if (inst?.blockUpdates) return tid;
      if (
        opts.update_factorio &&
        inst?.serverPath &&
        isWindowsHybridHeadlessInstall(inst.serverPath)
      ) {
        return tid;
      }
    }
    return '';
  }

  private async maybeDisableOneshotTask(taskId: string): Promise<void> {
    const ent = await this.repo.findOneBy({ id: taskId });
    if (!ent) return;
    const task = this.mapToTask(ent);
    if (task.repeat_weekly || task.manual_only) return;
    task.active = false;
    await this.saveTasks([task]);
    this.maintLog(`disabled_oneshot_task task_id=${taskId}`);
  }

  private async waitStatus(
    iid: string,
    allowed: string[],
    maxPolls = 200,
  ): Promise<boolean> {
    for (let i = 0; i < maxPolls; i += 1) {
      try {
        const st = await this.dispatch.dispatchWithInstance(iid, 'status', {
          _maintenance_internal: true,
        });
        if (allowed.includes(safeStr(st.status_kind))) return true;
      } catch {
        /* ignore */
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    return false;
  }

  private async poll(
    iid: string,
    op: string,
    maxSec: number,
    timeoutError: string,
  ): Promise<Record<string, unknown>> {
    const end = Date.now() + maxSec * 1000;
    while (Date.now() < end) {
      try {
        const st = await this.dispatch.dispatchWithInstance(iid, op, {
          _maintenance_internal: true,
        });
        if (safeStr(st.phase) === 'done' || st.error) return st;
      } catch {
        /* ignore */
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    return { error: timeoutError };
  }

  private emptyTargetReport(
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

  private maintLog(msg: string): void {
    if (!this.logRotation.logWriteMaintenanceEnabled()) return;
    const line = `${new Date().toISOString()} [Maintenance] ${msg}`;
    this.logRotation.appendLine(this.paths.maintenanceSchedulerLogPath(), line);
  }

  private appendReport(report: Record<string, unknown>): void {
    this.auditLog.appendMaintenanceRun(report);
  }

  private pendingSet(iid: string, runId: string): void {
    const data = readJsonFile<Record<string, unknown>>(
      this.paths.maintenancePendingPath,
      {},
    );
    data[iid] = { run_id: runId };
    writeJsonFile(this.paths.maintenancePendingPath, data);
  }
}
