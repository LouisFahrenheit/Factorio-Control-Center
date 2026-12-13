export interface GlobalChatChannel {
  id: string;
  name: string;
  enabled: boolean;
  chatColor: string;
  instanceIds: string[];
}

export interface GlobalChatServerMeta {
  tag: string;
  color: string;
}

export const DEFAULT_BROADCAST_COLOR = '#6EC8C8';

export type GlobalChatBroadcastLevel = 'info' | 'warn' | 'critical';

export interface GlobalChatBroadcastPreset {
  id: string;
  title: string;
  message: string;
  level: GlobalChatBroadcastLevel;
  textColor?: string;
  ttlSec: number;
  target: string;
  showBanner: boolean;
  sendChat: boolean;
  autoRepeat: boolean;
  intervalMinutes: number;
  skipWhenNoPlayers: boolean;
  lastAutoSentAt: number;
}

export interface GlobalChatConfig {
  enabled: boolean;
  allowPm: boolean;
  rateLimitMax: number;
  rateLimitWindowSec: number;
  maxMessageLength: number;
  panelTag: string;
  channels: GlobalChatChannel[];
  serverMeta: Record<string, GlobalChatServerMeta>;
  broadcasts: GlobalChatBroadcastPreset[];
}

export interface GlobalChatInstanceStatus {
  instanceId: string;
  state: 'installed' | 'missing';
  modVersion: string | null;
  running?: boolean;
  portalAuthorized?: boolean;
}

export interface GlobalChatInstallResultItem {
  instanceId: string;
  instanceName: string;
  ok: boolean;
  version: string | null;
  restarted: boolean;
  restartError?: string;
  error?: string;
}

export interface GlobalChatInstallResponse {
  ok: boolean;
  results: GlobalChatInstallResultItem[];
  statuses: GlobalChatInstanceStatus[];
}

export interface GlobalChatConfigResponse {
  ok: boolean;
  config: GlobalChatConfig;
  statuses: GlobalChatInstanceStatus[];
}

export function defaultGlobalChatDraft(): GlobalChatConfig {
  return {
    enabled: false,
    allowPm: true,
    rateLimitMax: 4,
    rateLimitWindowSec: 5,
    maxMessageLength: 300,
    panelTag: 'FCC',
    channels: [],
    serverMeta: {},
    broadcasts: [],
  };
}
