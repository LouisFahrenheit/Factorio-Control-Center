import { IconPin, IconPlus, IconUpload } from '@tabler/icons-react';
import { SearchField } from '../SearchField';
import { RefreshButton } from '../RefreshButton';
import { SectionHelpButton } from '../SectionHelpModal';
import { BACKUP_HELP } from '../../lib/instanceHelpContent';
import type {
  BackupColumnKey,
  BackupColumnVisibility,
} from '../../lib/backupColumnPrefs';
import {
  InstanceColumnsDropdown,
  type ColumnConfigItem,
} from './InstanceColumnsDropdown';

const BACKUP_COLUMN_CONFIG: readonly ColumnConfigItem<BackupColumnKey>[] = [
  { key: 'type', labelKey: 'backup_col_type' },
  { key: 'sections', labelKey: 'backup_col_sections' },
  { key: 'version', labelKey: 'backup_col_version' },
  { key: 'size', labelKey: 'backup_col_size' },
  { key: 'date', labelKey: 'backup_col_date' },
  { key: 'age', labelKey: 'backup_col_age' },
];

interface BackupBarProps {
  search: string;
  onSearchChange: (value: string) => void;
  sectionFilter: string;
  onSectionFilterChange: (section: string) => void;
  sectionOptions: ReadonlyArray<{ value: string; label: string }>;
  typeFilter: string;
  onTypeFilterChange: (type: string) => void;
  pinnedOnly: boolean;
  pinnedCount: number;
  onTogglePinnedOnly: () => void;
  onRefresh: () => void;
  onOpenCreate: () => void;
  onTriggerUpload: () => void;
  columns: BackupColumnVisibility;
  columnOrder: readonly BackupColumnKey[];
  onToggleColumn: (key: BackupColumnKey, visible: boolean) => void;
  onMoveColumn: (key: BackupColumnKey, direction: 'up' | 'down') => void;
  onResetColumns: () => void;
  creating: boolean;
  uploading: boolean;
  totalSizeLabel?: string;
  totalCount?: number;
  filteredCount?: number;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function BackupBar({
  search,
  onSearchChange,
  sectionFilter,
  onSectionFilterChange,
  sectionOptions,
  typeFilter,
  onTypeFilterChange,
  pinnedOnly,
  pinnedCount,
  onTogglePinnedOnly,
  onRefresh,
  onOpenCreate,
  onTriggerUpload,
  columns,
  columnOrder,
  onToggleColumn,
  onMoveColumn,
  onResetColumns,
  creating,
  uploading,
  totalSizeLabel,
  t,
}: BackupBarProps) {
  return (
    <div
      className="access-users-bar backup-bar"
      role="toolbar"
      aria-label={t('backup_list_title')}
    >
      {/* 1. Поиск */}
      <SearchField
        type="search"
        id="backupSearchInput"
        className="access-users-bar__search"
        placeholder={t('search_placeholder')}
        autoComplete="off"
        spellCheck={false}
        value={search}
        onChange={(e) => onSearchChange(e.target.value)}
      />

      {/* 2. Фильтры по составу и типу */}
      <div className="access-users-bar__filters">
        <select
          id="backupSectionFilter"
          className="access-users-bar__select"
          value={sectionFilter}
          onChange={(e) => onSectionFilterChange(e.target.value)}
          aria-label={t('backup_col_sections')}
        >
          <option value="all">{t('srv_backup_filter_all_sections')}</option>
          {sectionOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          id="backupTypeFilter"
          className="access-users-bar__select"
          value={typeFilter}
          onChange={(e) => onTypeFilterChange(e.target.value)}
          aria-label={t('backup_col_type')}
        >
          <option value="all">{t('backup_filter_all_types')}</option>
          <option value="auto">{t('backup_type_auto')}</option>
          <option value="manual">{t('backup_type_manual')}</option>
          <option value="uploaded">{t('backup_type_uploaded')}</option>
        </select>

        <button
          type="button"
          aria-pressed={pinnedOnly}
          aria-label={`${t('srv_backup_filter_pinned_only')} (${pinnedCount})`}
          className={`srv-bkp-toggle-pill ${pinnedOnly ? 'srv-bkp-toggle-pill--active' : ''}`}
          style={{ width: 34, height: 34, padding: 0 }}
          onClick={onTogglePinnedOnly}
          title={`${t('srv_backup_filter_pinned_only')} (${pinnedCount})`}
        >
          <IconPin size={16} />
        </button>
      </div>

      {/* 3. Кнопка обновления */}
      <RefreshButton
        id="btnBackupRefresh"
        title={t('web_refresh')}
        aria-label={t('web_refresh')}
        onClick={onRefresh}
      />

      {/* 4. Кнопки действий */}
      <div className="access-users-bar__actions">
        {totalSizeLabel && (
          <span
            className="backup-tab__size-badge srv-bkp-vault-size-pill"
            title={t('srv_backup_vault_total_hint')}
          >
            {totalSizeLabel}
          </span>
        )}

        <button
          type="button"
          id="btnBackupCreateOpen"
          className="btn btn--toolbar-icon backup-tab__icon-action-btn"
          disabled={creating}
          title={
            creating ? t('backup_creating_label') : t('backup_create_title')
          }
          aria-label={
            creating ? t('backup_creating_label') : t('backup_create_title')
          }
          onClick={onOpenCreate}
        >
          {creating ? (
            <div className="spinner spinner--sm" />
          ) : (
            <IconPlus size={18} />
          )}
        </button>

        <button
          type="button"
          id="btnBackupUpload"
          className="btn access-users-bar__create-btn"
          disabled={uploading}
          onClick={onTriggerUpload}
          title={t('backup_upload_btn')}
        >
          {uploading ? (
            <>
              <div className="spinner spinner--sm" />
              <span>{t('backup_uploading_label')}</span>
            </>
          ) : (
            <>
              <IconUpload size={17} />
              <span>{t('backup_upload_btn')}</span>
            </>
          )}
        </button>

        <InstanceColumnsDropdown
          idPrefix="Backup"
          config={BACKUP_COLUMN_CONFIG}
          columns={columns}
          order={columnOrder}
          onToggleColumn={onToggleColumn}
          onMoveColumn={onMoveColumn}
          onReset={onResetColumns}
          t={t}
        />

        <SectionHelpButton
          idPrefix="backup"
          content={BACKUP_HELP}
          label={t('backup_help_btn')}
          t={t}
        />
      </div>
    </div>
  );
}
