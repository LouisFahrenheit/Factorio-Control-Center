import {
  useState,
  useMemo,
  useRef,
  useCallback,
  useEffect,
  type ChangeEvent,
  type MouseEvent,
} from 'react';
import {
  IconArchive,
  IconUpload,
  IconSparkles,
  IconChevronLeft,
  IconChevronRight,
  IconServer,
  IconClock,
  IconDatabase,
  IconCloud,
  IconPin,
} from '@tabler/icons-react';
import { motion } from 'motion/react';
import {
  TabLoadingPlaceholder,
  tabInitialLoad,
} from '../TabLoadingPlaceholder';
import {
  LIST_CONTAINER_VARIANTS,
  LIST_ROW_VARIANTS,
} from '../../lib/motionPresets';
import { webEffectsReduced } from '../../theme/webEffects';
import { formatRelativeAge } from '../../lib/datetimeUtils';
import { useColumnPrefs } from '../../hooks/useColumnPrefs';
import { backupColumnPrefs } from '../../lib/backupColumnPrefs';
import { openFccConfirmModal } from '../../lib/fccConfirmModal';
import { BackupRestoreModal } from '../modals/BackupRestoreModal';
import { BackupCreateModal } from '../modals/BackupCreateModal';
import { BackupBar } from './BackupBar';
import { BackupRowMenu } from './BackupRowMenu';
import type { useBackup, BackupEntry } from '../../hooks/useBackup';
import { useCloudStorages } from '../../hooks/useCloudStorages';
import type { ServerBackupsApi } from '../../hooks/useServerBackups';
import { hasBidirectionalSyncedReplica } from '../../types/cloudBackup';
import type { InstanceItem } from '../../types/instance';
import {
  CloudBackupDeleteModal,
  CloudReplicaBadges,
} from './server-backup/CloudReplicaBadges';
import { ExternalStoragesSubTab } from './server-backup/ExternalStoragesSubTab';
import { ServerBackupsVaultSubTab } from './server-backup/ServerBackupsVaultSubTab';
import { ServerBackupPoliciesSubTab } from './server-backup/ServerBackupPoliciesSubTab';
import { ServerBackupPinModal } from './server-backup/ServerBackupRenamePinModal';

type BackupApi = ReturnType<typeof useBackup>;
type BackupInnerTab =
  | 'server_backups'
  | 'policies'
  | 'panel_backups'
  | 'external_storages';

interface BackupTabProps {
  backup: BackupApi;
  serverBackups: ServerBackupsApi;
  instances: InstanceItem[];
  isAdminUser: boolean;
  t: (key: string, ...args: (string | number)[]) => string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatDate(iso: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

const TAG_LABELS: Record<string, string> = {
  database: 'DB',
  metrics: 'Metrics',
  instance_logs: 'Logs',
  tls: 'TLS',
  map_presets: 'Presets',
  commands: 'Commands',
  env: 'Env',
};

export function BackupTab({
  backup,
  serverBackups,
  instances,
  isAdminUser,
  t,
}: BackupTabProps) {
  const [innerTab, setInnerTab] = useState<BackupInnerTab>('server_backups');
  const effectiveInnerTab: BackupInnerTab =
    !isAdminUser &&
    (innerTab === 'panel_backups' || innerTab === 'external_storages')
      ? 'server_backups'
      : innerTab;
  const cloud = useCloudStorages(true, isAdminUser, t);

  const reduced = webEffectsReduced();
  const [isTableEntering, setIsTableEntering] = useState<boolean>(!reduced);

  useEffect(() => {
    if (!isTableEntering) return;
    const timer = window.setTimeout(() => {
      setIsTableEntering(false);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [isTableEntering]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isUploadDragOver, setIsUploadDragOver] = useState(false);

  const backupColumns = useColumnPrefs(backupColumnPrefs);
  const visibleColumns = backupColumns.order.filter(
    (key) => backupColumns.columns[key] !== false,
  );

  // Search & Filter
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [pinnedOnly, setPinnedOnly] = useState(false);

  // Modals
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [pinTarget, setPinTarget] = useState<BackupEntry | null>(null);

  // Sorting state
  type BackupSortCol =
    | 'name'
    | 'date'
    | 'age'
    | 'type'
    | 'size'
    | 'version'
    | 'sections';
  const [sortCol, setSortCol] = useState<BackupSortCol>('date');
  const [sortAsc, setSortAsc] = useState<boolean>(false);

  const handleSort = (col: BackupSortCol) => {
    if (sortCol === col) {
      setSortAsc((prev) => !prev);
    } else {
      setSortCol(col);
      setSortAsc(
        col === 'name' || col === 'type' || col === 'sections' || col === 'age',
      );
    }
  };

  // Pagination state (defaults to 15 on high-res / 2K screens, 10 on standard)
  const [pageSize, setPageSize] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('fcc_backup_page_size');
        if (saved) {
          const parsed = parseInt(saved, 10);
          if ([10, 15, 20, 50].includes(parsed)) return parsed;
        }
      } catch {
        // ignore
      }
      if (window.innerHeight >= 860 || window.innerWidth >= 1600) {
        return 15;
      }
    }
    return 10;
  });
  const [currentPage, setCurrentPage] = useState(1);

  const handlePageSizeChange = (newSize: number) => {
    setPageSize(newSize);
    setCurrentPage(1);
    try {
      localStorage.setItem('fcc_backup_page_size', String(newSize));
    } catch {
      // ignore
    }
  };

  // Context Menu state
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuEntry, setMenuEntry] = useState<BackupEntry | null>(null);
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 });

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
  }, []);

  const onRowClick = (
    entry: BackupEntry,
    rowEl: HTMLElement,
    ev: MouseEvent,
  ) => {
    ev.stopPropagation();
    const x = Number.isFinite(ev.clientX)
      ? Math.round(ev.clientX + 2)
      : Math.round(rowEl.getBoundingClientRect().left + 12);
    const y = Number.isFinite(ev.clientY)
      ? Math.round(ev.clientY + 2)
      : Math.round(rowEl.getBoundingClientRect().bottom + 6);
    setMenuEntry(entry);
    setMenuPos({ x, y });
    setMenuOpen(true);
  };

  // Create options state
  const [includeMetrics, setIncludeMetrics] = useState(false);
  const [includeLogs, setIncludeLogs] = useState(false);
  const [panelStorageIds, setPanelStorageIds] = useState<string[]>([]);
  const [panelDeleteChoiceTarget, setPanelDeleteChoiceTarget] =
    useState<BackupEntry | null>(null);

  useEffect(() => {
    if (!createModalOpen) return;
    setPanelStorageIds(cloud.options.filter((o) => o.enabled).map((o) => o.id));
  }, [createModalOpen, cloud.options]);

  const handleCreateSubmit = () => {
    setCreateModalOpen(false);
    void backup.createBackup({
      includeMetrics,
      includeLogs,
      ...(panelStorageIds.length > 0
        ? { storageTargetIds: panelStorageIds }
        : {}),
    });
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void backup.uploadBackup(file);
      e.target.value = '';
    }
  };

  const handleDelete = (entry: BackupEntry) => {
    if (
      entry.hasLocalFiles !== false &&
      hasBidirectionalSyncedReplica(entry.cloudReplicas)
    ) {
      setPanelDeleteChoiceTarget(entry);
      return;
    }
    const lead = entry.pinned
      ? t('srv_backup_delete_pinned_warn')
      : t('backup_delete_confirm_msg');
    openFccConfirmModal({
      title: t('backup_delete_confirm_title'),
      message: `${lead}\n\n${entry.filename}`,
      confirmLabel: t('backup_delete_btn'),
      cancelLabel: t('common_cancel'),
      variant: 'danger',
      onConfirm: () => {
        void backup.deleteBackup(entry, 'everywhere');
      },
    });
  };

  const handleRestore = (id: string) => {
    const entry = backup.items.find((x) => x.id === id);
    if (!entry) return;
    backup.openRestoreConfirm(entry);
  };

  const isLoading =
    effectiveInnerTab === 'panel_backups'
      ? tabInitialLoad(backup.loading, backup.items.length > 0)
      : effectiveInnerTab === 'external_storages'
        ? tabInitialLoad(cloud.loading, cloud.targets.length > 0)
        : tabInitialLoad(
            serverBackups.loading,
            serverBackups.records.length > 0 ||
              serverBackups.policies.length > 0,
          );

  // Find newest backup across all items
  const latestBackupId = useMemo(() => {
    if (!backup.items || backup.items.length === 0) return null;
    let newestId = backup.items[0].id;
    let newestTime = new Date(backup.items[0].createdAt).getTime() || 0;
    for (let i = 1; i < backup.items.length; i++) {
      const time = new Date(backup.items[i].createdAt).getTime() || 0;
      if (time > newestTime) {
        newestTime = time;
        newestId = backup.items[i].id;
      }
    }
    return newestId;
  }, [backup.items]);

  const pinnedCount = useMemo(
    () => backup.items.filter((e) => Boolean(e.pinned)).length,
    [backup.items],
  );

  const totalSizeBytes = useMemo(
    () => backup.items.reduce((sum, item) => sum + (item.sizeBytes || 0), 0),
    [backup.items],
  );

  const sectionOptions = useMemo(
    () =>
      Object.entries(TAG_LABELS).map(([value, label]) => ({ value, label })),
    [],
  );

  // Filter items
  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return backup.items.filter((entry) => {
      // Section filter
      if (sectionFilter !== 'all') {
        const secs =
          entry.sections && entry.sections.length > 0
            ? entry.sections
            : ['database'];
        if (!secs.includes(sectionFilter)) return false;
      }

      // Type filter
      if (typeFilter !== 'all' && entry.type !== typeFilter) return false;
      if (pinnedOnly && !entry.pinned) return false;

      // Search query
      if (q) {
        const nameMatch = (entry.filename || '').toLowerCase().includes(q);
        const noteMatch = (entry.pinNote || '').toLowerCase().includes(q);
        const dateMatch = formatDate(entry.createdAt).toLowerCase().includes(q);
        const tagMatch = (entry.sections || []).some((sec) =>
          (TAG_LABELS[sec] || sec).toLowerCase().includes(q),
        );
        if (!nameMatch && !noteMatch && !dateMatch && !tagMatch) return false;
      }

      return true;
    });
  }, [backup.items, search, sectionFilter, typeFilter, pinnedOnly]);

  // Sorted items
  const sortedItems = useMemo(() => {
    return [...filteredItems].sort((a, b) => {
      let cmp = 0;
      if (sortCol === 'name') {
        cmp = (a.filename || '').localeCompare(b.filename || '');
      } else if (sortCol === 'date') {
        const timeA = new Date(a.createdAt).getTime() || 0;
        const timeB = new Date(b.createdAt).getTime() || 0;
        cmp = timeA - timeB;
      } else if (sortCol === 'age') {
        const timeA = new Date(a.createdAt).getTime() || 0;
        const timeB = new Date(b.createdAt).getTime() || 0;
        cmp = timeB - timeA;
      } else if (sortCol === 'size') {
        cmp = (a.sizeBytes || 0) - (b.sizeBytes || 0);
      } else if (sortCol === 'type') {
        const typeA = a.type || 'manual';
        const typeB = b.type || 'manual';
        cmp = typeA.localeCompare(typeB);
      } else if (sortCol === 'version') {
        cmp = (a.fccVersion || '').localeCompare(
          b.fccVersion || '',
          undefined,
          { numeric: true },
        );
      } else if (sortCol === 'sections') {
        cmp = (a.sections || [])
          .join(',')
          .localeCompare((b.sections || []).join(','));
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [filteredItems, sortCol, sortAsc]);

  // Paginated items
  const totalPages = Math.max(1, Math.ceil(sortedItems.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);

  const paginatedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return sortedItems.slice(start, start + pageSize);
  }, [sortedItems, safePage, pageSize]);

  const startIndex = sortedItems.length > 0 ? (safePage - 1) * pageSize + 1 : 0;
  const endIndex = Math.min(safePage * pageSize, sortedItems.length);

  const subTabsNode = (
    <div
      className="sub-tabs maintenance-inner-tabs maintenance-tab__sub-tabs"
      role="tablist"
      aria-label={t('instances_tab_backup')}
    >
      <button
        type="button"
        id="backupSubTabServersBtn"
        role="tab"
        aria-selected={effectiveInnerTab === 'server_backups'}
        className={
          'sub-tabs__tab btn--with-icon' +
          (effectiveInnerTab === 'server_backups'
            ? ' sub-tabs__tab--active'
            : '')
        }
        onClick={() => setInnerTab('server_backups')}
      >
        <span className="sub-tabs__tab-inner">
          <IconServer size={16} />
          <span>{t('srv_backup_subtab_vault')}</span>
        </span>
      </button>

      {isAdminUser && (
        <button
          type="button"
          id="backupSubTabPanelBtn"
          role="tab"
          aria-selected={effectiveInnerTab === 'panel_backups'}
          className={
            'sub-tabs__tab btn--with-icon' +
            (effectiveInnerTab === 'panel_backups'
              ? ' sub-tabs__tab--active'
              : '')
          }
          onClick={() => setInnerTab('panel_backups')}
        >
          <span className="sub-tabs__tab-inner">
            <IconDatabase size={16} />
            <span>{t('srv_backup_subtab_panel')}</span>
          </span>
        </button>
      )}

      <button
        type="button"
        id="backupSubTabPoliciesBtn"
        role="tab"
        aria-selected={effectiveInnerTab === 'policies'}
        className={
          'sub-tabs__tab btn--with-icon' +
          (effectiveInnerTab === 'policies' ? ' sub-tabs__tab--active' : '')
        }
        onClick={() => setInnerTab('policies')}
      >
        <span className="sub-tabs__tab-inner">
          <IconClock size={16} />
          <span>{t('srv_backup_subtab_policies')}</span>
        </span>
      </button>

      {isAdminUser && (
        <button
          type="button"
          id="backupSubTabStoragesBtn"
          role="tab"
          aria-selected={effectiveInnerTab === 'external_storages'}
          className={
            'sub-tabs__tab btn--with-icon' +
            (effectiveInnerTab === 'external_storages'
              ? ' sub-tabs__tab--active'
              : '')
          }
          onClick={() => setInnerTab('external_storages')}
        >
          <span className="sub-tabs__tab-inner">
            <IconCloud size={16} />
            <span>{t('cloud_storage_subtab_title')}</span>
          </span>
        </button>
      )}
    </div>
  );

  return (
    <div
      className="sub-tab-panel sub-tab-panel--active maintenance-tab"
      id="instanceTabBackup"
      role="tabpanel"
      aria-labelledby="instanceTabBackupBtn"
    >
      {isLoading ? (
        <>
          <div className="maintenance-tab__header backup-tab__header">
            {subTabsNode}
          </div>
          <TabLoadingPlaceholder
            variant="table"
            label={t('tab_data_loading')}
          />
        </>
      ) : (
        <>
          {effectiveInnerTab === 'server_backups' && (
            <ServerBackupsVaultSubTab
              api={serverBackups}
              instances={instances}
              storageOptions={cloud.options}
              retryingReplicaId={cloud.retryingReplicaId}
              onRetryReplica={(id) => void cloud.retryReplica(id)}
              headerTabs={subTabsNode}
              t={t}
            />
          )}

          {effectiveInnerTab === 'policies' && (
            <ServerBackupPoliciesSubTab
              api={serverBackups}
              instances={instances}
              storageOptions={cloud.options}
              isAdminUser={isAdminUser}
              headerTabs={subTabsNode}
              t={t}
            />
          )}

          {effectiveInnerTab === 'external_storages' && isAdminUser && (
            <ExternalStoragesSubTab
              cloud={cloud}
              headerTabs={subTabsNode}
              t={t}
            />
          )}

          {effectiveInnerTab === 'panel_backups' && isAdminUser && (
            <>
              {/* ── Restore confirm modal ─────────────────────────────────────── */}
              <BackupRestoreModal
                opened={backup.restoreConfirmOpen && !!backup.restoreTarget}
                target={backup.restoreTarget}
                mode={backup.restoreMode}
                onModeChange={backup.setRestoreMode}
                restoreEnv={backup.restoreEnv}
                onRestoreEnvChange={backup.setRestoreEnv}
                onConfirm={() => void backup.confirmRestore()}
                onClose={backup.closeRestoreConfirm}
                t={t}
              />

              <CloudBackupDeleteModal
                opened={Boolean(panelDeleteChoiceTarget)}
                backupLabel={panelDeleteChoiceTarget?.filename || ''}
                pinned={panelDeleteChoiceTarget?.pinned}
                onClose={() => setPanelDeleteChoiceTarget(null)}
                onConfirm={(scope) => {
                  const target = panelDeleteChoiceTarget;
                  setPanelDeleteChoiceTarget(null);
                  if (target) void backup.deleteBackup(target, scope);
                }}
                t={t}
              />

              {/* ── Create Backup Modal ───────────────────────────────────────── */}
              <BackupCreateModal
                opened={createModalOpen}
                onClose={() => setCreateModalOpen(false)}
                includeMetrics={includeMetrics}
                onIncludeMetricsChange={setIncludeMetrics}
                includeLogs={includeLogs}
                onIncludeLogsChange={setIncludeLogs}
                storageOptions={cloud.options}
                storageTargetIds={panelStorageIds}
                onStorageTargetIdsChange={setPanelStorageIds}
                onSubmit={handleCreateSubmit}
                creating={backup.creating}
                t={t}
              />

              {/* ── Pin Modal ───────────────────────────────────────────────── */}
              <ServerBackupPinModal
                opened={Boolean(pinTarget)}
                record={pinTarget}
                onClose={() => setPinTarget(null)}
                onSave={backup.setPin}
                t={t}
              />

              {/* ── Row Context Menu ──────────────────────────────────────────── */}
              <BackupRowMenu
                open={menuOpen}
                entry={menuEntry}
                position={menuPos}
                onClose={closeMenu}
                onDownload={(e) => backup.downloadBackup(e)}
                onOpenPin={(e) => setPinTarget(e)}
                onQuickUnpin={(e) => void backup.setPin(e, false, '')}
                onRestore={(e) => handleRestore(e.id)}
                onDelete={(e) => handleDelete(e)}
                t={t}
              />

              {/* ── Restore in progress overlay ───────────────────────────────── */}
              {backup.restoring && (
                <div className="modal-backdrop" id="backupRestoringOverlay">
                  <div
                    className="fcc-modal"
                    role="status"
                    style={{ padding: 24, textAlign: 'center' }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 16,
                      }}
                    >
                      <div className="spinner" />
                      <p style={{ margin: 0, fontWeight: 500 }}>
                        {t('backup_restoring_label')}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Скрытый инпут для загрузки файла */}
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip"
                style={{ display: 'none' }}
                onChange={handleFileInputChange}
              />

              <div className="access-layout backup-tab-layout">
                {/* ── Подвкладки слева + тулбар управления справа ──────────────── */}
                <div className="maintenance-tab__header backup-tab__header">
                  {subTabsNode}
                  <BackupBar
                    search={search}
                    onSearchChange={(val) => {
                      setSearch(val);
                      setCurrentPage(1);
                    }}
                    sectionFilter={sectionFilter}
                    onSectionFilterChange={(val) => {
                      setSectionFilter(val);
                      setCurrentPage(1);
                    }}
                    sectionOptions={sectionOptions}
                    typeFilter={typeFilter}
                    onTypeFilterChange={(val) => {
                      setTypeFilter(val);
                      setCurrentPage(1);
                    }}
                    pinnedOnly={pinnedOnly}
                    pinnedCount={pinnedCount}
                    onTogglePinnedOnly={() => {
                      setPinnedOnly((v) => !v);
                      setCurrentPage(1);
                    }}
                    onRefresh={() => backup.reload()}
                    onOpenCreate={() => setCreateModalOpen(true)}
                    onTriggerUpload={() => fileInputRef.current?.click()}
                    columns={backupColumns.columns}
                    columnOrder={backupColumns.order}
                    onToggleColumn={backupColumns.setColumn}
                    onMoveColumn={backupColumns.moveColumn}
                    onResetColumns={backupColumns.resetColumns}
                    creating={backup.creating}
                    uploading={backup.uploading}
                    totalSizeLabel={formatBytes(totalSizeBytes)}
                    totalCount={backup.items.length}
                    filteredCount={filteredItems.length}
                    t={t}
                  />
                </div>

                {/* ── Таблица архивов (Drag & Drop зона) ────────────────────────── */}
                <div
                  className={
                    'table-wrap table-wrap--motion-list backup-tab__table-wrap fcc-drop-target' +
                    (isUploadDragOver ? ' is-drag-over' : '')
                  }
                  onDragOver={(ev) => {
                    if (ev.dataTransfer.types.includes('Files')) {
                      ev.preventDefault();
                      setIsUploadDragOver(true);
                    }
                  }}
                  onDragEnter={(ev) => {
                    if (ev.dataTransfer.types.includes('Files')) {
                      ev.preventDefault();
                      setIsUploadDragOver(true);
                    }
                  }}
                  onDragLeave={(ev) => {
                    if (!ev.currentTarget.contains(ev.relatedTarget as Node)) {
                      setIsUploadDragOver(false);
                    }
                  }}
                  onDrop={(ev) => {
                    ev.preventDefault();
                    setIsUploadDragOver(false);
                    const f = ev.dataTransfer.files?.[0];
                    if (f) void backup.uploadBackup(f);
                  }}
                >
                  {isUploadDragOver && (
                    <div className="fcc-drop-overlay">
                      <IconUpload
                        size={32}
                        className="fcc-drop-overlay__icon"
                      />
                      <span
                        className="fcc-drop-overlay__text"
                        style={{ fontSize: '0.95rem', fontWeight: 600 }}
                      >
                        {t('upload_drop_zone_hint')}
                      </span>
                    </div>
                  )}

                  <div
                    className={`backup-tab__table-container ${isTableEntering ? 'backup-tab__table-container--entering' : ''}`}
                  >
                    {filteredItems.length === 0 ? (
                      <div className="backup-tab__empty-state">
                        <div className="backup-tab__empty-icon-wrap">
                          <IconArchive size={36} />
                        </div>
                        <span className="backup-tab__empty-title">
                          {backup.items.length === 0
                            ? t('backup_list_empty')
                            : t('instances_search_no_results')}
                        </span>
                      </div>
                    ) : (
                      <table
                        className="data backup-tab__table"
                        id="tblBackups"
                        style={{ width: '100%' }}
                      >
                        <thead>
                          <tr>
                            <th
                              style={{ textAlign: 'left' }}
                              className={`backup-sort-th ${sortCol === 'name' ? 'backup-sort-th--active' : ''} ${sortCol === 'name' && sortAsc ? 'backup-sort-th--asc' : ''}`}
                              onClick={() => handleSort('name')}
                            >
                              {t('backup_col_name')}
                            </th>
                            {visibleColumns.map((key) => {
                              switch (key) {
                                case 'date':
                                  return (
                                    <th
                                      key={key}
                                      style={{ textAlign: 'center' }}
                                      className={`backup-sort-th ${sortCol === 'date' ? 'backup-sort-th--active' : ''} ${sortCol === 'date' && sortAsc ? 'backup-sort-th--asc' : ''}`}
                                      onClick={() => handleSort('date')}
                                    >
                                      {t('backup_col_date')}
                                    </th>
                                  );
                                case 'age':
                                  return (
                                    <th
                                      key={key}
                                      style={{ textAlign: 'center' }}
                                      className={`backup-sort-th ${sortCol === 'age' ? 'backup-sort-th--active' : ''} ${sortCol === 'age' && sortAsc ? 'backup-sort-th--asc' : ''}`}
                                      onClick={() => handleSort('age')}
                                    >
                                      {t('backup_col_age')}
                                    </th>
                                  );
                                case 'type':
                                  return (
                                    <th
                                      key={key}
                                      style={{ textAlign: 'center' }}
                                      className={`backup-sort-th ${sortCol === 'type' ? 'backup-sort-th--active' : ''} ${sortCol === 'type' && sortAsc ? 'backup-sort-th--asc' : ''}`}
                                      onClick={() => handleSort('type')}
                                    >
                                      {t('backup_col_type')}
                                    </th>
                                  );
                                case 'size':
                                  return (
                                    <th
                                      key={key}
                                      style={{ textAlign: 'center' }}
                                      className={`backup-sort-th ${sortCol === 'size' ? 'backup-sort-th--active' : ''} ${sortCol === 'size' && sortAsc ? 'backup-sort-th--asc' : ''}`}
                                      onClick={() => handleSort('size')}
                                    >
                                      {t('backup_col_size')}
                                    </th>
                                  );
                                case 'version':
                                  return (
                                    <th
                                      key={key}
                                      style={{ textAlign: 'center' }}
                                      className={`backup-sort-th ${sortCol === 'version' ? 'backup-sort-th--active' : ''} ${sortCol === 'version' && sortAsc ? 'backup-sort-th--asc' : ''}`}
                                      onClick={() => handleSort('version')}
                                    >
                                      {t('backup_col_version')}
                                    </th>
                                  );
                                case 'sections':
                                  return (
                                    <th
                                      key={key}
                                      style={{ textAlign: 'center' }}
                                      className={`backup-sort-th ${sortCol === 'sections' ? 'backup-sort-th--active' : ''} ${sortCol === 'sections' && sortAsc ? 'backup-sort-th--asc' : ''}`}
                                      onClick={() => handleSort('sections')}
                                    >
                                      {t('backup_col_sections')}
                                    </th>
                                  );
                              }
                            })}
                          </tr>
                        </thead>
                        <motion.tbody
                          id="tblBackupsBody"
                          variants={
                            reduced ? undefined : LIST_CONTAINER_VARIANTS
                          }
                          initial={reduced ? false : 'hidden'}
                          animate={reduced ? undefined : 'show'}
                          onAnimationComplete={() => setIsTableEntering(false)}
                        >
                          {paginatedItems.map((entry: BackupEntry) => {
                            const isSelected =
                              menuOpen && menuEntry?.id === entry.id;
                            const rowClass = [
                              'backup-tab__row',
                              isSelected ? 'backup-tab__row--selected' : '',
                            ]
                              .filter(Boolean)
                              .join(' ');

                            return (
                              <motion.tr
                                key={entry.id}
                                className={rowClass}
                                variants={
                                  reduced ? undefined : LIST_ROW_VARIANTS
                                }
                                onClick={(ev) =>
                                  onRowClick(entry, ev.currentTarget, ev)
                                }
                                onContextMenu={(ev) => {
                                  ev.preventDefault();
                                  onRowClick(entry, ev.currentTarget, ev);
                                }}
                              >
                                {/* Имя архива */}
                                <td className="backup-tab__cell">
                                  <div className="backup-tab__file-header">
                                    <button
                                      type="button"
                                      className={`srv-bkp-pin-btn ${entry.pinned ? 'srv-bkp-pin-btn--pinned' : ''}`}
                                      title={
                                        entry.pinned
                                          ? entry.pinNote ||
                                            t('srv_backup_pinned_tooltip')
                                          : t('srv_backup_menu_pin')
                                      }
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        if (entry.pinned) {
                                          void backup.setPin(entry, false, '');
                                        } else {
                                          setPinTarget(entry);
                                        }
                                      }}
                                    >
                                      <IconPin size={16} />
                                    </button>
                                    <span className="backup-tab__file-name">
                                      {entry.filename.replace(/\.zip$/i, '')}
                                    </span>
                                    {entry.pinNote && (
                                      <span
                                        className="backup-tab__badge-latest"
                                        title={entry.pinNote}
                                      >
                                        {entry.pinNote}
                                      </span>
                                    )}
                                    {entry.id === latestBackupId && (
                                      <span
                                        className="backup-tab__badge-latest"
                                        title={t('backup_badge_latest')}
                                      >
                                        <IconSparkles size={11} />
                                        {t('backup_badge_latest')}
                                      </span>
                                    )}
                                    <CloudReplicaBadges
                                      hasLocalFiles={entry.hasLocalFiles}
                                      replicas={entry.cloudReplicas}
                                      retryingId={cloud.retryingReplicaId}
                                      onRetry={(id) =>
                                        void cloud.retryReplica(id)
                                      }
                                      t={t}
                                    />
                                  </div>
                                </td>

                                {visibleColumns.map((key) => {
                                  switch (key) {
                                    case 'date':
                                      return (
                                        <td
                                          key={key}
                                          className="backup-tab__cell"
                                          style={{ textAlign: 'center' }}
                                        >
                                          <span className="backup-tab__file-date">
                                            {formatDate(entry.createdAt)}
                                          </span>
                                        </td>
                                      );
                                    case 'age':
                                      return (
                                        <td
                                          key={key}
                                          className="backup-tab__cell"
                                          style={{ textAlign: 'center' }}
                                        >
                                          <span className="backup-tab__file-date">
                                            {formatRelativeAge(entry.createdAt)}
                                          </span>
                                        </td>
                                      );
                                    case 'type':
                                      return (
                                        <td
                                          key={key}
                                          className="backup-tab__cell"
                                          style={{ textAlign: 'center' }}
                                        >
                                          {entry.type === 'auto' ? (
                                            <span className="backup-tab__type-badge backup-tab__type-badge--auto">
                                              {t('backup_type_auto')}
                                            </span>
                                          ) : entry.type === 'uploaded' ? (
                                            <span className="backup-tab__type-badge backup-tab__type-badge--uploaded">
                                              {t('backup_type_uploaded')}
                                            </span>
                                          ) : (
                                            <span className="backup-tab__type-badge backup-tab__type-badge--manual">
                                              {t('backup_type_manual')}
                                            </span>
                                          )}
                                        </td>
                                      );
                                    case 'size':
                                      return (
                                        <td
                                          key={key}
                                          className="backup-tab__cell"
                                          style={{ textAlign: 'center' }}
                                        >
                                          <span className="backup-tab__size-badge">
                                            {entry.sizeBytes > 0
                                              ? formatBytes(entry.sizeBytes)
                                              : '—'}
                                          </span>
                                        </td>
                                      );
                                    case 'version':
                                      return (
                                        <td
                                          key={key}
                                          className="backup-tab__cell"
                                          style={{ textAlign: 'center' }}
                                        >
                                          {entry.fccVersion || '—'}
                                        </td>
                                      );
                                    case 'sections':
                                      return (
                                        <td
                                          key={key}
                                          className="backup-tab__cell"
                                          style={{ textAlign: 'center' }}
                                        >
                                          <div className="backup-tab__tags">
                                            {entry.sections &&
                                            entry.sections.length > 0
                                              ? entry.sections
                                                  .map(
                                                    (sec: string) =>
                                                      TAG_LABELS[sec] || sec,
                                                  )
                                                  .join(', ')
                                              : 'DB'}
                                          </div>
                                        </td>
                                      );
                                  }
                                })}
                              </motion.tr>
                            );
                          })}
                        </motion.tbody>
                      </table>
                    )}
                  </div>

                  {/* ── Пагинация (прижата к низу карточки) ────────────────── */}
                  {sortedItems.length > 0 && (
                    <div className="backup-tab__pagination">
                      <div className="backup-tab__pagination-left">
                        <span className="backup-tab__pagination-info">
                          {startIndex}–{endIndex} of {sortedItems.length}
                        </span>
                        <div className="backup-tab__page-size-picker">
                          <span className="backup-tab__page-size-label">
                            {t('page_size_label')}
                          </span>
                          {[10, 15, 20, 50].map((sz) => (
                            <button
                              key={sz}
                              type="button"
                              className={`backup-tab__page-size-btn ${pageSize === sz ? 'backup-tab__page-size-btn--active' : ''}`}
                              onClick={() => handlePageSizeChange(sz)}
                            >
                              {sz}
                            </button>
                          ))}
                        </div>
                      </div>

                      {totalPages > 1 && (
                        <div className="backup-tab__pagination-controls">
                          <button
                            type="button"
                            className="backup-tab__page-btn"
                            disabled={safePage <= 1}
                            onClick={() =>
                              setCurrentPage((p) => Math.max(1, p - 1))
                            }
                            title={t('pagination_prev')}
                          >
                            <IconChevronLeft size={16} />
                          </button>

                          {Array.from(
                            { length: totalPages },
                            (_, i) => i + 1,
                          ).map((p) => (
                            <button
                              key={p}
                              type="button"
                              className={`backup-tab__page-btn ${p === safePage ? 'backup-tab__page-btn--active' : ''}`}
                              onClick={() => setCurrentPage(p)}
                            >
                              {p}
                            </button>
                          ))}

                          <button
                            type="button"
                            className="backup-tab__page-btn"
                            disabled={safePage >= totalPages}
                            onClick={() =>
                              setCurrentPage((p) => Math.min(totalPages, p + 1))
                            }
                            title={t('pagination_next')}
                          >
                            <IconChevronRight size={16} />
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
