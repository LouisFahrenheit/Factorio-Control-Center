export type IntegrationsTranslateFn = (
  key: string,
  ...args: (string | number)[]
) => string;

export interface WebhookTarget {
  url: string;
  secret?: string;
  enabled?: boolean;
}

export interface WebhookTestResult {
  ok: boolean;
  text: string;
}

export type NotifBooleanEventField =
  | 'notif_server_started'
  | 'notif_server_stopped'
  | 'notif_server_crash'
  | 'notif_server_start_failed'
  | 'notif_player_join'
  | 'notif_player_leave'
  | 'notif_chat_relay'
  | 'notif_maintenance'
  | 'notif_factorio_update_available'
  | 'notif_low_ups'
  | 'notif_moderation'
  | 'notif_server_backup_failed'
  | 'notif_server_backup_success';

export interface GlobalNotifConfig {
  telegram_enabled: boolean;
  telegram_bot_token: string;
  telegram_chat_id: string;
  webhook_targets: string;
  notif_instances_mode: 'all' | 'selected';
  notif_selected_instance_ids: string;
  notif_server_started: boolean;
  notif_server_stopped: boolean;
  notif_server_crash: boolean;
  notif_server_start_failed: boolean;
  notif_player_join: boolean;
  notif_player_leave: boolean;
  notif_chat_relay: boolean;
  notif_maintenance: boolean;
  notif_factorio_update_available: boolean;
  notif_low_ups: boolean;
  notif_low_ups_threshold: number;
  notif_moderation: boolean;
  notif_server_backup_failed: boolean;
  notif_server_backup_success: boolean;
  notif_silent_events: string;
}

export interface InstanceNotifOverride {
  enabled?: boolean | null;
  telegram_chat_id?: string | null;
  webhook_targets?: string | null;
  notif_silent_events?: string | null;
  notif_server_started?: boolean | null;
  notif_server_stopped?: boolean | null;
  notif_server_crash?: boolean | null;
  notif_server_start_failed?: boolean | null;
  notif_player_join?: boolean | null;
  notif_player_leave?: boolean | null;
  notif_chat_relay?: boolean | null;
  notif_maintenance?: boolean | null;
  notif_factorio_update_available?: boolean | null;
  notif_low_ups?: boolean | null;
  notif_low_ups_threshold?: number | null;
  notif_moderation?: boolean | null;
  notif_server_backup_failed?: boolean | null;
  notif_server_backup_success?: boolean | null;
}
