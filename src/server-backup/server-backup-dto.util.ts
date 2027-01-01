import { BadRequestException } from '@nestjs/common';
import { join } from 'path';
import { safeTrim } from '../common/trim.util';
import type { ServerBackupPolicy } from './server-backup-policy.entity';
import type { ServerBackupRecord } from './server-backup-record.entity';
import type { BackupCloudReplicaSummaryDto } from '../cloud-backup/cloud-backup.types';
import type {
  PolicyLastRunSummary,
  ServerBackupPolicyDto,
  ServerBackupRecordDto,
  ServerBackupSection,
} from './server-backup.types';

export interface ListBackupRecordsFilter {
  allowedInstanceIds?: string[] | null;
  instanceId?: string;
  pinnedOnly?: boolean;
  triggerType?: string;
  section?: ServerBackupSection;
  search?: string;
}

export function resolveInstanceVaultDir(
  saveBackupsDir: string,
  instanceId: string,
): string {
  const clean = safeTrim(instanceId).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean) throw new BadRequestException('invalid_instance_id');
  return join(saveBackupsDir, clean);
}

export function mapBackupRecordToDto(
  rec: ServerBackupRecord,
  sourceInst?: { name?: string } | null,
  cloudReplicas?: BackupCloudReplicaSummaryDto[],
): ServerBackupRecordDto {
  return {
    id: rec.id,
    sourceInstanceId: rec.sourceInstanceId,
    sourceServerName:
      sourceInst?.name || rec.sourceServerName || rec.sourceInstanceId,
    sourceServerExists: Boolean(sourceInst),
    policyId: rec.policyId,
    triggerType: rec.triggerType,
    displayName: rec.displayName,
    sections: Array.isArray(rec.sections) ? rec.sections : [],
    originalSaveName: rec.originalSaveName,
    saveFileName: rec.saveFileName,
    configFileName: rec.configFileName,
    modsFileName: rec.modsFileName ?? null,
    saveSizeBytes: Number(rec.saveSizeBytes || 0),
    configSizeBytes: Number(rec.configSizeBytes || 0),
    modsSizeBytes: Number(rec.modsSizeBytes || 0),
    totalSizeBytes: Number(rec.totalSizeBytes || 0),
    saveSha256: rec.saveSha256,
    configSha256: rec.configSha256,
    modsSha256: rec.modsSha256 ?? null,
    pinned: Boolean(rec.pinned),
    pinNote: rec.pinNote || '',
    factorioVersion: rec.factorioVersion,
    baseMod: rec.baseMod,
    modsCount: Number(rec.modsCount || 0),
    hasLocalFiles: rec.hasLocalFiles !== false,
    ...(cloudReplicas ? { cloudReplicas } : {}),
    createdAt:
      rec.createdAt instanceof Date
        ? rec.createdAt.toISOString()
        : String(rec.createdAt || ''),
  };
}

export function mapBackupPolicyToDto(
  pol: ServerBackupPolicy,
  readOnlyForCaller = false,
): ServerBackupPolicyDto {
  let lastSummary: PolicyLastRunSummary | null = null;
  if (pol.lastSummaryJson) {
    try {
      lastSummary = JSON.parse(pol.lastSummaryJson) as PolicyLastRunSummary;
    } catch {
      lastSummary = null;
    }
  }
  return {
    id: pol.id,
    name: pol.name,
    enabled: Boolean(pol.enabled),
    ownerScope: pol.ownerScope || 'global_admin',
    createdByUsername: pol.createdByUsername || '',
    readOnlyForCaller,
    targetMode: pol.targetMode,
    instanceIds: Array.isArray(pol.instanceIds) ? pol.instanceIds : [],
    excludeInstanceIds: Array.isArray(pol.excludeInstanceIds)
      ? pol.excludeInstanceIds
      : [],
    includeSave: Boolean(pol.includeSave),
    includeModConfig: Boolean(pol.includeModConfig),
    modBackupMode:
      pol.modBackupMode === 'full_folder' ? 'full_folder' : 'config_only',
    includeServerConfig: Boolean(pol.includeServerConfig),
    panelIncludeMetrics: Boolean(pol.panelIncludeMetrics),
    panelIncludeLogs: Boolean(pol.panelIncludeLogs),
    scheduleType: pol.scheduleType,
    intervalMinutes: Number(pol.intervalMinutes || 60),
    timeHhmm: pol.timeHhmm || '04:00',
    weekdays: Array.isArray(pol.weekdays) ? pol.weekdays : [],
    timezone: pol.timezone ?? null,
    triggerOnServerStop: Boolean(pol.triggerOnServerStop),
    triggerBeforeMaintenance: Boolean(pol.triggerBeforeMaintenance),
    onlyWhenRunning: Boolean(pol.onlyWhenRunning),
    sourceSaveMode: pol.sourceSaveMode || 'active_or_latest',
    skipIfUnchanged: Boolean(pol.skipIfUnchanged),
    snapshotConfigsWhenSaveUnchanged: Boolean(
      pol.snapshotConfigsWhenSaveUnchanged,
    ),
    maxCountPerServer: Number(pol.maxCountPerServer ?? 15),
    maxAgeDays: pol.maxAgeDays !== null ? Number(pol.maxAgeDays) : null,
    maxTotalSizeMbPerServer:
      pol.maxTotalSizeMbPerServer !== null
        ? Number(pol.maxTotalSizeMbPerServer)
        : null,
    storageTargetIds: Array.isArray(pol.storageTargetIds)
      ? pol.storageTargetIds
      : [],
    lastRunAt: pol.lastRunAt,
    nextRunAt: pol.nextRunAt,
    lastSummary,
    createdAt:
      pol.createdAt instanceof Date
        ? pol.createdAt.toISOString()
        : String(pol.createdAt || ''),
    updatedAt:
      pol.updatedAt instanceof Date
        ? pol.updatedAt.toISOString()
        : String(pol.updatedAt || ''),
  };
}

export function filterAndSummarizeBackupRecords(
  all: ServerBackupRecord[],
  getInstanceById: (id: string) => { name?: string } | undefined,
  filters?: ListBackupRecordsFilter,
): {
  items: ServerBackupRecordDto[];
  totalVaultBytes: number;
  pinnedCount: number;
} {
  const allowedSet =
    filters?.allowedInstanceIds && !filters.allowedInstanceIds.includes('*')
      ? new Set(filters.allowedInstanceIds)
      : null;

  const scoped = allowedSet
    ? all.filter((r) => allowedSet.has(r.sourceInstanceId))
    : all;

  let totalVaultBytes = 0;
  let pinnedCount = 0;
  for (const r of scoped) {
    if (r.hasLocalFiles !== false) {
      totalVaultBytes += Number(r.totalSizeBytes || 0);
    }
    if (r.pinned) pinnedCount += 1;
  }

  const q = safeTrim(filters?.search).toLowerCase();
  const instFilter = safeTrim(filters?.instanceId);
  const trigFilter = safeTrim(filters?.triggerType);
  const secFilter = filters?.section;

  const filtered = scoped.filter((r) => {
    if (instFilter && r.sourceInstanceId !== instFilter) return false;
    if (filters?.pinnedOnly && !r.pinned) return false;
    if (trigFilter && trigFilter !== 'all' && r.triggerType !== trigFilter) {
      return false;
    }
    if (secFilter && !(r.sections || []).includes(secFilter)) return false;
    if (q) {
      const dto = mapBackupRecordToDto(r, getInstanceById(r.sourceInstanceId));
      const hay =
        `${dto.displayName} ${dto.sourceServerName} ${dto.originalSaveName ?? ''} ${dto.pinNote} ${dto.factorioVersion ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return {
    items: filtered.map((r) =>
      mapBackupRecordToDto(r, getInstanceById(r.sourceInstanceId)),
    ),
    totalVaultBytes,
    pinnedCount,
  };
}
