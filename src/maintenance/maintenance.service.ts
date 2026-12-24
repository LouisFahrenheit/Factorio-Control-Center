import {
  Inject,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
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
  nextFireUtcMs,
  parseHhmm,
  taskTargetInstanceIds,
  validateIanaZone,
} from './maintenance-time.util';
import { MaintenanceSchedule } from './maintenance-schedule.entity';
import { SystemPreference } from '../config/system-preference.entity';
import { safeTrim } from '../common/trim.util';
import { MaintenanceRunnerOps } from './maintenance-runner.service';
import {
  MAINTENANCE_PANEL_ACTOR,
  computeIntervalNextFireMs,
  isTaskInScope,
  mapScheduleToTask,
  normalizeMaintenanceOptions,
  normalizeMaintenanceTask,
  parseMaintenanceScope,
  reconcileTasksWithInstanceIds,
  type MaintenanceActionType,
  type MaintenancePlayersOnlinePolicy,
  type MaintenanceScheduleMode,
  type MaintenanceTask,
} from './maintenance-task.util';

export { MAINTENANCE_PANEL_ACTOR };
export type {
  MaintenanceActionType,
  MaintenancePlayersOnlinePolicy,
  MaintenanceScheduleMode,
  MaintenanceTask,
};

@Injectable()
export class MaintenanceService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private readonly intervalAnchorByTask = new Map<string, number>();
  private lastFireByTask = new Map<string, string>();
  private readonly beforeUpdateHooks: ((
    instanceId: string,
    actor: string,
  ) => Promise<void>)[] = [];
  private readonly runnerOps: MaintenanceRunnerOps;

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
  ) {
    this.runnerOps = new MaintenanceRunnerOps({
      paths: this.paths,
      instances: this.instances,
      config: this.config,
      locale: this.locale,
      dispatch: this.dispatch,
      auditLog: this.auditLog,
      notifications: this.notifications,
      beforeUpdateHooks: this.beforeUpdateHooks,
      maintLog: (msg) => this.maintLog(msg),
      allInstanceIds: () => this.allInstanceIds(),
      maybeDisableOneshotTask: (taskId) => this.maybeDisableOneshotTask(taskId),
    });
  }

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

  private mapFromTask(t: MaintenanceTask): MaintenanceSchedule {
    return this.repo.create({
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
  }

  async get(
    kwargs: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const scope = parseMaintenanceScope(kwargs);
    const entities = await this.repo.find();
    let tasks = entities.map((s) => mapScheduleToTask(s));

    const rec = reconcileTasksWithInstanceIds(tasks, this.allInstanceIds());
    if (rec.changed) {
      await this.saveTasks(rec.tasks);
      tasks = rec.tasks;
    }
    const schedulerTz = await this.getSchedulerTz();
    const nowMs = Date.now();
    const outTasks = tasks
      .filter((t) => isTaskInScope(t, scope))
      .map((t) => {
        const isInterval = t.options?.schedule_mode === 'interval';
        const nfMs = isInterval
          ? computeIntervalNextFireMs(t, nowMs, this.intervalAnchorByTask)
          : nextFireUtcMs(t, effectiveTaskTz(t, schedulerTz), new Date(nowMs));
        return {
          ...t,
          next_fire_iso: nfMs != null ? fireIsoFromMs(nfMs) : null,
        };
      });
    return {
      ok: true,
      tasks: outTasks,
      job_running: this.runnerOps.runningInstances.size > 0,
      running_instance_ids: [...this.runnerOps.runningInstances],
      queued_count: this.runnerOps.queuedJobsCount(),
      deferred_count: this.runnerOps.deferredRuns.size,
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
    const scope = parseMaintenanceScope(kwargs);

    const current = await this.repo.find();
    const outOfScopeIds = new Set(
      current
        .filter((c) => !isTaskInScope(mapScheduleToTask(c), scope))
        .map((c) => c.id),
    );

    const tasks: MaintenanceTask[] = [];
    const seen = new Set<string>();
    for (const x of raw) {
      const nt = normalizeMaintenanceTask(x);
      if (scope && (outOfScopeIds.has(nt.id) || !isTaskInScope(nt, scope)))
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

    const rec = reconcileTasksWithInstanceIds(tasks, this.allInstanceIds());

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
    this.runnerOps.pruneDeferredForInactiveTasks(activeIds);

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
    const scope = parseMaintenanceScope(kwargs);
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
    const task = mapScheduleToTask(current);
    if (!isTaskInScope(task, parseMaintenanceScope(kwargs)))
      return { ok: false, error: 'forbidden_instance' };

    const runId = `${new Date().toISOString()}-manual`;
    const initiatedBy = safeTrim(kwargs.actor || kwargs.web_actor) || undefined;
    const targets = taskTargetInstanceIds(task);
    const anyQueued = targets.some((id) =>
      this.runnerOps.runningInstances.has(id),
    );
    void this.runJob(task, runId, task.id, initiatedBy);
    return {
      ok: true,
      started: true,
      ...(anyQueued ? { queued: true } : {}),
      run_id: runId,
    };
  }

  hasPendingManual(instanceId: string): boolean {
    return this.runnerOps.hasPendingManual(instanceId);
  }

  clearManual(kwargs: Record<string, unknown>): Record<string, unknown> {
    return this.runnerOps.clearManual(kwargs, parseMaintenanceScope(kwargs));
  }

  resumeManualOnStart(
    kwargs: Record<string, unknown>,
  ): Record<string, unknown> {
    return this.runnerOps.resumeManualOnStart(kwargs);
  }

  resumeManualWhenRunning(instanceId: string, actor?: string): void {
    this.runnerOps.resumeManualWhenRunning(instanceId, actor);
  }

  private runJob(
    task: MaintenanceTask,
    fireIso: string,
    taskId: string,
    initiatedBy?: string,
  ): Promise<void> {
    return this.runnerOps.runJob(task, fireIso, taskId, initiatedBy);
  }

  private async schedulerTick(): Promise<void> {
    const entities = await this.repo.find();
    let tasks = entities.map((e) => mapScheduleToTask(e));

    const rec = reconcileTasksWithInstanceIds(tasks, this.allInstanceIds());
    if (rec.changed) {
      await this.saveTasks(rec.tasks);
      tasks = rec.tasks;
    }

    const schedulerTz = await this.getSchedulerTz();
    const nowMs = Date.now();
    const activeTaskIds = new Set(
      tasks.filter((t) => t.active && !t.manual_only).map((t) => t.id),
    );
    this.runnerOps.tickDeferredRuns(nowMs, activeTaskIds);
    for (const task of tasks) {
      if (!task.active || task.manual_only) continue;
      if (task.options?.schedule_mode === 'interval') {
        const nfMs = computeIntervalNextFireMs(
          task,
          nowMs,
          this.intervalAnchorByTask,
        );
        if (nfMs == null) continue;
        try {
          await this.runnerOps.tickWarnsForTask(task, nfMs);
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
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          this.maintLog(`tick_exception task_id=${task.id} err=${message}`);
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
        await this.runnerOps.tickWarnsForTask(task, nfMs);
        this.tickFireForTask(task, nfMs);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.maintLog(
          `tick_exception task_id=${task.id} next_fire=${fireIsoFromMs(nfMs)} err=${message}`,
        );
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

  private allInstanceIds(): string[] {
    return this.instances
      .load()
      .items.map((it) => String(it.id || '').trim())
      .filter(Boolean);
  }

  private taskBlockedUpdateTargetId(task: MaintenanceTask): string {
    const opts = normalizeMaintenanceOptions(task.options);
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
    const task = mapScheduleToTask(ent);
    if (task.repeat_weekly || task.manual_only) return;
    task.active = false;
    await this.saveTasks([task]);
    this.maintLog(`disabled_oneshot_task task_id=${taskId}`);
  }

  private maintLog(msg: string): void {
    if (!this.logRotation.logWriteMaintenanceEnabled()) return;
    const line = `${new Date().toISOString()} [Maintenance] ${msg}`;
    this.logRotation.appendLine(this.paths.maintenanceSchedulerLogPath(), line);
  }
}
