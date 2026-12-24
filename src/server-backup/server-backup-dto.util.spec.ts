import { BadRequestException } from '@nestjs/common';
import { join } from 'path';
import type { ServerBackupPolicy } from './server-backup-policy.entity';
import type { ServerBackupRecord } from './server-backup-record.entity';
import {
  filterAndSummarizeBackupRecords,
  mapBackupPolicyToDto,
  mapBackupRecordToDto,
  resolveInstanceVaultDir,
} from './server-backup-dto.util';

function makeRecord(
  overrides: Partial<ServerBackupRecord> = {},
): ServerBackupRecord {
  return {
    id: 'rec-1',
    sourceInstanceId: 'srv-a',
    sourceServerName: 'Stored Alpha',
    policyId: null,
    triggerType: 'manual',
    displayName: 'Alpha Backup',
    sections: ['save', 'server_config'],
    originalSaveName: 'world.zip',
    saveFileName: '2026__world__rec-1.zip',
    configFileName: '2026__world__rec-1.configs.zip',
    modsFileName: null,
    metaFileName: '2026__world__rec-1.meta.json',
    saveSizeBytes: 1000,
    configSizeBytes: 200,
    modsSizeBytes: 0,
    totalSizeBytes: 1200,
    saveSha256: 'abc',
    configSha256: 'def',
    modsSha256: null,
    sourceSaveMtimeMs: 12345,
    pinned: false,
    pinNote: '',
    factorioVersion: '2.0.28',
    baseMod: 'base 2.0.28',
    modsCount: 2,
    modsSummaryJson: '[]',
    createdAt: new Date('2026-01-01T12:00:00.000Z'),
    ...overrides,
  };
}

function makePolicy(
  overrides: Partial<ServerBackupPolicy> = {},
): ServerBackupPolicy {
  return {
    id: 'pol-1',
    name: 'Nightly',
    enabled: true,
    ownerScope: 'global_admin',
    createdByUsername: 'admin',
    targetMode: 'all',
    instanceIds: [],
    excludeInstanceIds: [],
    includeSave: true,
    includeModConfig: true,
    modBackupMode: 'config_only',
    includeServerConfig: true,
    panelIncludeMetrics: false,
    panelIncludeLogs: false,
    scheduleType: 'daily',
    intervalMinutes: 60,
    timeHhmm: '04:00',
    weekdays: [1, 2, 3],
    timezone: 'UTC',
    triggerOnServerStop: false,
    triggerBeforeMaintenance: false,
    onlyWhenRunning: false,
    sourceSaveMode: 'active_or_latest',
    skipIfUnchanged: true,
    snapshotConfigsWhenSaveUnchanged: true,
    maxCountPerServer: 15,
    maxAgeDays: 14,
    maxTotalSizeMbPerServer: 512,
    lastRunAt: null,
    nextRunAt: null,
    lastSummaryJson: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    ...overrides,
  } as ServerBackupPolicy;
}

describe('server-backup-dto.util', () => {
  describe('resolveInstanceVaultDir', () => {
    it('returns sanitized vault path for valid instance IDs', () => {
      expect(resolveInstanceVaultDir('/vault', 'srv_a-1')).toBe(
        join('/vault', 'srv_a-1'),
      );
      expect(resolveInstanceVaultDir('/vault', '../srv-2/')).toBe(
        join('/vault', 'srv-2'),
      );
    });

    it('throws BadRequestException for empty or symbol-only IDs', () => {
      expect(() => resolveInstanceVaultDir('/vault', '   ')).toThrow(
        BadRequestException,
      );
      expect(() => resolveInstanceVaultDir('/vault', '../..')).toThrow(
        BadRequestException,
      );
    });
  });

  describe('mapBackupRecordToDto', () => {
    it('uses live instance name when instance exists', () => {
      const dto = mapBackupRecordToDto(makeRecord(), { name: 'Live Alpha' });
      expect(dto.sourceServerName).toBe('Live Alpha');
      expect(dto.sourceServerExists).toBe(true);
      expect(dto.createdAt).toBe('2026-01-01T12:00:00.000Z');
    });

    it('falls back to stored name when instance no longer exists', () => {
      const dto = mapBackupRecordToDto(makeRecord(), null);
      expect(dto.sourceServerName).toBe('Stored Alpha');
      expect(dto.sourceServerExists).toBe(false);
    });
  });

  describe('mapBackupPolicyToDto', () => {
    it('parses valid lastSummaryJson and preserves full_folder mode', () => {
      const summary = {
        at: '2026-01-01T04:00:00.000Z',
        ok: true,
        backedUp: 1,
        skipped: 0,
        failed: 0,
        results: [],
      };
      const dto = mapBackupPolicyToDto(
        makePolicy({
          modBackupMode: 'full_folder',
          lastSummaryJson: JSON.stringify(summary),
        }),
        true,
      );
      expect(dto.modBackupMode).toBe('full_folder');
      expect(dto.readOnlyForCaller).toBe(true);
      expect(dto.lastSummary).toEqual(summary);
    });

    it('returns null lastSummary for malformed JSON and defaults modBackupMode to config_only', () => {
      const dto = mapBackupPolicyToDto(
        makePolicy({
          modBackupMode: 'unexpected' as unknown as 'config_only',
          lastSummaryJson: '{bad-json',
        }),
      );
      expect(dto.modBackupMode).toBe('config_only');
      expect(dto.lastSummary).toBeNull();
    });
  });

  describe('filterAndSummarizeBackupRecords', () => {
    const records = [
      makeRecord({
        id: 'r1',
        sourceInstanceId: 'srv-a',
        displayName: 'Before Gleba',
        totalSizeBytes: 100,
        pinned: true,
        triggerType: 'manual',
        sections: ['save', 'mod_config'],
      }),
      makeRecord({
        id: 'r2',
        sourceInstanceId: 'srv-a',
        displayName: 'Nightly Run',
        totalSizeBytes: 250,
        pinned: false,
        triggerType: 'scheduled',
        sections: ['save'],
      }),
      makeRecord({
        id: 'r3',
        sourceInstanceId: 'srv-b',
        sourceServerName: 'Beta',
        displayName: 'Beta Snapshot',
        totalSizeBytes: 500,
        pinned: true,
        triggerType: 'manual',
        sections: ['server_config'],
      }),
    ];
    const lookup = (id: string) =>
      id === 'srv-a' ? { name: 'Alpha Live' } : undefined;

    it('scopes totals and items to allowedInstanceIds', () => {
      const res = filterAndSummarizeBackupRecords(records, lookup, {
        allowedInstanceIds: ['srv-a'],
      });
      expect(res.totalVaultBytes).toBe(350);
      expect(res.pinnedCount).toBe(1);
      expect(res.items.map((i) => i.id)).toEqual(['r1', 'r2']);
    });

    it('allows all records for wildcard scope and applies filters', () => {
      const res = filterAndSummarizeBackupRecords(records, lookup, {
        allowedInstanceIds: ['*'],
        pinnedOnly: true,
        triggerType: 'manual',
        section: 'mod_config',
        search: 'gleba',
      });
      expect(res.totalVaultBytes).toBe(850);
      expect(res.pinnedCount).toBe(2);
      expect(res.items.map((i) => i.id)).toEqual(['r1']);
      expect(res.items[0]?.sourceServerName).toBe('Alpha Live');
    });
  });
});
