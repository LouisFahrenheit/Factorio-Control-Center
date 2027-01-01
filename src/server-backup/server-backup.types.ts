import type { BackupCloudReplicaSummaryDto } from '../cloud-backup/cloud-backup.types';

export type ServerBackupSection =
  | 'save'
  | 'mod_config'
  | 'mods_full'
  | 'server_config';

export type ModBackupMode = 'config_only' | 'full_folder';

export type ServerBackupTriggerType =
  | 'scheduled'
  | 'manual'
  | 'uploaded'
  | 'on_stop'
  | 'pre_maintenance'
  | 'pre_restore';

export type ServerBackupTargetMode = 'all' | 'selected' | 'panel';

export type ServerBackupScheduleType =
  | 'interval'
  | 'daily_schedule'
  | 'events_only';

export type SourceSaveMode =
  | 'active_or_latest'
  | 'latest_only'
  | 'launch_save_only';

export type ServerBackupOwnerScope = 'global_admin' | 'scoped';

export interface ModVersionLockEntry {
  name: string;
  enabled: boolean;
  version: string;
  fileName: string;
}

export interface BackupModsSummaryItem {
  name: string;
  version: string;
  enabled?: boolean;
}

export interface ServerBackupMetaDisk {
  version: 1;
  id: string;
  sourceInstanceId: string;
  sourceServerName: string;
  policyId: string | null;
  triggerType: ServerBackupTriggerType;
  displayName: string;
  sections: ServerBackupSection[];
  originalSaveName: string | null;
  saveFileName: string | null;
  configFileName: string | null;
  modsFileName?: string | null;
  saveSizeBytes: number;
  configSizeBytes: number;
  modsSizeBytes?: number;
  totalSizeBytes: number;
  saveSha256: string | null;
  configSha256: string | null;
  modsSha256?: string | null;
  sourceSaveMtimeMs: number | null;
  pinned: boolean;
  pinNote: string;
  factorioVersion: string | null;
  baseMod: string | null;
  modsCount: number;
  modsSummary: BackupModsSummaryItem[];
  createdAt: string;
}

export interface PolicyLastRunSummary {
  ranAt: string;
  backedUpCount: number;
  skippedCount: number;
  failedCount: number;
  errors?: { instanceId: string; instanceName: string; error: string }[];
}

export interface InstanceBackupCheckState {
  instanceId: string;
  checkedAt: string;
  status: 'backed_up' | 'skipped_unchanged' | 'failed';
  detail?: string;
}

export interface UploadServerBackupFile {
  path: string;
  originalname: string;
}

export interface UploadServerBackupOptions {
  instanceId: string;
  files: UploadServerBackupFile[];
  customLabel?: string;
  pinned?: boolean;
  pinNote?: string;
  actor?: string;
}

export interface RunInstanceBackupOptions {
  instanceId: string;
  triggerType: ServerBackupTriggerType;
  policyId?: string | null;
  includeSave?: boolean;
  includeModConfig?: boolean;
  modBackupMode?: ModBackupMode;
  includeServerConfig?: boolean;
  sourceSaveMode?: SourceSaveMode;
  explicitSaveName?: string;
  skipIfUnchanged?: boolean;
  snapshotConfigsWhenSaveUnchanged?: boolean;
  force?: boolean;
  customLabel?: string;
  actor?: string;
  suppressSuccessNotification?: boolean;
  storageTargetIds?: string[];
}

export interface RunInstanceBackupResult {
  instanceId: string;
  instanceName: string;
  status: 'backed_up' | 'skipped_unchanged' | 'failed';
  reason?: string;
  error?: string;
  record?: ServerBackupRecordDto;
}

export interface ServerBackupRecordDto {
  id: string;
  sourceInstanceId: string;
  sourceServerName: string;
  sourceServerExists: boolean;
  policyId: string | null;
  triggerType: ServerBackupTriggerType;
  displayName: string;
  sections: ServerBackupSection[];
  originalSaveName: string | null;
  saveFileName: string | null;
  configFileName: string | null;
  modsFileName: string | null;
  saveSizeBytes: number;
  configSizeBytes: number;
  modsSizeBytes: number;
  totalSizeBytes: number;
  saveSha256: string | null;
  configSha256: string | null;
  modsSha256: string | null;
  pinned: boolean;
  pinNote: string;
  factorioVersion: string | null;
  baseMod: string | null;
  modsCount: number;
  hasLocalFiles?: boolean;
  cloudReplicas?: BackupCloudReplicaSummaryDto[];
  createdAt: string;
}

export interface ServerBackupPolicyDto {
  id: string;
  name: string;
  enabled: boolean;
  ownerScope: ServerBackupOwnerScope;
  createdByUsername: string;
  readOnlyForCaller: boolean;
  targetMode: ServerBackupTargetMode;
  instanceIds: string[];
  excludeInstanceIds: string[];
  includeSave: boolean;
  includeModConfig: boolean;
  modBackupMode: ModBackupMode;
  includeServerConfig: boolean;
  panelIncludeMetrics: boolean;
  panelIncludeLogs: boolean;
  scheduleType: ServerBackupScheduleType;
  intervalMinutes: number;
  timeHhmm: string;
  weekdays: number[];
  timezone: string | null;
  triggerOnServerStop: boolean;
  triggerBeforeMaintenance: boolean;
  onlyWhenRunning: boolean;
  sourceSaveMode: SourceSaveMode;
  skipIfUnchanged: boolean;
  snapshotConfigsWhenSaveUnchanged: boolean;
  maxCountPerServer: number;
  maxAgeDays: number | null;
  maxTotalSizeMbPerServer: number | null;
  storageTargetIds?: string[];
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastSummary: PolicyLastRunSummary | null;
  createdAt: string;
  updatedAt: string;
}

export type RestorePostAction = 'none' | 'set_launch' | 'restart_server';

export interface ServerBackupRestoreOptions {
  targetInstanceId: string;
  restoreSave: boolean;
  restoreModConfig: boolean;
  restoreServerConfig: boolean;
  targetSaveName?: string;
  overwriteSave?: boolean;
  createPreRestoreBackup?: boolean;
  restoreFullModsFolder?: boolean;
  clearExistingMods?: boolean;
  downloadMissingMods?: boolean;
  preserveTargetIdentity?: boolean;
  postAction?: RestorePostAction;
  actor?: string;
}

export interface ServerBackupInspectModDiff {
  name: string;
  displayName: string;
  backupVersion: string;
  enabled: boolean;
  targetVersions: string[];
  status: 'exact_match' | 'version_mismatch' | 'missing_on_target';
}

export interface ServerBackupInspectResult {
  ok: true;
  backupId: string;
  factorioVersion: string | null;
  targetFactorioVersion: string | null;
  versionCompatible: boolean;
  targetRunning: boolean;
  targetActiveSave: string;
  hasPortalCredentials: boolean;
  configFiles: string[];
  mods: ServerBackupInspectModDiff[];
  missingOrMismatchCount: number;
}
