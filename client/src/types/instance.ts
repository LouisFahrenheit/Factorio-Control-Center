import type { ServerListModBadgeId } from '@fcc/shared/server-list-mod-badges';

export interface InstanceItem {
  id: string;
  name?: string;
  status?: string;
  port?: string | number;
  rconPort?: string | number;
  gameVersion?: string;
  hasSpaceAge?: boolean;
  modBadges?: ServerListModBadgeId[];
  modsCount?: number;
  onlineCount?: number;
  uptimeSeconds?: number;
  visibilityLan?: boolean;
  visibilityPublic?: boolean;
  requireUserVerification?: boolean;
  autostartServer?: boolean;
  blockUpdates?: boolean;
  isHybridHeadless?: boolean;
  experimentalUpdates?: boolean;
  isPublic?: boolean;
  publicDescription?: string;
  publicConnectionAddress?: string;
  publicMods?: { name: string; title: string; version?: string }[];
  publicPlayers?: string[];
  maintenanceLock?: boolean;
  maintenanceManualPending?: boolean;
  modJobRunning?: boolean;
  autoEnterPanel?: boolean;
  launchSave?: string;
  activeSave?: string;
  serverPath?: string;
  ip?: string;
  rconPassword?: string;
  collectGameMetrics?: boolean;
  crashWatchdogEnabled?: boolean;
  crashWatchdogLatestSave?: boolean;
  modRollbacksEnabled?: boolean;
  modRollbackCount?: number;
  watchdogAttempt?: number;
  watchdogMaxAttempts?: number;
  watchdogNextAt?: number | null;
  serverSettingsName?: string;
  serverSettingsDesc?: string;
  serverSettingsAutoPause?: boolean;
  serverSettingsMaxPlayers?: number;
  serverSettingsAfkAutokick?: number;
  hasPassword?: boolean;
}

export interface HostMemoryInfo {
  total: number;
  free: number;
  used: number;
}

export interface HostCpuInfo {
  percent: number;
  cores: number;
}

export interface HostDiskInfo {
  total: number;
  free: number;
  used: number;
}

export interface InstancesListResponse {
  ok?: boolean;
  items?: InstanceItem[];
  selectedId?: string;
  hostMemory?: HostMemoryInfo;
  hostCpu?: HostCpuInfo;
  hostDisk?: HostDiskInfo;
  hostUptime?: number;
  error?: string;
}

export interface AuthUser {
  username?: string;
  role?: string;
  tabs?: string[];
  instance_ids?: string[];
  twoFactorEnabled?: boolean;
}
