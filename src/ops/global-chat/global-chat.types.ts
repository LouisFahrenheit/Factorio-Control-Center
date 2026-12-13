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

export type GlobalChatBroadcastLevel = 'info' | 'warn' | 'critical';

export interface GlobalChatBroadcastPreset {
  id: string;
  title: string;
  message: string;
  level: GlobalChatBroadcastLevel;
  textColor: string;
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

export type GlobalChatModState = 'installed' | 'missing';

export interface GlobalChatInstanceStatus {
  instanceId: string;
  state: GlobalChatModState;
  modVersion: string | null;
  running: boolean;
  portalAuthorized: boolean;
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

export interface GlobalChatFeedEntry {
  id: string;
  ts: string;
  channelId: string;
  channelName: string;
  chatColor: string;
  instanceId: string;
  tag: string;
  tagColor: string;
  author: string;
  message: string;
}

export interface GlobalChatHooks {
  onStdoutLine: (instanceId: string, line: string) => boolean;
  onInstanceInGame: (instanceId: string) => void;
  onInstanceClosed: (instanceId: string) => void;
}
