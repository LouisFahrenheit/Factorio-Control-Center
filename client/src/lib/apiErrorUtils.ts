/** Maps backend `error` codes to locale keys (api_error_* or existing keys). */
const API_ERROR_I18N: Record<string, string> = {
  missing_server_settings: 'api_error_missing_server_settings',
  not_in_list: 'api_error_not_in_list',
  no_factorio_exe: 'api_error_no_factorio_exe',
  rcon_failed: 'api_error_rcon_failed',
  commands_not_allowed: 'api_error_commands_not_allowed',
  empty_message: 'api_error_empty_message',
  unknown_instance: 'api_error_unknown_instance',
  instance_id_required: 'api_error_instance_id_required',
  forbidden: 'api_error_forbidden',
  admin_required: 'api_error_admin_required',
  admin_required_for_synced_admins:
    'api_error_admin_required_for_synced_admins',
  forbidden_instance: 'api_error_forbidden_instance',
  forbidden_tab: 'api_error_forbidden_tab',
  invalid_ban_player: 'api_error_invalid_ban_player',
  'Payload Too Large': 'api_error_file_too_large',
  'File too large': 'api_error_file_too_large',
  invalid_url: 'api_error_invalid_url',
  url_scheme_not_allowed: 'api_error_url_scheme_not_allowed',
  url_target_not_allowed: 'api_error_url_target_not_allowed',
  url_host_unresolvable: 'api_error_url_host_unresolvable',
  rename_failed: 'api_error_rename_failed',
  mod_job_not_running: 'mod_job_not_running',
  mod_job_running: 'mod_job_running_block_start',
  start_failed: 'api_error_start_failed',
  stop_failed: 'api_error_stop_failed',
  restart_failed: 'api_error_restart_failed',
  kill_failed: 'api_error_kill_failed',
  not_found: 'api_error_not_found',
  tmp_not_found: 'api_error_tmp_not_found',
  path_not_found: 'api_error_path_not_found',
  path_required: 'api_error_path_required',
  path_invalid: 'api_error_path_invalid',
  no_mods: 'api_error_no_mods',
  invalid_format: 'api_error_invalid_format',
  invalid_save_archive: 'saves_manager_upload_invalid_archive',
  invalid_save_zip: 'saves_manager_upload_invalid_zip',
  invalid_mod_archive: 'mod_list_upload_invalid_archive',
  invalid_mod_settings: 'mod_list_upload_invalid_settings',
  client_not_built: 'api_error_client_not_built',
  folder_name_invalid: 'api_error_folder_name_invalid',
  folder_exists: 'api_error_folder_exists',
  already_active: 'modpack_activate_already_active',
  modpack_requires_space_age: 'modpack_activate_requires_space_age',
  updates_blocked_by_instance_setting: 'maintenance_instance_updates_forbidden',
  not_running: 'not_running',
  load_failed: 'api_error_load_failed',
  save_failed: 'api_error_save_failed',
  create_failed: 'api_error_create_failed',
  list_failed: 'api_error_list_failed',
  session_expired: 'api_error_session_expired',
  factorio_credentials_invalid: 'program_factorio_credentials_invalid',
  factorio_credentials_incomplete: 'program_factorio_credentials_incomplete',
  cloud_storage_auth_failed: 'cloud_error_auth_failed',
  cloud_storage_invalid_config: 'cloud_error_invalid_config',
  cloud_storage_invalid_url: 'api_error_invalid_url',
  cloud_backup_decrypt_failed: 'cloud_error_decrypt_failed',
  cloud_backup_decryption_password_required: 'cloud_error_decrypt_failed',
  cloud_backup_checksum_mismatch: 'cloud_error_checksum_mismatch',
  cloud_backup_remote_missing: 'cloud_error_remote_missing',
  cloud_discovery_not_supported: 'cloud_error_discovery_unsupported',
  telegram_bot_token_missing: 'cloud_error_tg_token_missing',
  s3_bucket_not_found: 'cloud_error_s3_bucket_not_found',
};

/** Instance/API errors that use a different locale key than the error code. */
const ERROR_ALIASES: Record<string, string> = {
  'Missing bearer token': 'api_error_session_expired',
  missing_bearer_token: 'api_error_session_expired',
  'Invalid token': 'api_error_session_expired',
  invalid_token: 'api_error_session_expired',
  session_expired: 'api_error_session_expired',
  unauthorized: 'api_error_session_expired',
  Unauthorized: 'api_error_session_expired',
  no_saves: 'cannot_start_no_save',
  save_not_found: 'cannot_start_no_save',
  port_in_use: 'instances_error_port_in_use',
  game_port_in_use: 'instances_error_game_port_duplicate',
  invalid_port: 'instances_error_invalid_port',
  invalid_ip: 'control_invalid_ip',
  invalid_rcon_host: 'instances_error_invalid_rcon_host',
  instance_not_found: 'instances_error_not_found',
  instance_switch_failed: 'instances_error_not_found',
  delete_failed: 'instances_error_delete_failed',
  instance_clone_failed: 'instances_error_clone_failed',
  instance_path_invalid: 'instances_error_path_invalid',
  path_invalid: 'instances_error_path_invalid',
  path_required: 'instances_error_path_required',
  instance_path_not_empty: 'instances_error_path_not_empty',
  instance_path_exists: 'instances_error_path_exists',
  instance_executable_missing: 'instances_error_executable_missing',
  invalid_server_path: 'instances_error_path_invalid',
  about_factorio_update_no_credentials: 'instances_error_no_credentials',
  factorio_update_hybrid_unsupported:
    'about_factorio_update_hybrid_unsupported',
  instance_template_extract_failed: 'instances_error_template_extract_failed',
  instance_template_invalid: 'instances_error_template_invalid',
  instance_template_download_failed: 'instances_error_template_download_failed',
  instance_template_download_incomplete:
    'instances_error_template_download_incomplete',
  instance_hybrid_client_not_found: 'instances_error_hybrid_client_not_found',
  instance_hybrid_version_read_failed:
    'instances_error_hybrid_version_read_failed',
  instance_hybrid_zip_read_failed: 'instances_error_hybrid_zip_read_failed',
  instance_hybrid_xz_unsupported: 'instances_error_hybrid_xz_unsupported',
  instance_hybrid_version_mismatch: 'instances_error_hybrid_version_mismatch',
  update_failed: 'instances_error_update_failed',
  create_failed: 'instances_error_create_failed',
  name_required: 'instances_error_name_required',
  invalid_rcon_port: 'instances_error_invalid_rcon_port',
  invalid_rcon_password: 'instances_error_invalid_rcon_password',
  cancelled: 'mod_job_stopped',
  instance_bootstrap_not_running: 'mod_job_not_running',
  web_error_load_failed: 'web_error_load_failed',
  web_error_network: 'web_error_network',
  restart_stop_timeout: 'restart_server_timeout',
  already_busy: 'restart_server_timeout',
  mod_job_already_running: 'mod_job_already_running',
  server_running: 'server_running_mutate_blocked',
  invalid_name: 'saves_manager_rename_invalid',
  exists: 'saves_manager_rename_exists',
  running_active_save: 'saves_manager_running_active_save',
};

export function localizeApiError(
  err: string,
  t: (key: string, ...args: (string | number)[]) => string,
  args: (string | number)[] = [],
): string {
  const k = String(err || '').trim();
  if (!k) return '';

  const alias = ERROR_ALIASES[k];
  if (alias) {
    const loc = t(alias, ...args);
    if (loc !== alias) return loc;
  }

  const i18nKey = API_ERROR_I18N[k] || k;
  const loc = t(i18nKey, ...args);
  if (loc !== i18nKey) return loc;

  return k;
}
