import { readJsonFile, writeJsonFile } from '../common/json-store';
import { safeStr, safeTrim } from '../common/trim.util';
import type { FccConfigService } from '../config/fcc-config.service';
import type { PathsService } from '../config/paths.service';
import type { InstancesService } from '../instances/instances.service';
import { isWindowsHybridHeadlessInstall } from '../instances/windows-hybrid-headless.util';
import type { LocaleService } from '../locale/locale.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { DispatchService } from '../ops/dispatch.service';
import type { AuditLogService } from './audit-log.service';
import {
  DEFAULT_DEFER_INTERVAL_MIN,
  DEFAULT_DEFER_MAX_ATTEMPTS,
  WARN_DELTAS_SEC,
  WARN_FALLBACKS,
  WARN_KEYS,
  buildEmptyTargetReport,
  normalizeMaintenanceOptions,
  resolveReportWebActor,
  type DeferredRun,
  type MaintenanceScope,
  type MaintenanceTask,
  type QueuedInstanceJob,
  type WarnState,
} from './maintenance-task.util';
import {
  INSTANCE_ALL,
  fireIsoFromMs,
  taskTargetInstanceIds,
} from './maintenance-time.util';

export interface MaintenanceRunnerDeps {
  paths: PathsService;
  instances: InstancesService;
  config: FccConfigService;
  locale: LocaleService;
  dispatch: DispatchService;
  auditLog: AuditLogService;
  notifications?: NotificationsService;
  beforeUpdateHooks: ((instanceId: string, actor: string) => Promise<void>)[];
  maintLog: (msg: string) => void;
  allInstanceIds: () => string[];
  maybeDisableOneshotTask: (taskId: string) => Promise<void>;
}

export class MaintenanceRunnerOps {
  readonly runningInstances = new Set<string>();
  readonly instanceQueues = new Map<string, QueuedInstanceJob[]>();
  readonly deferredRuns = new Map<string, DeferredRun>();
  private readonly warnByTask = new Map<string, WarnState>();

  constructor(private readonly deps: MaintenanceRunnerDeps) {}

  queuedJobsCount(): number {
    let queuedCount = 0;
    for (const q of this.instanceQueues.values()) queuedCount += q.length;
    return queuedCount;
  }

  pruneDeferredForInactiveTasks(activeIds: Set<string>): void {
    for (const [key, def] of this.deferredRuns.entries()) {
      if (!activeIds.has(def.taskId)) {
        this.deferredRuns.delete(key);
      }
    }
  }

  tickDeferredRuns(nowMs: number, activeTaskIds: Set<string>): void {
    for (const [key, def] of this.deferredRuns.entries()) {
      if (!activeTaskIds.has(def.taskId)) {
        this.deferredRuns.delete(key);
        this.deps.maintLog(
          `defer_cancelled_inactive task_id=${def.taskId} instance_id=${def.instanceId}`,
        );
        continue;
      }
      if (def.nextAttemptMs > nowMs) continue;
      this.deferredRuns.delete(key);
      this.deps.maintLog(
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

  async tickWarnsForTask(task: MaintenanceTask, nfMs: number): Promise<void> {
    const opts = normalizeMaintenanceOptions(task.options);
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
          targets[0] === INSTANCE_ALL ? this.deps.allInstanceIds() : targets;
        for (const sub of targetIds) {
          if (this.runningInstances.has(sub)) continue;
          if (onlyIfUpdates && !(await this.hasPendingUpdates(sub, opts))) {
            continue;
          }
          await this.sendWarnChat(key, sub);
        }
        this.deps.maintLog(
          `warn_emit task_id=${taskId} key=${key} next_fire=${fireIso} targets=${targets.join(',')}`,
        );
        st.sent.add(sec);
      }
    }
  }

  async runJob(
    task: MaintenanceTask,
    fireIso: string,
    taskId: string,
    initiatedBy?: string,
  ): Promise<void> {
    const webActor = resolveReportWebActor(fireIso, initiatedBy);
    const targets = taskTargetInstanceIds(task);
    if (!targets.length || !targets[0]) {
      this.appendReport(
        buildEmptyTargetReport(taskId, fireIso, task, webActor),
      );
      return;
    }

    const opts = normalizeMaintenanceOptions(task.options);
    const um = !!opts.update_mods;
    const uf = !!opts.update_factorio;
    let resolvedTargets: string[];

    if (targets[0] === INSTANCE_ALL) {
      let subs = this.deps.allInstanceIds();
      if (subs.length && (um || uf)) {
        subs = subs.filter((sid) => {
          const inst = this.deps.instances.getById(sid);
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
      await this.deps.maybeDisableOneshotTask(taskId);
    }
  }

  hasPendingManual(instanceId: string): boolean {
    const iid = String(instanceId || '').trim();
    if (!iid) return false;
    const data = readJsonFile<Record<string, unknown>>(
      this.deps.paths.maintenancePendingPath,
      {},
    );
    const ent = data[iid];
    if (typeof ent === 'string') return !!ent.trim();
    if (ent && typeof ent === 'object' && !Array.isArray(ent)) {
      return !!String((ent as { run_id?: string }).run_id || '').trim();
    }
    return false;
  }

  clearManual(
    kwargs: Record<string, unknown>,
    scope: MaintenanceScope | null,
  ): Record<string, unknown> {
    const iid = safeTrim(kwargs.instance_id);
    const actor = safeTrim(kwargs.actor) || undefined;
    if (scope && !scope.all) {
      if (iid && !scope.ids.has(iid))
        return { ok: false, error: 'forbidden_instance' };
    }
    const data = readJsonFile<Record<string, unknown>>(
      this.deps.paths.maintenancePendingPath,
      {},
    );
    if (iid) {
      this.deps.auditLog.endManualSession(iid, actor);
      delete data[iid];
    } else {
      for (const key of Object.keys(data)) {
        if (scope && !scope.all && !scope.ids.has(key)) continue;
        this.deps.auditLog.endManualSession(key, actor);
        delete data[key];
      }
    }
    writeJsonFile(this.deps.paths.maintenancePendingPath, data);
    return { ok: true };
  }

  resumeManualOnStart(
    kwargs: Record<string, unknown>,
  ): Record<string, unknown> {
    const iid = safeTrim(kwargs.instance_id);
    if (!iid || !this.hasPendingManual(iid))
      return { ok: true, cleared: false };
    const actor = safeTrim(kwargs.actor || kwargs.web_actor) || undefined;
    this.deps.auditLog.appendManualResumeStep(iid, actor);
    this.deps.auditLog.endManualSession(iid, actor);
    const data = readJsonFile<Record<string, unknown>>(
      this.deps.paths.maintenancePendingPath,
      {},
    );
    delete data[iid];
    writeJsonFile(this.deps.paths.maintenancePendingPath, data);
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

  private async hasPendingUpdates(
    iid: string,
    opts: MaintenanceTask['options'],
  ): Promise<boolean> {
    const updateFactorio = !!opts.update_factorio;
    const updateMods = !!opts.update_mods;
    if (!updateFactorio && !updateMods) return false;
    const dispatch = (op: string, payload: Record<string, unknown> = {}) =>
      iid
        ? this.deps.dispatch.dispatchWithInstance(iid, op, {
            ...payload,
            _maintenance_internal: true,
          })
        : this.deps.dispatch.dispatch(op, {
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
      this.deps.maintLog(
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
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          this.deps.maintLog(
            `job_thread_exception instance_id=${iid} task_id=${next.taskId} fire_iso=${next.fireIso} err=${message}`,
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
    const opts = normalizeMaintenanceOptions(task.options);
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
    const item = iid ? this.deps.instances.getById(iid) : undefined;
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
        ? this.deps.dispatch.dispatchWithInstance(iid, op, {
            ...payload,
            _maintenance_internal: true,
          })
        : this.deps.dispatch.dispatch(op, {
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
            this.deps.maintLog(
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
          if (applyOneshot) await this.deps.maybeDisableOneshotTask(taskId);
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
          if (applyOneshot) await this.deps.maybeDisableOneshotTask(taskId);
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
          if (applyOneshot) await this.deps.maybeDisableOneshotTask(taskId);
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
        if (applyOneshot) await this.deps.maybeDisableOneshotTask(taskId);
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
        this.deps.beforeUpdateHooks.length > 0
      ) {
        for (const hook of this.deps.beforeUpdateHooks) {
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
        if (applyOneshot) await this.deps.maybeDisableOneshotTask(taskId);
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
        await this.deps.maybeDisableOneshotTask(taskId);
      return !!report.success;
    } catch (err: unknown) {
      report.error = err instanceof Error ? err.message : String(err);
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
        if (!report.success && report.error && iid && this.deps.notifications) {
          void this.deps.notifications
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
    const st = await this.deps.dispatch.dispatchWithInstance(iid, 'status', {
      _maintenance_internal: true,
    });
    if (safeStr(st.status_kind) !== 'running') return;
    const msg = this.langText(key);
    if (!msg) return;
    try {
      await this.deps.dispatch.dispatchWithInstance(iid, 'chat_send_text', {
        message: msg,
        _maintenance_internal: true,
      });
    } catch {
      /* ignore chat errors */
    }
  }

  private langText(key: string): string {
    const loc = this.deps.locale.getLocale(this.deps.config.langCode);
    const s = loc.strings[key];
    if (typeof s === 'string' && s && s !== key) return s;
    return WARN_FALLBACKS[key] || key;
  }

  private async waitStatus(
    iid: string,
    allowed: string[],
    maxPolls = 200,
  ): Promise<boolean> {
    for (let i = 0; i < maxPolls; i += 1) {
      try {
        const st = await this.deps.dispatch.dispatchWithInstance(
          iid,
          'status',
          {
            _maintenance_internal: true,
          },
        );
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
        const st = await this.deps.dispatch.dispatchWithInstance(iid, op, {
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

  private appendReport(report: Record<string, unknown>): void {
    this.deps.auditLog.appendMaintenanceRun(report);
  }

  private pendingSet(iid: string, runId: string): void {
    const data = readJsonFile<Record<string, unknown>>(
      this.deps.paths.maintenancePendingPath,
      {},
    );
    data[iid] = { run_id: runId };
    writeJsonFile(this.deps.paths.maintenancePendingPath, data);
  }
}
