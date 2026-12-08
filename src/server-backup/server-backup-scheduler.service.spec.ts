jest.mock('archiver', () => jest.fn());

import { ForbiddenException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { ServerBackupSchedulerService } from './server-backup-scheduler.service';
import type { ServerBackupPolicy } from './server-backup-policy.entity';
import type { SystemPreference } from '../config/system-preference.entity';
import type { ServerBackupService } from './server-backup.service';
import type { BackupService } from '../backup/backup.service';
import type { BackupSchedulerService } from '../backup/backup-scheduler.service';
import type { InstancesService } from '../instances/instances.service';
import type { RuntimeService } from '../ops/runtime.service';
import type { MaintenanceService } from '../maintenance/maintenance.service';
import type { AuditLogService } from '../maintenance/audit-log.service';

describe('ServerBackupSchedulerService (unified panel + server policies)', () => {
  let policies: ServerBackupPolicy[];
  let prefs: Map<string, string>;
  let scheduler: ServerBackupSchedulerService;
  let backupsMock: {
    mapPolicyToDto: jest.Mock;
    isRestoringInstance: jest.Mock;
    runInstanceBackup: jest.Mock;
  };
  let panelBackupsMock: {
    registerPruneHook: jest.Mock;
    createBackup: jest.Mock;
    listBackups: jest.Mock;
    deleteBackup: jest.Mock;
  };
  let legacySchedulerMock: {
    getSettings: jest.Mock;
    saveSettings: jest.Mock;
  };

  beforeEach(() => {
    policies = [];
    prefs = new Map();

    const policyRepo = {
      create: jest.fn((d: Partial<ServerBackupPolicy>) => ({
        ...(d as ServerBackupPolicy),
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      save: jest.fn((inp: ServerBackupPolicy | ServerBackupPolicy[]) => {
        const arr = Array.isArray(inp) ? inp : [inp];
        for (const p of arr) {
          const i = policies.findIndex((x) => x.id === p.id);
          if (i >= 0) policies[i] = { ...policies[i], ...p };
          else policies.push({ ...p });
        }
        return Promise.resolve(inp);
      }),
      find: jest.fn((opts?: { where?: Partial<ServerBackupPolicy> }) => {
        let out = [...policies];
        if (opts?.where) {
          for (const [k, v] of Object.entries(opts.where)) {
            out = out.filter(
              (r) => (r as unknown as Record<string, unknown>)[k] === v,
            );
          }
        }
        return Promise.resolve(out);
      }),
      findOneBy: jest.fn((where: Partial<ServerBackupPolicy>) => {
        const found = policies.find((r) =>
          Object.entries(where).every(
            ([k, v]) => (r as unknown as Record<string, unknown>)[k] === v,
          ),
        );
        return Promise.resolve(found ?? null);
      }),
      delete: jest.fn((id: string) => {
        const idx = policies.findIndex((x) => x.id === id);
        if (idx >= 0) policies.splice(idx, 1);
        return Promise.resolve({ affected: 1 });
      }),
    } as unknown as Repository<ServerBackupPolicy>;

    const sysPrefsRepo = {
      findOneBy: jest.fn(({ key }: { key: string }) =>
        Promise.resolve(
          prefs.has(key)
            ? ({ key, value: prefs.get(key) } as SystemPreference)
            : null,
        ),
      ),
      upsert: jest.fn(({ key, value }: { key: string; value: string }) => {
        prefs.set(key, value);
        return Promise.resolve();
      }),
    } as unknown as Repository<SystemPreference>;

    backupsMock = {
      mapPolicyToDto: jest.fn((p: ServerBackupPolicy, ro: boolean = false) => ({
        id: p.id,
        name: p.name,
        enabled: p.enabled,
        targetMode: p.targetMode,
        instanceIds: p.instanceIds,
        excludeInstanceIds: p.excludeInstanceIds,
        panelIncludeMetrics: p.panelIncludeMetrics,
        panelIncludeLogs: p.panelIncludeLogs,
        readOnlyForCaller: ro,
      })),
      isRestoringInstance: jest.fn(() => false),
      runInstanceBackup: jest.fn(() =>
        Promise.resolve({
          instanceId: 'srv-1',
          instanceName: 'S1',
          status: 'backed_up',
        }),
      ),
    };

    panelBackupsMock = {
      registerPruneHook: jest.fn(),
      createBackup: jest.fn(() =>
        Promise.resolve({
          id: 'fcc-backup-auto-new.zip',
          filename: 'fcc-backup-auto-new.zip',
          createdAt: new Date().toISOString(),
          sizeBytes: 1024,
          sections: ['database'],
          fccVersion: '1.3.1',
          type: 'auto',
        }),
      ),
      listBackups: jest.fn(() =>
        Promise.resolve([
          {
            id: 'fcc-backup-auto-new.zip',
            filename: 'fcc-backup-auto-new.zip',
            createdAt: '2026-12-06T12:00:00.000Z',
            sizeBytes: 1024,
            sections: ['database'],
            fccVersion: '1.3.1',
            type: 'auto',
            pinned: false,
          },
          {
            id: 'fcc-backup-manual-pinned.zip',
            filename: 'fcc-backup-manual-pinned.zip',
            createdAt: '2026-12-05T18:00:00.000Z',
            sizeBytes: 1024,
            sections: ['database'],
            fccVersion: '1.3.1',
            type: 'manual',
            pinned: true,
          },
          {
            id: 'fcc-backup-manual-old.zip',
            filename: 'fcc-backup-manual-old.zip',
            createdAt: '2026-12-05T12:00:00.000Z',
            sizeBytes: 1024,
            sections: ['database'],
            fccVersion: '1.3.1',
            type: 'manual',
            pinned: false,
          },
        ]),
      ),
      deleteBackup: jest.fn(),
    };

    legacySchedulerMock = {
      getSettings: jest.fn(() => ({
        enabled: true,
        intervalHours: 12,
        maxCount: 1,
        includeMetrics: true,
        includeLogs: false,
        lastRunAt: '2026-12-06T00:00:00.000Z',
        nextRunAt: '',
      })),
      saveSettings: jest.fn(() => Promise.resolve()),
    };

    const instancesMock = {
      registerRemoveHook: jest.fn(),
      list: jest.fn(() => ({ items: [{ id: 'srv-1', name: 'S1' }] })),
    } as unknown as InstancesService;

    const runtimeMock = {
      registerStopHook: jest.fn(),
      isRunning: jest.fn(() => false),
    } as unknown as RuntimeService;

    const maintMock = {
      registerBeforeUpdateHook: jest.fn(),
    } as unknown as MaintenanceService;

    const auditMock = {
      record: jest.fn(),
    } as unknown as AuditLogService;

    scheduler = new ServerBackupSchedulerService(
      policyRepo,
      sysPrefsRepo,
      backupsMock as unknown as ServerBackupService,
      panelBackupsMock as unknown as BackupService,
      legacySchedulerMock as unknown as BackupSchedulerService,
      instancesMock,
      runtimeMock,
      maintMock,
      auditMock,
    );
  });

  afterEach(() => {
    scheduler.onModuleDestroy();
  });

  it('migrates legacy panel auto-backup into unified policies, hides from engineers, and executes panel backup with pruning', async () => {
    await scheduler.onModuleInit();

    expect(policies).toHaveLength(1);
    expect(policies[0].targetMode).toBe('panel');
    expect(policies[0].intervalMinutes).toBe(720);
    expect(policies[0].panelIncludeMetrics).toBe(true);
    expect(legacySchedulerMock.saveSettings).toHaveBeenCalledWith({
      enabled: false,
    });

    // Engineer cannot see or create panel policies
    const engCaller = {
      username: 'eng1',
      isAdmin: false,
      allowedInstanceIds: ['srv-1'],
      actor: 'User: eng1',
    };
    const engVisible = await scheduler.listPolicies(engCaller);
    expect(engVisible).toHaveLength(0);

    await expect(
      scheduler.createPolicy(
        { name: 'Sneaky Panel', targetMode: 'panel' },
        engCaller,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Admin sees and runs the panel policy, triggering BackupService + pruning excess auto backups
    const adminCaller = {
      username: 'admin',
      isAdmin: true,
      allowedInstanceIds: ['*'],
      actor: 'User: admin',
    };
    const adminVisible = await scheduler.listPolicies(adminCaller);
    expect(adminVisible).toHaveLength(1);

    const runRes = await scheduler.runPolicyNow(policies[0].id, adminCaller);
    expect(runRes.results[0].status).toBe('backed_up');
    expect(panelBackupsMock.createBackup).toHaveBeenCalledWith({
      includeMetrics: true,
      includeLogs: false,
      type: 'manual',
      skipPruneHook: true,
    });
    expect(panelBackupsMock.deleteBackup).toHaveBeenCalledTimes(1);
    expect(panelBackupsMock.deleteBackup).toHaveBeenCalledWith(
      'fcc-backup-manual-old.zip',
    );
    expect(panelBackupsMock.deleteBackup).not.toHaveBeenCalledWith(
      'fcc-backup-manual-pinned.zip',
    );
  });

  it('skips onServerGracefulStop backup when target instance is currently restoring', async () => {
    const adminCaller = {
      username: 'admin',
      isAdmin: true,
      allowedInstanceIds: ['*'],
      actor: 'User: admin',
    };
    await scheduler.createPolicy(
      {
        name: 'Stop Snapshot',
        targetMode: 'all',
        scheduleType: 'events_only',
        runOnServerStop: true,
      },
      adminCaller,
    );

    backupsMock.isRestoringInstance.mockReturnValue(true);
    await scheduler.onServerGracefulStop('srv-1');
    expect(backupsMock.runInstanceBackup).not.toHaveBeenCalled();

    backupsMock.isRestoringInstance.mockReturnValue(false);
    await scheduler.onServerGracefulStop('srv-1');
    expect(backupsMock.runInstanceBackup).toHaveBeenCalledTimes(1);
  });
});
