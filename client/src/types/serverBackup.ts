import type { BackupCloudReplicaSummaryDto } from './cloudBackup';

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

export type RestorePostAction = 'none' | 'set_launch' | 'restart_server';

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

export interface ServerBackupRecord {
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

export interface ServerBackupPolicy {
  id: string;
  name: string;
  enabled: boolean;
  ownerScope: 'global_admin' | 'scoped';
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

export interface ServerBackupPolicyPayload {
  name: string;
  enabled: boolean;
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
}

export interface ServerBackupManualRunPayload {
  instanceIds: string[];
  includeSave: boolean;
  includeModConfig: boolean;
  modBackupMode?: ModBackupMode;
  includeServerConfig: boolean;
  skipIfUnchanged: boolean;
  customLabel?: string;
  storageTargetIds?: string[];
}

export interface ServerBackupUploadPayload {
  instanceId: string;
  files: File[];
  customLabel?: string;
  pinned: boolean;
}

export interface ServerBackupInspectModDiff {
  name: string;
  displayName: string;
  backupVersion: string;
  enabled: boolean;
  targetVersions: string[];
  status: 'exact_match' | 'version_mismatch' | 'missing_on_target';
}

export interface ServerBackupInspectResponse {
  ok: boolean;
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

export interface ServerBackupRestorePayload {
  targetInstanceId: string;
  restoreSave: boolean;
  restoreModConfig: boolean;
  restoreServerConfig: boolean;
  targetSaveName?: string;
  overwriteSave: boolean;
  createPreRestoreBackup: boolean;
  restoreFullModsFolder?: boolean;
  clearExistingMods?: boolean;
  downloadMissingMods: boolean;
  preserveTargetIdentity: boolean;
  postAction: RestorePostAction;
}
