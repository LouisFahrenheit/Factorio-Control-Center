import { createColumnPrefs } from './columnPrefs';

export type ServerBackupVaultColumnKey =
  | 'server'
  | 'sections'
  | 'type'
  | 'version'
  | 'mods'
  | 'size'
  | 'date'
  | 'age';

export type ServerBackupVaultColumnVisibility = Record<
  ServerBackupVaultColumnKey,
  boolean
>;

export const DEFAULT_SERVER_BACKUP_VAULT_COLUMNS: ServerBackupVaultColumnVisibility =
  {
    server: true,
    sections: true,
    type: true,
    version: true,
    mods: false,
    size: true,
    date: true,
    age: true,
  };

export const DEFAULT_SERVER_BACKUP_VAULT_ORDER: readonly ServerBackupVaultColumnKey[] =
  ['server', 'sections', 'type', 'version', 'mods', 'size', 'date', 'age'];

export const serverBackupVaultColumnPrefs =
  createColumnPrefs<ServerBackupVaultColumnKey>({
    columnsKey: 'fcc_user_srv_backup_vault_columns',
    orderKey: 'fcc_user_srv_backup_vault_column_order',
    defaults: DEFAULT_SERVER_BACKUP_VAULT_COLUMNS,
    defaultOrder: DEFAULT_SERVER_BACKUP_VAULT_ORDER,
  });

export type ServerBackupPolicyColumnKey =
  | 'target'
  | 'schedule'
  | 'retention'
  | 'lastRun'
  | 'nextRun';

export type ServerBackupPolicyColumnVisibility = Record<
  ServerBackupPolicyColumnKey,
  boolean
>;

export const DEFAULT_SERVER_BACKUP_POLICY_COLUMNS: ServerBackupPolicyColumnVisibility =
  {
    target: true,
    schedule: true,
    retention: true,
    lastRun: true,
    nextRun: true,
  };

export const DEFAULT_SERVER_BACKUP_POLICY_ORDER: readonly ServerBackupPolicyColumnKey[] =
  ['target', 'schedule', 'retention', 'lastRun', 'nextRun'];

export const serverBackupPolicyColumnPrefs =
  createColumnPrefs<ServerBackupPolicyColumnKey>({
    columnsKey: 'fcc_user_srv_backup_policy_columns',
    orderKey: 'fcc_user_srv_backup_policy_column_order',
    defaults: DEFAULT_SERVER_BACKUP_POLICY_COLUMNS,
    defaultOrder: DEFAULT_SERVER_BACKUP_POLICY_ORDER,
  });
