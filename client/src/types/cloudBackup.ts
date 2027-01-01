export type BackupStorageProviderType = 'webdav' | 's3' | 'telegram';

export type CloudReplicaStatus = 'pending' | 'uploading' | 'synced' | 'failed';

export type BackupDeleteScope = 'local_only' | 'everywhere';

export interface PublicStorageTargetOption {
  id: string;
  name: string;
  provider: BackupStorageProviderType;
  enabled: boolean;
  bidirectional: boolean;
  encryptionEnabled: boolean;
}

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

export interface BackupStorageTargetPayload {
  editId?: string;
  name: string;
  provider: BackupStorageProviderType;
  enabled: boolean;
  maxCount: number | null;
  encryptionPassword?: string;
  clearEncryptionPassword?: boolean;
  webdav?: {
    url: string;
    username: string;
    password?: string;
    basePath: string;
  };
  s3?: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey?: string;
    prefix: string;
    forcePathStyle: boolean;
  };
  telegram?: {
    useNotificationBot: boolean;
    botToken?: string;
    chatId: string;
    topicId: number | null;
  };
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

export interface CloudDiscoveryResultDto {
  ok: boolean;
  targetId: string;
  importedServerBackups: number;
  importedPanelBackups: number;
  linkedExistingBackups: number;
}

export function providerShortLabel(
  provider: BackupStorageProviderType,
): string {
  if (provider === 'webdav') return 'WebDAV';
  if (provider === 's3') return 'S3';
  return 'Telegram';
}

export function hasBidirectionalSyncedReplica(
  replicas?: BackupCloudReplicaSummaryDto[],
): boolean {
  return Boolean(
    replicas?.some((r) => r.status === 'synced' && r.bidirectional),
  );
}
