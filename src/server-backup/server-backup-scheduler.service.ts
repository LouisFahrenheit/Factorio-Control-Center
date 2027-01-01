import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import { BackupService } from '../backup/backup.service';
import { BackupSchedulerService } from '../backup/backup-scheduler.service';
import { CloudBackupService } from '../cloud-backup/cloud-backup.service';
import { SystemPreference } from '../config/system-preference.entity';
import { InstancesService } from '../instances/instances.service';
import { AuditLogService } from '../maintenance/audit-log.service';
import { MaintenanceService } from '../maintenance/maintenance.service';
import { RuntimeService } from '../ops/runtime.service';
import {
  nextFireUtcMsForSchedule,
  parseHhmm,
  validateIanaZone,
  zonedParts,
} from '../shared/maintenance-time';
import { safeTrim } from '../common/trim.util';
import { ServerBackupPolicy } from './server-backup-policy.entity';
import { ServerBackupService } from './server-backup.service';
import {
  computeRecordIdsToPrune,
  resolveSoftestRetentionLimits,
} from './server-backup-archive.util';
import type {
  ModBackupMode,
  PolicyLastRunSummary,
  RunInstanceBackupResult,
  ServerBackupPolicyDto,
  ServerBackupScheduleType,
  ServerBackupTargetMode,
  ServerBackupTriggerType,
  SourceSaveMode,
} from './server-backup.types';

const SCHEDULER_TICK_MS = 15_000;
const LEGACY_PANEL_MIGRATED_KEY = 'backup.migrated_to_policies';

export interface PolicyCallerContext {
  username: string;
  isAdmin: boolean;
  allowedInstanceIds: string[];
  actor: string;
}

@Injectable()
export class ServerBackupSchedulerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly log = new Logger(ServerBackupSchedulerService.name);
  private timer: NodeJS.Timeout | null = null;
  private tickRunning = false;
  private destroyed = false;

  constructor(
    @InjectRepository(ServerBackupPolicy)
    private readonly policyRepo: Repository<ServerBackupPolicy>,
    @InjectRepository(SystemPreference)
    private readonly sysPrefs: Repository<SystemPreference>,
    private readonly backups: ServerBackupService,
    private readonly panelBackups: BackupService,
    private readonly legacyPanelScheduler: BackupSchedulerService,
    private readonly instances: InstancesService,
    private readonly runtime: RuntimeService,
    private readonly maintenance: MaintenanceService,
    private readonly auditLog: AuditLogService,
    @Optional()
    private readonly cloudBackups?: CloudBackupService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.runtime.registerStopHook((instanceId) => {
      void this.onServerGracefulStop(instanceId);
    });
    this.maintenance.registerBeforeUpdateHook(async (instanceId, actor) => {
      await this.onBeforeMaintenance(instanceId, actor);
    });
    this.instances.registerRemoveHook(async (instanceId, deleteBackups) => {
      await this.onInstanceRemoved(instanceId, deleteBackups);
    });
    if (typeof this.panelBackups.registerPruneHook === 'function') {
      this.panelBackups.registerPruneHook(() => this.prunePanelBackups());
    }

    await this.migrateLegacyPanelAutoBackup();
    await this.refreshAllNextRuns();
    this.timer = setInterval(() => {
      void this.schedulerTick();
    }, SCHEDULER_TICK_MS);
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async migrateLegacyPanelAutoBackup(): Promise<void> {
    try {
      const flag = await this.sysPrefs.findOneBy({
        key: LEGACY_PANEL_MIGRATED_KEY,
      });
      if (flag?.value === 'true') return;

      const legacy = this.legacyPanelScheduler.getSettings();
      const existingPanelPolicies = await this.policyRepo.find({
        where: { targetMode: 'panel' },
      });

      if (
        existingPanelPolicies.length === 0 &&
        (legacy.enabled || Boolean(legacy.lastRunAt))
      ) {
        const migrated = this.policyRepo.create({
          id: randomUUID(),
          name: 'Panel Auto-Backup',
          enabled: Boolean(legacy.enabled),
          ownerScope: 'global_admin',
          createdByUsername: 'system',
          targetMode: 'panel',
          instanceIds: [],
          excludeInstanceIds: [],
          includeSave: false,
          includeModConfig: false,
          includeServerConfig: false,
          panelIncludeMetrics: Boolean(legacy.includeMetrics),
          panelIncludeLogs: Boolean(legacy.includeLogs),
          scheduleType: 'interval',
          intervalMinutes: Math.max(5, Number(legacy.intervalHours || 24) * 60),
          timeHhmm: '04:00',
          weekdays: [0, 1, 2, 3, 4, 5, 6],
          timezone: null,
          triggerOnServerStop: false,
          triggerBeforeMaintenance: false,
          onlyWhenRunning: false,
          sourceSaveMode: 'active_or_latest',
          skipIfUnchanged: false,
          snapshotConfigsWhenSaveUnchanged: false,
          maxCountPerServer: Math.max(1, Number(legacy.maxCount || 5)),
          maxAgeDays: null,
          maxTotalSizeMbPerServer: null,
          lastRunAt: legacy.lastRunAt || null,
          nextRunAt: null,
          lastSummaryJson: null,
          lastFireKey: null,
        });
        await this.policyRepo.save(migrated);
      }

      if (legacy.enabled) {
        await this.legacyPanelScheduler.saveSettings({ enabled: false });
      }
      await this.sysPrefs.upsert(
        { key: LEGACY_PANEL_MIGRATED_KEY, value: 'true' },
        ['key'],
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.warn(`Legacy panel backup policy migration skipped: ${msg}`);
    }
  }

  async listPolicies(
    caller: PolicyCallerContext,
  ): Promise<ServerBackupPolicyDto[]> {
    const all = await this.policyRepo.find({
      order: { createdAt: 'ASC' },
    });
    if (caller.isAdmin) {
      return all.map((p) => this.backups.mapPolicyToDto(p, false));
    }

    const allowedSet = caller.allowedInstanceIds.includes('*')
      ? null
      : new Set(caller.allowedInstanceIds);

    return all
      .filter((p) => {
        if (p.targetMode === 'panel') return false;
        if (!allowedSet) return true;
        if (p.targetMode === 'all') {
          const excl = new Set(p.excludeInstanceIds || []);
          return caller.allowedInstanceIds.some((id) => !excl.has(id));
        }
        return (p.instanceIds || []).some((id) => allowedSet.has(id));
      })
      .map((p) => {
        const editable = this.canCallerMutatePolicy(p, caller);
        return this.backups.mapPolicyToDto(p, !editable);
      });
  }

  async createPolicy(
    body: Record<string, unknown>,
    caller: PolicyCallerContext,
  ): Promise<ServerBackupPolicyDto> {
    const parsed = this.validateAndNormalizePolicyInput(body, caller);
    const now = new Date();
    const entity = this.policyRepo.create({
      id: randomUUID(),
      ...parsed,
      ownerScope: caller.isAdmin ? 'global_admin' : 'scoped',
      createdByUsername: caller.username,
      lastRunAt: null,
      nextRunAt: null,
      lastSummaryJson: null,
      lastFireKey: null,
    });
    entity.nextRunAt = this.computeNextRunIso(entity, now);
    await this.policyRepo.save(entity);

    this.auditLog.record({
      event_kind: 'server_backup_policy_create',
      actor: caller.actor,
      trigger: 'manual',
      success: true,
      detail: {
        policy_id: entity.id,
        name: entity.name,
        target_mode: entity.targetMode,
        instance_ids: entity.instanceIds,
      },
    });

    return this.backups.mapPolicyToDto(entity, false);
  }

  async updatePolicy(
    id: string,
    body: Record<string, unknown>,
    caller: PolicyCallerContext,
  ): Promise<ServerBackupPolicyDto> {
    const existing = await this.policyRepo.findOneBy({ id });
    if (!existing) throw new NotFoundException('policy_not_found');
    if (!this.canCallerMutatePolicy(existing, caller)) {
      throw new ForbiddenException('policy_forbidden');
    }

    const parsed = this.validateAndNormalizePolicyInput(body, caller, existing);
    Object.assign(existing, parsed);
    existing.nextRunAt = this.computeNextRunIso(existing, new Date());
    await this.policyRepo.save(existing);

    this.auditLog.record({
      event_kind: 'server_backup_policy_update',
      actor: caller.actor,
      trigger: 'manual',
      success: true,
      detail: {
        policy_id: existing.id,
        name: existing.name,
        enabled: existing.enabled,
        target_mode: existing.targetMode,
      },
    });

    return this.backups.mapPolicyToDto(existing, false);
  }

  async deletePolicy(id: string, caller: PolicyCallerContext): Promise<void> {
    const existing = await this.policyRepo.findOneBy({ id });
    if (!existing) throw new NotFoundException('policy_not_found');
    if (!this.canCallerMutatePolicy(existing, caller)) {
      throw new ForbiddenException('policy_forbidden');
    }

    await this.policyRepo.delete(existing.id);

    this.auditLog.record({
      event_kind: 'server_backup_policy_delete',
      actor: caller.actor,
      trigger: 'manual',
      success: true,
      detail: { policy_id: existing.id, name: existing.name },
    });
  }

  async runPolicyNow(
    id: string,
    caller: PolicyCallerContext,
  ): Promise<{
    policy: ServerBackupPolicyDto;
    results: RunInstanceBackupResult[];
  }> {
    const existing = await this.policyRepo.findOneBy({ id });
    if (!existing) throw new NotFoundException('policy_not_found');
    if (!caller.isAdmin && !this.canCallerMutatePolicy(existing, caller)) {
      throw new ForbiddenException('policy_forbidden');
    }

    const results = await this.executePolicy(existing, 'manual', caller.actor);
    const refreshed = (await this.policyRepo.findOneBy({ id })) ?? existing;
    return {
      policy: this.backups.mapPolicyToDto(
        refreshed,
        !this.canCallerMutatePolicy(refreshed, caller),
      ),
      results,
    };
  }

  async onServerGracefulStop(instanceId: string): Promise<void> {
    if (this.destroyed || this.backups.isRestoringInstance(instanceId)) return;
    try {
      const policies = await this.findMatchingEventPolicies(
        instanceId,
        'on_stop',
      );
      if (policies.length === 0) return;

      const merged = this.mergeEventPolicyOptions(policies);
      await this.backups.runInstanceBackup({
        instanceId,
        triggerType: 'on_stop',
        policyId: merged.policyId,
        includeSave: merged.includeSave,
        includeModConfig: merged.includeModConfig,
        modBackupMode: merged.modBackupMode,
        includeServerConfig: merged.includeServerConfig,
        sourceSaveMode: merged.sourceSaveMode,
        skipIfUnchanged: merged.skipIfUnchanged,
        snapshotConfigsWhenSaveUnchanged:
          merged.snapshotConfigsWhenSaveUnchanged,
        actor: 'System: Stop Hook',
        ...(merged.storageTargetIds.length > 0
          ? { storageTargetIds: merged.storageTargetIds }
          : {}),
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.warn(
        `onServerGracefulStop backup failed (${instanceId}): ${msg}`,
      );
    }
  }

  async onBeforeMaintenance(instanceId: string, actor: string): Promise<void> {
    if (this.destroyed || !instanceId) return;
    try {
      const policies = await this.findMatchingEventPolicies(
        instanceId,
        'pre_maintenance',
      );
      if (policies.length === 0) return;

      const merged = this.mergeEventPolicyOptions(policies);
      await this.backups.runInstanceBackup({
        instanceId,
        triggerType: 'pre_maintenance',
        policyId: merged.policyId,
        includeSave: merged.includeSave,
        includeModConfig: merged.includeModConfig,
        modBackupMode: merged.modBackupMode,
        includeServerConfig: merged.includeServerConfig,
        sourceSaveMode: merged.sourceSaveMode,
        skipIfUnchanged: merged.skipIfUnchanged,
        snapshotConfigsWhenSaveUnchanged:
          merged.snapshotConfigsWhenSaveUnchanged,
        actor: actor || 'System: Maintenance',
        ...(merged.storageTargetIds.length > 0
          ? { storageTargetIds: merged.storageTargetIds }
          : {}),
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.warn(
        `onBeforeMaintenance backup failed (${instanceId}): ${msg}`,
      );
    }
  }

  async onInstanceRemoved(
    instanceId: string,
    deleteBackups: boolean,
  ): Promise<void> {
    const policies = await this.policyRepo.find();
    const toSave: ServerBackupPolicy[] = [];

    for (const pol of policies) {
      if (pol.targetMode === 'panel') continue;
      let touched = false;
      if (
        Array.isArray(pol.instanceIds) &&
        pol.instanceIds.includes(instanceId)
      ) {
        pol.instanceIds = pol.instanceIds.filter((x) => x !== instanceId);
        if (pol.targetMode === 'selected' && pol.instanceIds.length === 0) {
          pol.enabled = false;
          pol.nextRunAt = null;
        }
        touched = true;
      }
      if (
        Array.isArray(pol.excludeInstanceIds) &&
        pol.excludeInstanceIds.includes(instanceId)
      ) {
        pol.excludeInstanceIds = pol.excludeInstanceIds.filter(
          (x) => x !== instanceId,
        );
        touched = true;
      }
      if (touched) toSave.push(pol);
    }

    if (toSave.length > 0) {
      await this.policyRepo.save(toSave);
    }

    if (deleteBackups) {
      await this.backups.purgeInstanceBackups(instanceId);
    }
  }

  private async schedulerTick(): Promise<void> {
    if (this.destroyed || this.tickRunning) return;
    this.tickRunning = true;
    try {
      const policies = await this.policyRepo.find({ where: { enabled: true } });
      const now = new Date();
      const nowMs = now.getTime();

      for (const pol of policies) {
        if (this.destroyed) break;
        if (pol.scheduleType === 'events_only') continue;

        if (pol.scheduleType === 'interval') {
          const intervalMs =
            Math.max(5, Number(pol.intervalMinutes || 60)) * 60_000;
          const lastMs = pol.lastRunAt ? new Date(pol.lastRunAt).getTime() : 0;
          if (nowMs >= lastMs + intervalMs) {
            await this.executePolicy(pol, 'scheduled', 'System: Scheduler');
          }
          continue;
        }

        if (pol.scheduleType === 'daily_schedule') {
          const parsedHhmm = parseHhmm(pol.timeHhmm || '04:00');
          if (!parsedHhmm) continue;
          const tz =
            pol.timezone && validateIanaZone(pol.timezone)
              ? pol.timezone
              : undefined;
          const parts = zonedParts(now, tz);
          const days =
            Array.isArray(pol.weekdays) && pol.weekdays.length > 0
              ? pol.weekdays
              : [0, 1, 2, 3, 4, 5, 6];

          if (
            days.includes(parts.weekdayMon0) &&
            parts.hour === parsedHhmm[0] &&
            parts.minute === parsedHhmm[1]
          ) {
            const pad = (n: number) => String(n).padStart(2, '0');
            const fireKey = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parsedHhmm[0])}:${pad(parsedHhmm[1])}@${tz || 'local'}`;
            if (pol.lastFireKey !== fireKey) {
              pol.lastFireKey = fireKey;
              await this.executePolicy(pol, 'scheduled', 'System: Scheduler');
            }
          }
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.error(`Backup scheduler tick error: ${msg}`);
    } finally {
      this.tickRunning = false;
    }
  }

  private async executePolicy(
    pol: ServerBackupPolicy,
    triggerType: ServerBackupTriggerType,
    actor: string,
  ): Promise<RunInstanceBackupResult[]> {
    if (pol.targetMode === 'panel') {
      return this.executePanelPolicy(pol, triggerType);
    }

    const targetIds = this.resolvePolicyTargetInstanceIds(pol);
    const results: RunInstanceBackupResult[] = [];
    let backedUpCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const errors: {
      instanceId: string;
      instanceName: string;
      error: string;
    }[] = [];

    for (const instanceId of targetIds) {
      if (this.destroyed) break;
      if (
        triggerType === 'scheduled' &&
        pol.onlyWhenRunning &&
        !this.runtime.isRunning(instanceId)
      ) {
        skippedCount += 1;
        continue;
      }

      const res = await this.backups.runInstanceBackup({
        instanceId,
        triggerType,
        policyId: pol.id,
        includeSave: pol.includeSave,
        includeModConfig: pol.includeModConfig,
        modBackupMode:
          pol.modBackupMode === 'full_folder' ? 'full_folder' : 'config_only',
        includeServerConfig: pol.includeServerConfig,
        sourceSaveMode: pol.sourceSaveMode,
        skipIfUnchanged: pol.skipIfUnchanged,
        snapshotConfigsWhenSaveUnchanged: pol.snapshotConfigsWhenSaveUnchanged,
        actor,
        ...(Array.isArray(pol.storageTargetIds) &&
        pol.storageTargetIds.length > 0
          ? { storageTargetIds: pol.storageTargetIds }
          : {}),
      });
      results.push(res);

      if (res.status === 'backed_up') backedUpCount += 1;
      else if (res.status === 'skipped_unchanged') skippedCount += 1;
      else {
        failedCount += 1;
        errors.push({
          instanceId: res.instanceId,
          instanceName: res.instanceName,
          error: res.error || 'backup_failed',
        });
      }
    }

    const finishedNow = new Date();
    const summary: PolicyLastRunSummary = {
      ranAt: finishedNow.toISOString(),
      backedUpCount,
      skippedCount,
      failedCount,
      errors: errors.length > 0 ? errors : undefined,
    };

    pol.lastRunAt = finishedNow.toISOString();
    pol.nextRunAt = this.computeNextRunIso(pol, finishedNow);
    pol.lastSummaryJson = JSON.stringify(summary);
    await this.policyRepo.save(pol);

    return results;
  }

  private async executePanelPolicy(
    pol: ServerBackupPolicy,
    triggerType: ServerBackupTriggerType,
  ): Promise<RunInstanceBackupResult[]> {
    const results: RunInstanceBackupResult[] = [];
    let backedUpCount = 0;
    let failedCount = 0;
    const errors: {
      instanceId: string;
      instanceName: string;
      error: string;
    }[] = [];

    try {
      const entry = await this.panelBackups.createBackup({
        includeMetrics: Boolean(pol.panelIncludeMetrics),
        includeLogs: Boolean(pol.panelIncludeLogs),
        type: triggerType === 'manual' ? 'manual' : 'auto',
        skipPruneHook: true,
      });
      if (
        this.cloudBackups &&
        Array.isArray(pol.storageTargetIds) &&
        pol.storageTargetIds.length > 0
      ) {
        await this.cloudBackups.enqueuePanelBackup(entry, pol.storageTargetIds);
      }
      await this.prunePanelBackups();
      backedUpCount = 1;
      results.push({
        instanceId: 'panel',
        instanceName: 'FCC Panel',
        status: 'backed_up',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.error(`Panel backup policy "${pol.name}" failed: ${msg}`);
      failedCount = 1;
      errors.push({
        instanceId: 'panel',
        instanceName: 'FCC Panel',
        error: msg,
      });
      results.push({
        instanceId: 'panel',
        instanceName: 'FCC Panel',
        status: 'failed',
        error: msg,
      });
    }

    const finishedNow = new Date();
    const summary: PolicyLastRunSummary = {
      ranAt: finishedNow.toISOString(),
      backedUpCount,
      skippedCount: 0,
      failedCount,
      errors: errors.length > 0 ? errors : undefined,
    };
    pol.lastRunAt = finishedNow.toISOString();
    pol.nextRunAt = this.computeNextRunIso(pol, finishedNow);
    pol.lastSummaryJson = JSON.stringify(summary);
    await this.policyRepo.save(pol);

    return results;
  }

  async prunePanelBackups(): Promise<void> {
    const panelPolicies = (
      await this.policyRepo.find({ where: { enabled: true } })
    ).filter((p) => p.targetMode === 'panel');
    if (panelPolicies.length === 0) return;

    const limits = resolveSoftestRetentionLimits(panelPolicies);
    const all = await this.panelBackups.listBackups();
    if (all.length === 0) return;

    const toDeleteIds = computeRecordIdsToPrune(
      all.map((b) => ({
        id: b.id,
        pinned: Boolean(b.pinned),
        sections: ['save' as const],
        totalSizeBytes: Number(b.sizeBytes || 0),
        createdAtMs: new Date(b.createdAt).getTime() || 0,
      })),
      limits,
    );

    for (const id of toDeleteIds) {
      try {
        this.panelBackups.deleteBackup(id);
      } catch {
        /* ignore delete errors */
      }
    }
  }

  private resolvePolicyTargetInstanceIds(pol: ServerBackupPolicy): string[] {
    const allItems = this.instances.list().items;
    const existingSet = new Set(allItems.map((i) => i.id));
    if (pol.targetMode === 'all') {
      const excl = new Set(pol.excludeInstanceIds || []);
      return allItems.map((i) => i.id).filter((id) => !excl.has(id));
    }
    if (pol.targetMode === 'panel') return [];
    return (pol.instanceIds || []).filter((id) => existingSet.has(id));
  }

  private async findMatchingEventPolicies(
    instanceId: string,
    event: 'on_stop' | 'pre_maintenance',
  ): Promise<ServerBackupPolicy[]> {
    const enabled = await this.policyRepo.find({ where: { enabled: true } });
    const matching = enabled.filter((p) => {
      if (p.targetMode === 'panel') return false;
      const flagOk =
        event === 'on_stop'
          ? p.triggerOnServerStop
          : p.triggerBeforeMaintenance;
      if (!flagOk) return false;
      if (p.targetMode === 'all') {
        return !(p.excludeInstanceIds || []).includes(instanceId);
      }
      return (p.instanceIds || []).includes(instanceId);
    });

    const specific = matching.filter((p) => p.targetMode === 'selected');
    return specific.length > 0 ? specific : matching;
  }

  private mergeEventPolicyOptions(policies: ServerBackupPolicy[]): {
    policyId: string | null;
    includeSave: boolean;
    includeModConfig: boolean;
    modBackupMode: ModBackupMode;
    includeServerConfig: boolean;
    sourceSaveMode: SourceSaveMode;
    skipIfUnchanged: boolean;
    snapshotConfigsWhenSaveUnchanged: boolean;
    storageTargetIds: string[];
  } {
    const first = policies[0];
    const storageTargetIds = Array.from(
      new Set(
        policies.flatMap((p) =>
          Array.isArray(p.storageTargetIds) ? p.storageTargetIds : [],
        ),
      ),
    );
    return {
      policyId: first.id,
      includeSave: policies.some((p) => p.includeSave),
      includeModConfig: policies.some((p) => p.includeModConfig),
      modBackupMode: policies.some(
        (p) => p.includeModConfig && p.modBackupMode === 'full_folder',
      )
        ? 'full_folder'
        : 'config_only',
      includeServerConfig: policies.some((p) => p.includeServerConfig),
      sourceSaveMode: first.sourceSaveMode || 'active_or_latest',
      skipIfUnchanged: policies.every((p) => p.skipIfUnchanged),
      snapshotConfigsWhenSaveUnchanged: policies.some(
        (p) => p.snapshotConfigsWhenSaveUnchanged,
      ),
      storageTargetIds,
    };
  }

  private canCallerMutatePolicy(
    pol: ServerBackupPolicy,
    caller: PolicyCallerContext,
  ): boolean {
    if (caller.isAdmin) return true;
    if (
      pol.ownerScope === 'global_admin' ||
      pol.targetMode === 'all' ||
      pol.targetMode === 'panel'
    ) {
      return false;
    }
    if (caller.allowedInstanceIds.includes('*')) return true;
    const allowedSet = new Set(caller.allowedInstanceIds);
    return (
      Array.isArray(pol.instanceIds) &&
      pol.instanceIds.length > 0 &&
      pol.instanceIds.every((id) => allowedSet.has(id))
    );
  }

  private validateAndNormalizePolicyInput(
    body: Record<string, unknown>,
    caller: PolicyCallerContext,
    existing?: ServerBackupPolicy,
  ): Omit<
    ServerBackupPolicy,
    | 'id'
    | 'ownerScope'
    | 'createdByUsername'
    | 'lastRunAt'
    | 'nextRunAt'
    | 'lastSummaryJson'
    | 'lastFireKey'
    | 'createdAt'
    | 'updatedAt'
  > {
    const bool = (v: unknown, def: boolean): boolean =>
      v === undefined ? def : Boolean(v);
    const intOr = (
      v: unknown,
      def: number,
      min: number,
      max: number,
    ): number => {
      if (v === undefined) return def;
      const n = typeof v === 'number' ? v : parseInt(safeTrim(v), 10);
      if (!Number.isFinite(n)) return def;
      return Math.max(min, Math.min(max, Math.floor(n)));
    };
    const nullablePositiveInt = (
      v: unknown,
      def: number | null,
      max: number,
    ): number | null => {
      if (v === undefined) return def;
      if (v === null || v === '' || v === 0 || v === '0') return null;
      const n = typeof v === 'number' ? v : parseInt(safeTrim(v), 10);
      if (!Number.isFinite(n) || n <= 0) return null;
      return Math.min(max, Math.floor(n));
    };

    const name = safeTrim(body.name ?? existing?.name).slice(0, 100);
    if (!name) throw new BadRequestException('policy_name_required');

    const rawTarget = safeTrim(
      body.targetMode ?? existing?.targetMode ?? 'all',
    );
    const targetMode: ServerBackupTargetMode =
      rawTarget === 'selected'
        ? 'selected'
        : rawTarget === 'panel'
          ? 'panel'
          : 'all';

    if (!caller.isAdmin && (targetMode === 'all' || targetMode === 'panel')) {
      throw new ForbiddenException('admin_required_for_global_policy');
    }

    const strArr = (v: unknown, fallback: string[]): string[] => {
      if (!Array.isArray(v)) return fallback;
      return Array.from(
        new Set(
          (v as unknown[])
            .map((x) => safeTrim(x))
            .filter((s) => Boolean(s) && s !== '*'),
        ),
      );
    };

    const instanceIds =
      targetMode === 'all'
        ? ['*']
        : targetMode === 'panel'
          ? []
          : strArr(body.instanceIds, existing?.instanceIds ?? []);

    if (targetMode === 'selected' && instanceIds.length === 0) {
      throw new BadRequestException('policy_instances_required');
    }

    if (
      targetMode === 'selected' &&
      !caller.isAdmin &&
      !caller.allowedInstanceIds.includes('*')
    ) {
      const allowedSet = new Set(caller.allowedInstanceIds);
      if (instanceIds.some((id) => !allowedSet.has(id))) {
        throw new ForbiddenException('forbidden_instance');
      }
    }

    const excludeInstanceIds =
      targetMode === 'all'
        ? strArr(body.excludeInstanceIds, existing?.excludeInstanceIds ?? [])
        : [];

    const isPanel = targetMode === 'panel';
    const includeSave = isPanel
      ? false
      : bool(body.includeSave, existing?.includeSave ?? true);
    const includeModConfig = isPanel
      ? false
      : bool(body.includeModConfig, existing?.includeModConfig ?? true);
    const rawModMode = safeTrim(
      body.modBackupMode ?? existing?.modBackupMode ?? 'config_only',
    );
    const modBackupMode: ModBackupMode =
      !isPanel && rawModMode === 'full_folder' ? 'full_folder' : 'config_only';
    const includeServerConfig = isPanel
      ? false
      : bool(body.includeServerConfig, existing?.includeServerConfig ?? true);

    if (!isPanel && !includeSave && !includeModConfig && !includeServerConfig) {
      throw new BadRequestException('policy_no_sections_selected');
    }

    const panelIncludeMetrics = isPanel
      ? bool(body.panelIncludeMetrics, existing?.panelIncludeMetrics ?? false)
      : false;
    const panelIncludeLogs = isPanel
      ? bool(body.panelIncludeLogs, existing?.panelIncludeLogs ?? false)
      : false;

    const rawSched = safeTrim(
      body.scheduleType ?? existing?.scheduleType ?? 'interval',
    );
    const scheduleType: ServerBackupScheduleType =
      rawSched === 'daily_schedule'
        ? 'daily_schedule'
        : !isPanel && rawSched === 'events_only'
          ? 'events_only'
          : 'interval';

    const intervalMinutes = intOr(
      body.intervalMinutes,
      existing?.intervalMinutes ?? (isPanel ? 1440 : 60),
      5,
      10080,
    );

    const timeHhmm = safeTrim(body.timeHhmm ?? existing?.timeHhmm ?? '04:00');
    if (scheduleType === 'daily_schedule' && !parseHhmm(timeHhmm)) {
      throw new BadRequestException('invalid_time_hhmm');
    }

    const weekdaysRaw = Array.isArray(body.weekdays)
      ? (body.weekdays as unknown[])
          .map((d) => Number(d))
          .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      : (existing?.weekdays ?? [0, 1, 2, 3, 4, 5, 6]);
    const weekdays =
      weekdaysRaw.length > 0
        ? Array.from(new Set(weekdaysRaw)).sort((a, b) => a - b)
        : [0, 1, 2, 3, 4, 5, 6];

    const tzRaw =
      body.timezone !== undefined
        ? safeTrim(body.timezone)
        : safeTrim(existing?.timezone);
    if (tzRaw && !validateIanaZone(tzRaw)) {
      throw new BadRequestException('invalid_timezone');
    }
    const timezone = tzRaw || null;

    const rawSaveMode = safeTrim(
      body.sourceSaveMode ?? existing?.sourceSaveMode ?? 'active_or_latest',
    );
    const sourceSaveMode: SourceSaveMode =
      rawSaveMode === 'latest_only' || rawSaveMode === 'launch_save_only'
        ? rawSaveMode
        : 'active_or_latest';

    return {
      name,
      enabled: bool(body.enabled, existing?.enabled ?? true),
      targetMode,
      instanceIds,
      excludeInstanceIds,
      includeSave,
      includeModConfig,
      modBackupMode,
      includeServerConfig,
      panelIncludeMetrics,
      panelIncludeLogs,
      scheduleType,
      intervalMinutes,
      timeHhmm,
      weekdays,
      timezone,
      triggerOnServerStop: isPanel
        ? false
        : bool(body.triggerOnServerStop, existing?.triggerOnServerStop ?? true),
      triggerBeforeMaintenance: isPanel
        ? false
        : bool(
            body.triggerBeforeMaintenance,
            existing?.triggerBeforeMaintenance ?? true,
          ),
      onlyWhenRunning: isPanel
        ? false
        : bool(body.onlyWhenRunning, existing?.onlyWhenRunning ?? false),
      sourceSaveMode,
      skipIfUnchanged: isPanel
        ? false
        : bool(body.skipIfUnchanged, existing?.skipIfUnchanged ?? true),
      snapshotConfigsWhenSaveUnchanged: isPanel
        ? false
        : bool(
            body.snapshotConfigsWhenSaveUnchanged,
            existing?.snapshotConfigsWhenSaveUnchanged ?? true,
          ),
      maxCountPerServer: intOr(
        body.maxCountPerServer,
        existing?.maxCountPerServer ?? (isPanel ? 5 : 15),
        0,
        500,
      ),
      maxAgeDays: nullablePositiveInt(
        body.maxAgeDays,
        existing?.maxAgeDays ?? null,
        3650,
      ),
      maxTotalSizeMbPerServer: nullablePositiveInt(
        body.maxTotalSizeMbPerServer,
        existing?.maxTotalSizeMbPerServer ?? null,
        1048576,
      ),
      storageTargetIds: strArr(
        body.storageTargetIds,
        existing?.storageTargetIds ?? [],
      ),
    };
  }

  private computeNextRunIso(
    pol: ServerBackupPolicy,
    now = new Date(),
  ): string | null {
    if (!pol.enabled || pol.scheduleType === 'events_only') return null;

    if (pol.scheduleType === 'interval') {
      const intervalMs =
        Math.max(5, Number(pol.intervalMinutes || 60)) * 60_000;
      const baseMs = pol.lastRunAt
        ? new Date(pol.lastRunAt).getTime()
        : now.getTime();
      const targetMs = Math.max(now.getTime(), baseMs + intervalMs);
      return new Date(targetMs).toISOString();
    }

    if (pol.scheduleType === 'daily_schedule') {
      const tz =
        pol.timezone && validateIanaZone(pol.timezone) ? pol.timezone : '';
      const nextMs = nextFireUtcMsForSchedule(
        {
          timeHhmm: pol.timeHhmm || '04:00',
          weekdays:
            Array.isArray(pol.weekdays) && pol.weekdays.length > 0
              ? pol.weekdays
              : [0, 1, 2, 3, 4, 5, 6],
        },
        tz,
        new Date(now.getTime() + 60_000),
      );
      return nextMs !== null ? new Date(nextMs).toISOString() : null;
    }

    return null;
  }

  private async refreshAllNextRuns(): Promise<void> {
    const all = await this.policyRepo.find();
    let changed = false;
    const now = new Date();
    for (const pol of all) {
      const computed = this.computeNextRunIso(pol, now);
      if (pol.nextRunAt !== computed) {
        pol.nextRunAt = computed;
        changed = true;
      }
    }
    if (changed) {
      await this.policyRepo.save(all);
    }
  }
}
