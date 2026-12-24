import type {
  GlobalNotifConfig,
  NotifBooleanEventField,
  WebhookTarget,
} from './integrationsTypes';

const GLOBAL_BOOLEAN_EVENT_FIELDS: readonly NotifBooleanEventField[] = [
  'notif_server_started',
  'notif_server_stopped',
  'notif_server_crash',
  'notif_server_start_failed',
  'notif_player_join',
  'notif_player_leave',
  'notif_chat_relay',
  'notif_maintenance',
  'notif_factorio_update_available',
  'notif_low_ups',
  'notif_moderation',
  'notif_server_backup_failed',
  'notif_server_backup_success',
];

export const DEFAULT_GLOBAL_NOTIF_CONFIG: GlobalNotifConfig = {
  telegram_enabled: false,
  telegram_bot_token: '',
  telegram_chat_id: '',
  webhook_targets: '[]',
  notif_instances_mode: 'all',
  notif_selected_instance_ids: '[]',
  notif_server_started: true,
  notif_server_stopped: true,
  notif_server_crash: true,
  notif_server_start_failed: true,
  notif_player_join: true,
  notif_player_leave: true,
  notif_chat_relay: false,
  notif_maintenance: true,
  notif_factorio_update_available: true,
  notif_low_ups: true,
  notif_low_ups_threshold: 55,
  notif_moderation: true,
  notif_server_backup_failed: true,
  notif_server_backup_success: false,
  notif_silent_events: '["player_join","player_leave"]',
};

export function normalizeGlobalNotifConfig(
  data: Partial<GlobalNotifConfig>,
): GlobalNotifConfig {
  return {
    telegram_enabled: Boolean(data.telegram_enabled),
    telegram_bot_token: data.telegram_bot_token ?? '',
    telegram_chat_id: data.telegram_chat_id ?? '',
    webhook_targets: data.webhook_targets ?? '[]',
    notif_instances_mode: data.notif_instances_mode ?? 'all',
    notif_selected_instance_ids: data.notif_selected_instance_ids ?? '[]',
    notif_server_started: Boolean(data.notif_server_started),
    notif_server_stopped: Boolean(data.notif_server_stopped),
    notif_server_crash: Boolean(data.notif_server_crash),
    notif_server_start_failed: Boolean(data.notif_server_start_failed),
    notif_player_join: Boolean(data.notif_player_join),
    notif_player_leave: Boolean(data.notif_player_leave),
    notif_chat_relay: Boolean(data.notif_chat_relay),
    notif_maintenance: Boolean(data.notif_maintenance),
    notif_factorio_update_available: Boolean(
      data.notif_factorio_update_available,
    ),
    notif_low_ups: Boolean(data.notif_low_ups),
    notif_low_ups_threshold:
      data.notif_low_ups_threshold !== undefined &&
      !isNaN(Number(data.notif_low_ups_threshold))
        ? Number(data.notif_low_ups_threshold)
        : 55,
    notif_moderation: Boolean(data.notif_moderation),
    notif_server_backup_failed:
      data.notif_server_backup_failed !== undefined
        ? Boolean(data.notif_server_backup_failed)
        : true,
    notif_server_backup_success: Boolean(data.notif_server_backup_success),
    notif_silent_events:
      data.notif_silent_events ?? '["player_join","player_leave"]',
  };
}

export function parseWebhookTargets(
  raw: string | null | undefined,
): WebhookTarget[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    if (!Array.isArray(parsed)) return [];
    const out: WebhookTarget[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      out.push({
        url: typeof item.url === 'string' ? item.url : '',
        secret: typeof item.secret === 'string' ? item.secret : undefined,
        enabled: typeof item.enabled === 'boolean' ? item.enabled : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function parseStringArray(raw: string | null | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

export function toggleSilentEventJson(
  currentSilentEvents: string[],
  eventId: string,
): string {
  const next = currentSilentEvents.includes(eventId)
    ? currentSilentEvents.filter((e) => e !== eventId)
    : [...currentSilentEvents, eventId];
  return JSON.stringify(next);
}

export function countActiveGlobalEvents(form: GlobalNotifConfig): number {
  let count = 0;
  for (const field of GLOBAL_BOOLEAN_EVENT_FIELDS) {
    if (form[field]) count++;
  }
  return count;
}

export function resolveOverrideEventEnabled(
  overrideVal: boolean | null | undefined,
  globalVal: boolean,
): boolean {
  return overrideVal !== null && overrideVal !== undefined
    ? Boolean(overrideVal)
    : globalVal;
}
