import type {
  BackupModsSummaryItem,
  ServerBackupMetaDisk,
  ServerBackupSection,
} from '../server-backup/server-backup.types';

export type BackupStorageProviderType = 'webdav' | 's3' | 'telegram';

export type CloudBackupKind = 'server' | 'panel';

export type CloudReplicaStatus = 'pending' | 'uploading' | 'synced' | 'failed';

export type BackupDeleteScope = 'local_only' | 'everywhere';

export interface WebDavStorageConfig {
  url: string;
  username: string;
  password: string;
  basePath: string;
}

export interface S3StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
  forcePathStyle: boolean;
}

export interface TelegramStorageConfig {
  useNotificationBot: boolean;
  botToken: string;
  chatId: string;
  topicId: number | null;
}

export type BackupStorageConfig =
  | WebDavStorageConfig
  | S3StorageConfig
  | TelegramStorageConfig;

export interface BackupStorageTargetDto {
  id: string;
  name: string;
  provider: BackupStorageProviderType;
  enabled: boolean;
  bidirectional: boolean;
  maxCount: number | null;
  encryptionEnabled: boolean;
  webdav?: {
    url: string;
    username: string;
    hasPassword: boolean;
    basePath: string;
  };
  s3?: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    hasSecretAccessKey: boolean;
    prefix: string;
    forcePathStyle: boolean;
  };
  telegram?: {
    useNotificationBot: boolean;
    hasCustomBotToken: boolean;
    notificationBotConfigured: boolean;
    chatId: string;
    topicId: number | null;
  };
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
  syncedCount: number;
  pendingCount: number;
  failedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface BackupCloudReplicaFileItem {
  role: 'save' | 'config' | 'mods' | 'panel';
  localFileName: string;
  remoteRelPath: string;
  plainSizeBytes: number;
  plainSha256: string;
  storedSizeBytes: number;
  encrypted: boolean;
}

export interface BackupCloudReplicaSummaryDto {
  replicaId: string;
  targetId: string;
  targetName: string;
  provider: BackupStorageProviderType;
  bidirectional: boolean;
  status: CloudReplicaStatus;
  encrypted: boolean;
  error: string | null;
  syncedAt: string | null;
}

export interface CloudServerBackupManifest {
  schema: 'fcc_cloud_server_backup_v1';
  backupId: string;
  encrypted: boolean;
  uploadedAt: string;
  meta: ServerBackupMetaDisk;
  files: BackupCloudReplicaFileItem[];
}

export interface CloudPanelBackupManifest {
  schema: 'fcc_cloud_panel_backup_v1';
  backupId: string;
  filename: string;
  createdAt: string;
  sizeBytes: number;
  sections: string[];
  fccVersion: string;
  type: 'manual' | 'auto' | 'uploaded';
  pinned: boolean;
  pinNote: string;
  encrypted: boolean;
  uploadedAt: string;
  file: BackupCloudReplicaFileItem;
}

export interface CloudDiscoveryResultDto {
  ok: true;
  targetId: string;
  importedServerBackups: number;
  importedPanelBackups: number;
  linkedExistingBackups: number;
}

export interface CachedPanelBackupSummary {
  id: string;
  filename: string;
  createdAt: string;
  sizeBytes: number;
  sections: string[];
  fccVersion: string;
  type: 'manual' | 'auto' | 'uploaded';
  pinned?: boolean;
  pinNote?: string;
}

export interface CachedServerBackupSummary {
  id: string;
  sourceInstanceId: string;
  sourceServerName: string;
  displayName: string;
  sections: ServerBackupSection[];
  totalSizeBytes: number;
  factorioVersion: string | null;
  modsCount: number;
  modsSummary?: BackupModsSummaryItem[];
  createdAt: string;
}
