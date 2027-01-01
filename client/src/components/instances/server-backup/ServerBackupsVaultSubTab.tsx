import {
  useState,
  useMemo,
  useRef,
  useCallback,
  useEffect,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { motion } from 'motion/react';
import {
  IconArchive,
  IconPlus,
  IconPin,
  IconPinnedOff,
  IconPencil,
  IconDownload,
  IconFileZip,
  IconRotateClockwise,
  IconTrash,
  IconChevronLeft,
  IconChevronRight,
  IconUpload,
} from '@tabler/icons-react';
import { SearchField } from '../../SearchField';
import { RefreshButton } from '../../RefreshButton';
import { AnimatedContextMenu } from '../../AnimatedContextMenu';
import { useClampedMenuStyle } from '../../../hooks/useClampedMenuStyle';
import { useDismissibleMenu } from '../../../hooks/useDismissibleMenu';
import { useColumnPrefs } from '../../../hooks/useColumnPrefs';
import {
  serverBackupVaultColumnPrefs,
  type ServerBackupVaultColumnKey,
} from '../../../lib/serverBackupColumnPrefs';
import {
  InstanceColumnsDropdown,
  type ColumnConfigItem,
} from '../InstanceColumnsDropdown';
import {
  LIST_CONTAINER_VARIANTS,
  LIST_ROW_VARIANTS,
} from '../../../lib/motionPresets';
import { webEffectsReduced } from '../../../theme/webEffects';
import { formatRelativeAge } from '../../../lib/datetimeUtils';
import { openFccConfirmModal } from '../../../lib/fccConfirmModal';
import type { InstanceItem } from '../../../types/instance';
import {
  hasBidirectionalSyncedReplica,
  type PublicStorageTargetOption,
} from '../../../types/cloudBackup';
import type { ServerBackupRecord } from '../../../types/serverBackup';
import type { ServerBackupsApi } from '../../../hooks/useServerBackups';
import {
  CloudBackupDeleteModal,
  CloudReplicaBadges,
} from './CloudReplicaBadges';
import { ServerBackupCreateModal } from './ServerBackupCreateModal';
import {
  ServerBackupPinModal,
  ServerBackupRenameModal,
} from './ServerBackupRenamePinModal';
import { ServerBackupRestoreModal } from './ServerBackupRestoreModal';
import { ServerBackupUploadModal } from './ServerBackupUploadModal';

type VaultSortCol =
  | 'name'
  | 'server'
  | 'sections'
  | 'type'
  | 'version'
  | 'mods'
  | 'size'
  | 'date'
  | 'age';

const VAULT_COLUMN_CONFIG: readonly ColumnConfigItem<ServerBackupVaultColumnKey>[] =
  [
    { key: 'server', labelKey: 'srv_backup_col_server' },
    { key: 'sections', labelKey: 'backup_col_sections' },
    { key: 'type', labelKey: 'backup_col_type' },
    { key: 'version', labelKey: 'instances_col_version' },
    { key: 'mods', labelKey: 'mods_btn' },
    { key: 'size', labelKey: 'backup_col_size' },
    { key: 'date', labelKey: 'backup_col_date' },
    { key: 'age', labelKey: 'backup_col_age' },
  ];

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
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

interface ServerBackupRowMenuProps {
  open: boolean;
  record: ServerBackupRecord | null;
  position: { x: number; y: number };
  onClose: () => void;
  onRestore: (r: ServerBackupRecord) => void;
  onOpenPin: (r: ServerBackupRecord) => void;
  onQuickUnpin: (r: ServerBackupRecord) => void;
  onRename: (r: ServerBackupRecord) => void;
  onDownloadSave: (r: ServerBackupRecord) => void;
  onDownloadConfigs: (r: ServerBackupRecord) => void;
  onDownloadMods: (r: ServerBackupRecord) => void;
  onDelete: (r: ServerBackupRecord) => void;
  t: (key: string, ...args: (string | number)[]) => string;
}

function ServerBackupRowMenu({
  open,
  record,
  position,
  onClose,
  onRestore,
  onOpenPin,
  onQuickUnpin,
  onRename,
  onDownloadSave,
  onDownloadConfigs,
  onDownloadMods,
  onDelete,
  t,
}: ServerBackupRowMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  useDismissibleMenu(open, onClose, menuRef);
  const menuStyle = useClampedMenuStyle(open, position, menuRef);

  if (!record) return null;

  const hasSave = Boolean(record.saveFileName);
  const hasConfigs = Boolean(record.configFileName);
  const hasModsArchive = Boolean(record.modsFileName);

  return (
    <AnimatedContextMenu
      open={open}
      menuRef={menuRef}
      id="srvBackupRowMenu"
      className="instance-row-menu"
      aria-hidden="false"
      style={menuStyle}
    >
      <button
        type="button"
        className="btn instance-row-menu__item btn--with-icon"
        onClick={(ev) => {
          ev.stopPropagation();
          onClose();
          onRestore(record);
        }}
      >
        <IconRotateClockwise size={16} />
        {t('srv_backup_menu_restore')}
      </button>

      {record.pinned ? (
        <>
          <button
            type="button"
            className="btn instance-row-menu__item btn--with-icon"
            onClick={(ev) => {
              ev.stopPropagation();
              onClose();
              onOpenPin(record);
            }}
          >
            <IconPin size={16} />
            {t('srv_backup_menu_edit_pin')}
          </button>
          <button
            type="button"
            className="btn instance-row-menu__item btn--with-icon"
            onClick={(ev) => {
              ev.stopPropagation();
              onClose();
              onQuickUnpin(record);
            }}
          >
            <IconPinnedOff size={16} />
            {t('srv_backup_menu_unpin')}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn instance-row-menu__item btn--with-icon"
          onClick={(ev) => {
            ev.stopPropagation();
            onClose();
            onOpenPin(record);
          }}
        >
          <IconPin size={16} />
          {t('srv_backup_menu_pin')}
        </button>
      )}

      <button
        type="button"
        className="btn instance-row-menu__item btn--with-icon"
        onClick={(ev) => {
          ev.stopPropagation();
          onClose();
          onRename(record);
        }}
      >
        <IconPencil size={16} />
        {t('srv_backup_menu_rename')}
      </button>

      {hasSave && (
        <button
          type="button"
          className="btn instance-row-menu__item btn--with-icon"
          onClick={(ev) => {
            ev.stopPropagation();
            onClose();
            onDownloadSave(record);
          }}
        >
          <IconDownload size={16} />
          {t('srv_backup_menu_download_save')}
        </button>
      )}

      {hasConfigs && (
        <button
          type="button"
          className="btn instance-row-menu__item btn--with-icon"
          onClick={(ev) => {
            ev.stopPropagation();
            onClose();
            onDownloadConfigs(record);
          }}
        >
          <IconFileZip size={16} />
          {t('srv_backup_menu_download_configs')}
        </button>
      )}

      {hasModsArchive && (
        <button
          type="button"
          className="btn instance-row-menu__item btn--with-icon"
          onClick={(ev) => {
            ev.stopPropagation();
            onClose();
            onDownloadMods(record);
          }}
        >
          <IconFileZip size={16} />
          {t('srv_backup_menu_download_mods')}
        </button>
      )}

      <button
        type="button"
        className="btn btn--danger instance-row-menu__item btn--with-icon"
        onClick={(ev) => {
          ev.stopPropagation();
          onClose();
          onDelete(record);
        }}
      >
        <IconTrash size={16} />
        {t('backup_delete_btn')}
      </button>
    </AnimatedContextMenu>
  );
}

interface ServerBackupsVaultSubTabProps {
  api: ServerBackupsApi;
  instances: InstanceItem[];
  storageOptions?: PublicStorageTargetOption[];
  retryingReplicaId?: string | null;
  onRetryReplica?: (replicaId: string) => void;
  headerTabs?: ReactNode;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ServerBackupsVaultSubTab({
  api,
  instances,
  storageOptions = [],
  retryingReplicaId,
  onRetryReplica,
  headerTabs,
  t,
}: ServerBackupsVaultSubTabProps) {
  const reduced = webEffectsReduced();
  const [isTableEntering, setIsTableEntering] = useState<boolean>(!reduced);

  useEffect(() => {
    if (!isTableEntering) return;
    const timer = window.setTimeout(() => {
      setIsTableEntering(false);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [isTableEntering]);

  const vaultColumns = useColumnPrefs(serverBackupVaultColumnPrefs);
  const visibleColumns = vaultColumns.order.filter(
    (key) => vaultColumns.columns[key] !== false,
  );

  const [search, setSearch] = useState('');
  const [serverFilter, setServerFilter] = useState('all');
  const [sectionFilter, setSectionFilter] = useState('all');
  const [triggerFilter, setTriggerFilter] = useState('all');
  const [pinnedOnly, setPinnedOnly] = useState(false);

  const [sortCol, setSortCol] = useState<VaultSortCol>('date');
  const [sortAsc, setSortAsc] = useState(false);
  const [pageSize, setPageSize] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('fcc_srv_backup_page_size');
        if (saved) {
          const parsed = parseInt(saved, 10);
          if ([10, 15, 25, 50].includes(parsed)) return parsed;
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
      localStorage.setItem('fcc_srv_backup_page_size', String(newSize));
    } catch {
      // ignore
    }
  };

  const [createOpen, setCreateOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [droppedFiles, setDroppedFiles] = useState<File[]>([]);
  const [isUploadDragOver, setIsUploadDragOver] = useState(false);
  const [renameTarget, setRenameTarget] = useState<ServerBackupRecord | null>(
    null,
  );
  const [pinTarget, setPinTarget] = useState<ServerBackupRecord | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<ServerBackupRecord | null>(
    null,
  );

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuRecord, setMenuRecord] = useState<ServerBackupRecord | null>(null);
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 });

  const closeMenu = useCallback(() => setMenuOpen(false), []);

  const serverOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const inst of instances) {
      const id = String(inst.id || '').trim();
      if (id) map.set(id, String(inst.name || id));
    }
    for (const rec of api.records) {
      if (!map.has(rec.sourceInstanceId)) {
        map.set(rec.sourceInstanceId, rec.sourceServerName);
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [instances, api.records]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return api.records.filter((r) => {
      if (serverFilter !== 'all' && r.sourceInstanceId !== serverFilter)
        return false;
      if (pinnedOnly && !r.pinned) return false;
      if (triggerFilter !== 'all' && r.triggerType !== triggerFilter)
        return false;
      if (sectionFilter !== 'all') {
        if (
          !r.sections.includes(
            sectionFilter as
              | 'save'
              | 'mod_config'
              | 'mods_full'
              | 'server_config',
          )
        ) {
          return false;
        }
      }
      if (q) {
        const hay =
          `${r.displayName} ${r.sourceServerName} ${r.pinNote} ${r.factorioVersion ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    api.records,
    search,
    serverFilter,
    pinnedOnly,
    triggerFilter,
    sectionFilter,
  ]);

  const sorted = useMemo(() => {
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortCol) {
        case 'name':
          cmp = a.displayName.localeCompare(b.displayName);
          break;
        case 'server':
          cmp = a.sourceServerName.localeCompare(b.sourceServerName);
          break;
        case 'sections':
          cmp = a.sections.join(',').localeCompare(b.sections.join(','));
          break;
        case 'type':
          cmp = a.triggerType.localeCompare(b.triggerType);
          break;
        case 'version':
          cmp = (a.factorioVersion || '').localeCompare(
            b.factorioVersion || '',
            undefined,
            { numeric: true },
          );
          break;
        case 'mods':
          cmp = a.modsCount - b.modsCount;
          break;
        case 'size':
          cmp = a.totalSizeBytes - b.totalSizeBytes;
          break;
        case 'age':
          cmp =
            (new Date(b.createdAt).getTime() || 0) -
            (new Date(a.createdAt).getTime() || 0);
          break;
        case 'date':
        default:
          cmp =
            (new Date(a.createdAt).getTime() || 0) -
            (new Date(b.createdAt).getTime() || 0);
          break;
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [filtered, sortCol, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginated = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, safePage, pageSize]);

  const handleSort = (col: VaultSortCol) => {
    if (sortCol === col) {
      setSortAsc((p) => !p);
    } else {
      setSortCol(col);
      setSortAsc(
        col === 'name' ||
          col === 'server' ||
          col === 'sections' ||
          col === 'type' ||
          col === 'age',
      );
    }
  };

  const sortThClass = (col: VaultSortCol) =>
    [
      'backup-sort-th',
      sortCol === col ? 'backup-sort-th--active' : '',
      sortCol === col && sortAsc ? 'backup-sort-th--asc' : '',
    ]
      .filter(Boolean)
      .join(' ');

  const onRowClick = (
    rec: ServerBackupRecord,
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
    setMenuRecord(rec);
    setMenuPos({ x, y });
    setMenuOpen(true);
  };

  const [deleteChoiceTarget, setDeleteChoiceTarget] =
    useState<ServerBackupRecord | null>(null);

  const confirmDelete = (rec: ServerBackupRecord) => {
    if (
      rec.hasLocalFiles !== false &&
      hasBidirectionalSyncedReplica(rec.cloudReplicas)
    ) {
      setDeleteChoiceTarget(rec);
      return;
    }
    const msg = rec.pinned
      ? `${t('srv_backup_delete_pinned_warn')}\n\n${rec.displayName}`
      : `${t('backup_delete_confirm_msg')}\n\n${rec.displayName}`;
    openFccConfirmModal({
      title: t('backup_delete_confirm_title'),
      message: msg,
      confirmLabel: t('backup_delete_btn'),
      cancelLabel: t('common_cancel'),
      variant: 'danger',
      onConfirm: () => {
        void api.deleteBackup(rec, 'everywhere');
      },
    });
  };

  const renderTriggerBadge = (
    triggerType: ServerBackupRecord['triggerType'],
  ) => {
    const keyMap: Record<ServerBackupRecord['triggerType'], string> = {
      scheduled: 'srv_backup_trig_scheduled',
      manual: 'backup_type_manual',
      uploaded: 'backup_type_uploaded',
      on_stop: 'srv_backup_trig_on_stop',
      pre_maintenance: 'srv_backup_trig_pre_maint',
      pre_restore: 'srv_backup_trig_pre_restore',
    };
    const cls =
      triggerType === 'uploaded'
        ? 'backup-tab__type-badge--uploaded'
        : triggerType === 'manual'
          ? 'backup-tab__type-badge--manual'
          : 'backup-tab__type-badge--auto';
    return (
      <span className={`backup-tab__type-badge ${cls}`}>
        {t(keyMap[triggerType] || 'backup_type_auto')}
      </span>
    );
  };

  const renderSectionLabels = (sections: ServerBackupRecord['sections']) => {
    const hasFullMods = sections.includes('mods_full');
    const visible = hasFullMods
      ? sections.filter((s) => s !== 'mod_config')
      : sections;
    const map: Record<string, string> = {
      save: t('srv_backup_tag_save'),
      mod_config: t('srv_backup_tag_mods'),
      mods_full: t('srv_backup_tag_mods_full'),
      server_config: t('srv_backup_tag_config'),
    };
    return visible.map((s) => map[s] || s).join(', ');
  };

  return (
    <div className="access-layout backup-tab-layout">
      <CloudBackupDeleteModal
        opened={Boolean(deleteChoiceTarget)}
        backupLabel={deleteChoiceTarget?.displayName || ''}
        pinned={deleteChoiceTarget?.pinned}
        onClose={() => setDeleteChoiceTarget(null)}
        onConfirm={(scope) => {
          const target = deleteChoiceTarget;
          setDeleteChoiceTarget(null);
          if (target) void api.deleteBackup(target, scope);
        }}
        t={t}
      />

      <ServerBackupCreateModal
        opened={createOpen}
        onClose={() => setCreateOpen(false)}
        instances={instances}
        storageOptions={storageOptions}
        running={api.runningManual}
        onSubmit={api.runManualBackup}
        t={t}
      />

      <ServerBackupUploadModal
        opened={uploadOpen}
        onClose={() => {
          setUploadOpen(false);
          setDroppedFiles([]);
        }}
        instances={instances}
        defaultInstanceId={serverFilter}
        initialFiles={droppedFiles}
        uploading={api.uploading}
        onSubmit={api.uploadBackup}
        t={t}
      />

      <ServerBackupRenameModal
        opened={Boolean(renameTarget)}
        record={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSave={api.renameBackup}
        t={t}
      />

      <ServerBackupPinModal
        opened={Boolean(pinTarget)}
        record={pinTarget}
        onClose={() => setPinTarget(null)}
        onSave={api.setPin}
        t={t}
      />

      <ServerBackupRestoreModal
        opened={Boolean(restoreTarget)}
        record={restoreTarget}
        instances={instances}
        restoring={api.restoring}
        onInspect={api.inspectForTarget}
        onRestore={api.restoreBackup}
        onClose={() => setRestoreTarget(null)}
        t={t}
      />

      <ServerBackupRowMenu
        open={menuOpen}
        record={menuRecord}
        position={menuPos}
        onClose={closeMenu}
        onRestore={(r) => setRestoreTarget(r)}
        onOpenPin={(r) => setPinTarget(r)}
        onQuickUnpin={(r) => void api.setPin(r, false, '')}
        onRename={(r) => setRenameTarget(r)}
        onDownloadSave={(r) => void api.downloadPart(r, 'save')}
        onDownloadConfigs={(r) => void api.downloadPart(r, 'configs')}
        onDownloadMods={(r) => void api.downloadPart(r, 'mods')}
        onDelete={confirmDelete}
        t={t}
      />

      {/* Подвкладки слева + тулбар справа */}
      <div className="maintenance-tab__header backup-tab__header">
        {headerTabs}
        <div className="access-users-bar backup-bar" role="toolbar">
          <SearchField
            type="search"
            id="srvBackupSearchInput"
            className="access-users-bar__search"
            placeholder={t('search_placeholder')}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setCurrentPage(1);
            }}
          />

          <div className="access-users-bar__filters">
            <select
              className="access-users-bar__select"
              value={serverFilter}
              onChange={(e) => {
                setServerFilter(e.target.value);
                setCurrentPage(1);
              }}
            >
              <option value="all">{t('srv_backup_filter_all_servers')}</option>
              {serverOptions.map((srv) => (
                <option key={srv.id} value={srv.id}>
                  {srv.name}
                </option>
              ))}
            </select>

            <select
              className="access-users-bar__select"
              value={sectionFilter}
              onChange={(e) => {
                setSectionFilter(e.target.value);
                setCurrentPage(1);
              }}
            >
              <option value="all">{t('srv_backup_filter_all_sections')}</option>
              <option value="save">{t('srv_backup_tag_save')}</option>
              <option value="mod_config">{t('srv_backup_tag_mods')}</option>
              <option value="mods_full">{t('srv_backup_tag_mods_full')}</option>
              <option value="server_config">
                {t('srv_backup_tag_config')}
              </option>
            </select>

            <select
              className="access-users-bar__select"
              value={triggerFilter}
              onChange={(e) => {
                setTriggerFilter(e.target.value);
                setCurrentPage(1);
              }}
            >
              <option value="all">{t('backup_filter_all_types')}</option>
              <option value="scheduled">
                {t('srv_backup_trig_scheduled')}
              </option>
              <option value="manual">{t('backup_type_manual')}</option>
              <option value="uploaded">{t('backup_type_uploaded')}</option>
              <option value="on_stop">{t('srv_backup_trig_on_stop')}</option>
              <option value="pre_maintenance">
                {t('srv_backup_trig_pre_maint')}
              </option>
              <option value="pre_restore">
                {t('srv_backup_trig_pre_restore')}
              </option>
            </select>

            <button
              type="button"
              aria-pressed={pinnedOnly}
              aria-label={`${t('srv_backup_filter_pinned_only')} (${api.pinnedCount})`}
              className={`srv-bkp-toggle-pill ${pinnedOnly ? 'srv-bkp-toggle-pill--active' : ''}`}
              style={{ width: 34, height: 34, padding: 0 }}
              onClick={() => {
                setPinnedOnly((v) => !v);
                setCurrentPage(1);
              }}
              title={`${t('srv_backup_filter_pinned_only')} (${api.pinnedCount})`}
            >
              <IconPin size={16} />
            </button>
          </div>

          <RefreshButton
            id="btnSrvBackupRefresh"
            title={t('web_refresh')}
            aria-label={t('web_refresh')}
            onClick={() => void api.reload()}
          />

          <div className="access-users-bar__actions">
            <span
              className="backup-tab__size-badge srv-bkp-vault-size-pill"
              title={t('srv_backup_vault_total_hint')}
            >
              {formatBytes(api.totalVaultBytes)}
            </span>

            <button
              type="button"
              id="btnSrvBackupCreate"
              className="btn btn--toolbar-icon backup-tab__icon-action-btn"
              disabled={api.runningManual || instances.length === 0}
              title={
                api.runningManual
                  ? t('backup_creating_label')
                  : t('srv_backup_create_btn')
              }
              aria-label={
                api.runningManual
                  ? t('backup_creating_label')
                  : t('srv_backup_create_btn')
              }
              onClick={() => setCreateOpen(true)}
            >
              {api.runningManual ? (
                <div className="spinner spinner--sm" />
              ) : (
                <IconPlus size={18} />
              )}
            </button>

            <button
              type="button"
              id="btnSrvBackupUpload"
              className="btn access-users-bar__create-btn"
              disabled={api.uploading || instances.length === 0}
              onClick={() => {
                setDroppedFiles([]);
                setUploadOpen(true);
              }}
              title={t('backup_upload_btn')}
            >
              {api.uploading ? (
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
              idPrefix="SrvBackupVault"
              config={VAULT_COLUMN_CONFIG}
              columns={vaultColumns.columns}
              order={vaultColumns.order}
              onToggleColumn={vaultColumns.setColumn}
              onMoveColumn={vaultColumns.moveColumn}
              onReset={vaultColumns.resetColumns}
              t={t}
            />
          </div>
        </div>
      </div>

      {/* Таблица (с поддержкой Drag & Drop архивов .zip) */}
      <div
        className={
          'table-wrap table-wrap--motion-list backup-tab__table-wrap fcc-drop-target' +
          (isUploadDragOver ? ' is-drag-over' : '')
        }
        onDragOver={(ev) => {
          if (instances.length > 0 && ev.dataTransfer.types.includes('Files')) {
            ev.preventDefault();
            setIsUploadDragOver(true);
          }
        }}
        onDragEnter={(ev) => {
          if (instances.length > 0 && ev.dataTransfer.types.includes('Files')) {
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
          if (instances.length === 0) return;
          const zips = Array.from(ev.dataTransfer.files).filter((f) =>
            f.name.toLowerCase().endsWith('.zip'),
          );
          if (zips.length > 0) {
            setDroppedFiles(zips.slice(0, 3));
            setUploadOpen(true);
          }
        }}
      >
        {isUploadDragOver && (
          <div className="fcc-drop-overlay">
            <IconUpload size={32} className="fcc-drop-overlay__icon" />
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
          {filtered.length === 0 ? (
            <div className="backup-tab__empty-state">
              <div className="backup-tab__empty-icon-wrap">
                <IconArchive size={36} />
              </div>
              <span className="backup-tab__empty-title">
                {api.records.length === 0
                  ? t('srv_backup_list_empty')
                  : t('instances_search_no_results')}
              </span>
            </div>
          ) : (
            <table
              className="data backup-tab__table"
              id="tblServerBackups"
              style={{ width: '100%' }}
            >
              <thead>
                <tr>
                  <th
                    style={{ textAlign: 'left' }}
                    className={sortThClass('name')}
                    aria-sort={
                      sortCol === 'name'
                        ? sortAsc
                          ? 'ascending'
                          : 'descending'
                        : undefined
                    }
                    onClick={() => handleSort('name')}
                  >
                    {t('backup_col_name')}
                  </th>
                  {visibleColumns.map((key) => {
                    switch (key) {
                      case 'server':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'left' }}
                            className={sortThClass('server')}
                            aria-sort={
                              sortCol === 'server'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('server')}
                          >
                            {t('srv_backup_col_server')}
                          </th>
                        );
                      case 'sections':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'center' }}
                            className={sortThClass('sections')}
                            aria-sort={
                              sortCol === 'sections'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('sections')}
                          >
                            {t('backup_col_sections')}
                          </th>
                        );
                      case 'type':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'center' }}
                            className={sortThClass('type')}
                            aria-sort={
                              sortCol === 'type'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('type')}
                          >
                            {t('backup_col_type')}
                          </th>
                        );
                      case 'version':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'center' }}
                            className={sortThClass('version')}
                            aria-sort={
                              sortCol === 'version'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('version')}
                          >
                            {t('instances_col_version')}
                          </th>
                        );
                      case 'mods':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'center' }}
                            className={sortThClass('mods')}
                            aria-sort={
                              sortCol === 'mods'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('mods')}
                          >
                            {t('mods_btn')}
                          </th>
                        );
                      case 'size':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'center' }}
                            className={sortThClass('size')}
                            aria-sort={
                              sortCol === 'size'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('size')}
                          >
                            {t('backup_col_size')}
                          </th>
                        );
                      case 'date':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'center' }}
                            className={sortThClass('date')}
                            aria-sort={
                              sortCol === 'date'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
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
                            className={sortThClass('age')}
                            aria-sort={
                              sortCol === 'age'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('age')}
                          >
                            {t('backup_col_age')}
                          </th>
                        );
                    }
                  })}
                </tr>
              </thead>
              <motion.tbody
                id="tblServerBackupsBody"
                variants={reduced ? undefined : LIST_CONTAINER_VARIANTS}
                initial={reduced ? false : 'hidden'}
                animate={reduced ? undefined : 'show'}
                onAnimationComplete={() => setIsTableEntering(false)}
              >
                {paginated.map((rec) => {
                  const isSelected = menuOpen && menuRecord?.id === rec.id;
                  return (
                    <motion.tr
                      key={rec.id}
                      className={`backup-tab__row ${isSelected ? 'backup-tab__row--selected' : ''}`}
                      variants={reduced ? undefined : LIST_ROW_VARIANTS}
                      onClick={(ev) => onRowClick(rec, ev.currentTarget, ev)}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        onRowClick(rec, ev.currentTarget, ev);
                      }}
                    >
                      <td className="backup-tab__cell">
                        <div className="backup-tab__file-header">
                          <button
                            type="button"
                            className={`srv-bkp-pin-btn ${rec.pinned ? 'srv-bkp-pin-btn--pinned' : ''}`}
                            title={
                              rec.pinned
                                ? rec.pinNote || t('srv_backup_pinned_tooltip')
                                : t('srv_backup_menu_pin')
                            }
                            onClick={(ev) => {
                              ev.stopPropagation();
                              if (rec.pinned) {
                                void api.setPin(rec, false, '');
                              } else {
                                setPinTarget(rec);
                              }
                            }}
                          >
                            <IconPin size={16} />
                          </button>
                          <span className="backup-tab__file-name">
                            {rec.displayName}
                          </span>
                          {rec.pinNote && (
                            <span
                              className="backup-tab__badge-latest"
                              title={rec.pinNote}
                            >
                              {rec.pinNote}
                            </span>
                          )}
                          <CloudReplicaBadges
                            hasLocalFiles={rec.hasLocalFiles}
                            replicas={rec.cloudReplicas}
                            retryingId={retryingReplicaId}
                            onRetry={onRetryReplica}
                            t={t}
                          />
                        </div>
                      </td>

                      {visibleColumns.map((key) => {
                        switch (key) {
                          case 'server':
                            return (
                              <td key={key} className="backup-tab__cell">
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 5,
                                  }}
                                >
                                  <span>{rec.sourceServerName}</span>
                                  {!rec.sourceServerExists && (
                                    <span
                                      style={{
                                        fontSize: '0.74rem',
                                        opacity: 0.65,
                                      }}
                                    >
                                      ({t('srv_backup_server_deleted_badge')})
                                    </span>
                                  )}
                                </span>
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
                                  {renderSectionLabels(rec.sections)}
                                </div>
                              </td>
                            );
                          case 'type':
                            return (
                              <td
                                key={key}
                                className="backup-tab__cell"
                                style={{ textAlign: 'center' }}
                              >
                                {renderTriggerBadge(rec.triggerType)}
                              </td>
                            );
                          case 'version':
                            return (
                              <td
                                key={key}
                                className="backup-tab__cell"
                                style={{ textAlign: 'center' }}
                              >
                                <span>{rec.factorioVersion || '—'}</span>
                              </td>
                            );
                          case 'mods':
                            return (
                              <td
                                key={key}
                                className="backup-tab__cell"
                                style={{ textAlign: 'center' }}
                              >
                                <span>
                                  {rec.modsCount > 0 ? rec.modsCount : '—'}
                                </span>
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
                                  {formatBytes(rec.totalSizeBytes)}
                                </span>
                              </td>
                            );
                          case 'date':
                            return (
                              <td
                                key={key}
                                className="backup-tab__cell"
                                style={{ textAlign: 'center' }}
                              >
                                <span className="backup-tab__file-date">
                                  {formatDate(rec.createdAt)}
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
                                  {formatRelativeAge(rec.createdAt)}
                                </span>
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

        {sorted.length > 0 && (
          <div className="backup-tab__pagination">
            <div className="backup-tab__pagination-left">
              <span className="backup-tab__pagination-info">
                {(safePage - 1) * pageSize + 1}–
                {Math.min(safePage * pageSize, sorted.length)} of{' '}
                {sorted.length}
              </span>
              <div className="backup-tab__page-size-picker">
                <span className="backup-tab__page-size-label">
                  {t('page_size_label')}
                </span>
                {[10, 15, 25, 50].map((sz) => (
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
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  title={t('pagination_prev')}
                >
                  <IconChevronLeft size={16} />
                </button>
                {Array.from({ length: totalPages }, (_, i) => i + 1).map(
                  (p) => (
                    <button
                      key={p}
                      type="button"
                      className={`backup-tab__page-btn ${p === safePage ? 'backup-tab__page-btn--active' : ''}`}
                      onClick={() => setCurrentPage(p)}
                    >
                      {p}
                    </button>
                  ),
                )}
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
  );
}
