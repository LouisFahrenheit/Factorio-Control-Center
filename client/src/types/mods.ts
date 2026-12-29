export interface ModRow {
  name: string;
  display_name?: string;
  author?: string | string[];
  owner?: string;
  publisher?: string;
  username?: string;
  user?: string;
  authors?: string | string[];
  enabled?: boolean;
  is_builtin?: boolean;
  install_source?: 'portal' | 'local';
  factorio_version?: string;
  incompatible_game_version?: boolean;
  local_version?: string;
  portal_version?: string;
  pinned_version?: string;
  available_versions?: string[];
  zip_size_bytes?: number;
  install_date?: string;
  installed_by?: string;
}

export type ModSortColumn =
  | 'enabled'
  | 'name'
  | 'type'
  | 'author'
  | 'size'
  | 'version'
  | 'portal'
  | 'installed'
  | 'installed_by';

export type ModRollbackTrigger =
  | 'update_all'
  | 'update_all_scheduled'
  | 'update_one'
  | 'sync_save'
  | 'modpack_activate'
  | 'rollback';

export interface ModRollbackDiffEntry {
  name: string;
  change: 'updated' | 'added' | 'removed' | 'toggled';
  beforeVersion?: string;
  afterVersion?: string;
  beforeEnabled?: boolean;
  afterEnabled?: boolean;
}

export interface ModRollbackPoint {
  id: string;
  created_at: string;
  created_at_ms: number;
  trigger: ModRollbackTrigger;
  trigger_detail: string;
  actor: string;
  active_modpack: string;
  changes: ModRollbackDiffEntry[];
  total_changes: number;
}
