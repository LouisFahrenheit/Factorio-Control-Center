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
  IconClock,
  IconPlus,
  IconPlayerPause,
  IconPlayerPlay,
  IconPencil,
  IconTrash,
  IconLock,
} from '@tabler/icons-react';
import { SearchField } from '../../SearchField';
import { RefreshButton } from '../../RefreshButton';
import { FccSwitch } from '../../FccSwitch';
import { AnimatedContextMenu } from '../../AnimatedContextMenu';
import { useClampedMenuStyle } from '../../../hooks/useClampedMenuStyle';
import { useDeferredRowClick } from '../../../hooks/useDeferredRowClick';
import { useDismissibleMenu } from '../../../hooks/useDismissibleMenu';
import { useColumnPrefs } from '../../../hooks/useColumnPrefs';
import {
  serverBackupPolicyColumnPrefs,
  type ServerBackupPolicyColumnKey,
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
import { openFccConfirmModal } from '../../../lib/fccConfirmModal';
import type { InstanceItem } from '../../../types/instance';
import type { PublicStorageTargetOption } from '../../../types/cloudBackup';
import type { ServerBackupPolicy } from '../../../types/serverBackup';
import type { ServerBackupsApi } from '../../../hooks/useServerBackups';
import { ServerBackupPolicyModal } from './ServerBackupPolicyModal';

type PolicySortCol =
  | 'active'
  | 'name'
  | 'target'
  | 'schedule'
  | 'retention'
  | 'lastRun'
  | 'nextRun';

const POLICY_COLUMN_CONFIG: readonly ColumnConfigItem<ServerBackupPolicyColumnKey>[] =
  [
    { key: 'target', labelKey: 'srv_backup_col_target' },
    { key: 'schedule', labelKey: 'backup_schedule_section_title' },
    { key: 'retention', labelKey: 'srv_backup_retention_short' },
    { key: 'lastRun', labelKey: 'backup_auto_last_run' },
    { key: 'nextRun', labelKey: 'backup_auto_next_run' },
  ];

function formatDate(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

interface PolicyRowMenuProps {
  open: boolean;
  policy: ServerBackupPolicy | null;
  position: { x: number; y: number };
  onClose: () => void;
  onRunNow: (p: ServerBackupPolicy) => void;
  onEdit: (p: ServerBackupPolicy) => void;
  onDelete: (p: ServerBackupPolicy) => void;
  t: (key: string, ...args: (string | number)[]) => string;
}

function PolicyRowMenu({
  open,
  policy,
  position,
  onClose,
  onRunNow,
  onEdit,
  onDelete,
  t,
}: PolicyRowMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  useDismissibleMenu(open, onClose, menuRef);
  const menuStyle = useClampedMenuStyle(open, position, menuRef);

  if (!policy) return null;

  return (
    <AnimatedContextMenu
      open={open}
      menuRef={menuRef}
      id="srvBackupPolicyMenu"
      className="instance-row-menu"
      aria-hidden="false"
      style={menuStyle}
    >
      {!policy.readOnlyForCaller && (
        <button
          type="button"
          className="btn instance-row-menu__item btn--with-icon"
          onClick={(ev) => {
            ev.stopPropagation();
            onClose();
            onRunNow(policy);
          }}
        >
          <IconPlayerPlay size={16} />
          {t('srv_backup_policy_run_now')}
        </button>
      )}

      {!policy.readOnlyForCaller && (
        <button
          type="button"
          className="btn instance-row-menu__item btn--with-icon"
          onClick={(ev) => {
            ev.stopPropagation();
            onClose();
            onEdit(policy);
          }}
        >
          <IconPencil size={16} />
          {t('srv_backup_policy_edit_btn')}
        </button>
      )}

      {!policy.readOnlyForCaller && (
        <button
          type="button"
          className="btn btn--danger instance-row-menu__item btn--with-icon"
          onClick={(ev) => {
            ev.stopPropagation();
            onClose();
            onDelete(policy);
          }}
        >
          <IconTrash size={16} />
          {t('backup_delete_btn')}
        </button>
      )}
    </AnimatedContextMenu>
  );
}

interface ServerBackupPoliciesSubTabProps {
  api: ServerBackupsApi;
  instances: InstanceItem[];
  storageOptions?: PublicStorageTargetOption[];
  isAdminUser: boolean;
  headerTabs?: ReactNode;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ServerBackupPoliciesSubTab({
  api,
  instances,
  storageOptions = [],
  isAdminUser,
  headerTabs,
  t,
}: ServerBackupPoliciesSubTabProps) {
  const reduced = webEffectsReduced();
  const [isTableEntering, setIsTableEntering] = useState<boolean>(!reduced);

  useEffect(() => {
    if (!isTableEntering) return;
    const timer = window.setTimeout(() => {
      setIsTableEntering(false);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [isTableEntering]);

  const policyColumns = useColumnPrefs(serverBackupPolicyColumnPrefs);
  const visibleColumns = policyColumns.order.filter(
    (key) => policyColumns.columns[key] !== false,
  );

  const [search, setSearch] = useState('');
  const [targetFilter, setTargetFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'enabled' | 'disabled'
  >('all');
  const [sortCol, setSortCol] = useState<PolicySortCol>('name');
  const [sortAsc, setSortAsc] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ServerBackupPolicy | null>(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPolicy, setMenuPolicy] = useState<ServerBackupPolicy | null>(null);
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 });

  const closeMenu = useCallback(() => setMenuOpen(false), []);

  const nameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const inst of instances) {
      map.set(String(inst.id), String(inst.name || inst.id));
    }
    return map;
  }, [instances]);

  const sortedInstances = useMemo(
    () =>
      [...instances].sort((a, b) =>
        String(a.name || a.id).localeCompare(String(b.name || b.id)),
      ),
    [instances],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return api.policies.filter((p) => {
      if (q && !p.name.toLowerCase().includes(q)) return false;
      if (statusFilter === 'enabled' && !p.enabled) return false;
      if (statusFilter === 'disabled' && p.enabled) return false;
      if (targetFilter === 'panel') {
        if (p.targetMode !== 'panel') return false;
      } else if (targetFilter === 'all_servers') {
        if (p.targetMode !== 'all') return false;
      } else if (targetFilter !== 'all') {
        if (p.targetMode === 'panel') return false;
        if (
          p.targetMode === 'selected' &&
          !p.instanceIds.includes(targetFilter)
        ) {
          return false;
        }
        if (
          p.targetMode === 'all' &&
          p.excludeInstanceIds.includes(targetFilter)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [api.policies, search, statusFilter, targetFilter]);

  const renderScopeCell = (pol: ServerBackupPolicy) => {
    if (pol.targetMode === 'panel') {
      return (
        <span style={{ fontWeight: 500 }}>{t('srv_backup_scope_panel')}</span>
      );
    }
    if (pol.targetMode === 'all') {
      const label =
        pol.excludeInstanceIds.length > 0
          ? `${t('srv_backup_scope_all')} (−${pol.excludeInstanceIds.length})`
          : t('srv_backup_scope_all');
      return <span>{label}</span>;
    }
    const labels = pol.instanceIds.map((id) => nameById.get(id) || id);
    const text =
      labels.length <= 2
        ? labels.join(', ')
        : `${labels.slice(0, 2).join(', ')} +${labels.length - 2}`;
    return <span>{text}</span>;
  };

  const renderScheduleSummary = (pol: ServerBackupPolicy) => {
    const parts: string[] = [];
    if (pol.scheduleType === 'interval') {
      if (pol.intervalMinutes % 60 === 0 && pol.intervalMinutes >= 120) {
        parts.push(
          `${pol.intervalMinutes / 60} ${t('backup_auto_interval_unit')}`,
        );
      } else {
        parts.push(t('srv_backup_every_n_min', pol.intervalMinutes));
      }
    } else if (pol.scheduleType === 'daily_schedule') {
      parts.push(`${pol.timeHhmm}${pol.timezone ? ` (${pol.timezone})` : ''}`);
    } else {
      parts.push(t('srv_backup_sched_events_only'));
    }
    if (pol.targetMode !== 'panel') {
      if (pol.triggerOnServerStop) parts.push(t('srv_backup_trig_on_stop'));
      if (pol.triggerBeforeMaintenance)
        parts.push(t('srv_backup_trig_pre_maint'));
    }
    return parts.join(' • ');
  };

  const renderRetentionSummary = (pol: ServerBackupPolicy) => {
    const parts: string[] = [];
    if (pol.maxCountPerServer > 0) {
      parts.push(`${pol.maxCountPerServer} ${t('backup_auto_max_count_unit')}`);
    }
    if (pol.maxAgeDays) {
      parts.push(`${pol.maxAgeDays} ${t('srv_backup_days_unit')}`);
    }
    if (pol.maxTotalSizeMbPerServer) {
      parts.push(`${pol.maxTotalSizeMbPerServer} MB`);
    }
    return parts.length > 0 ? parts.join(' / ') : '∞';
  };

  const handleSort = (col: PolicySortCol) => {
    if (sortCol === col) {
      setSortAsc((p) => !p);
    } else {
      setSortCol(col);
      setSortAsc(col !== 'active' && col !== 'lastRun');
    }
  };

  const sortThClass = (col: PolicySortCol) =>
    [
      'backup-sort-th',
      sortCol === col ? 'backup-sort-th--active' : '',
      sortCol === col && sortAsc ? 'backup-sort-th--asc' : '',
    ]
      .filter(Boolean)
      .join(' ');

  const sorted = useMemo(() => {
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortCol) {
        case 'active':
          cmp = Number(a.enabled) - Number(b.enabled);
          break;
        case 'target':
          cmp = a.targetMode.localeCompare(b.targetMode);
          break;
        case 'schedule':
          cmp =
            a.scheduleType.localeCompare(b.scheduleType) ||
            a.intervalMinutes - b.intervalMinutes;
          break;
        case 'retention':
          cmp = a.maxCountPerServer - b.maxCountPerServer;
          break;
        case 'lastRun':
          cmp =
            (a.lastRunAt ? new Date(a.lastRunAt).getTime() || 0 : 0) -
            (b.lastRunAt ? new Date(b.lastRunAt).getTime() || 0 : 0);
          break;
        case 'nextRun':
          cmp =
            (a.enabled && a.nextRunAt
              ? new Date(a.nextRunAt).getTime() || 0
              : Number.MAX_SAFE_INTEGER) -
            (b.enabled && b.nextRunAt
              ? new Date(b.nextRunAt).getTime() || 0
              : Number.MAX_SAFE_INTEGER);
          break;
        case 'name':
        default:
          cmp = a.name.localeCompare(b.name);
          break;
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [filtered, sortCol, sortAsc]);

  const openPolicyMenu = useCallback(
    (pol: ServerBackupPolicy, rowEl: HTMLElement, ev: MouseEvent) => {
      if (pol.readOnlyForCaller) return;
      const x = Number.isFinite(ev.clientX)
        ? Math.round(ev.clientX + 2)
        : Math.round(rowEl.getBoundingClientRect().left + 12);
      const y = Number.isFinite(ev.clientY)
        ? Math.round(ev.clientY + 2)
        : Math.round(rowEl.getBoundingClientRect().bottom + 6);
      setMenuPolicy(pol);
      setMenuPos({ x, y });
      setMenuOpen(true);
    },
    [],
  );

  const { handleRowClick, handleRowContextMenu, cancelPendingClick } =
    useDeferredRowClick<ServerBackupPolicy, HTMLTableRowElement>(
      openPolicyMenu,
    );

  const editablePolicies = useMemo(
    () => api.policies.filter((p) => !p.readOnlyForCaller),
    [api.policies],
  );
  const enabledEditablePolicies = useMemo(
    () => editablePolicies.filter((p) => p.enabled),
    [editablePolicies],
  );
  const hasAnyEnabledPolicy = enabledEditablePolicies.length > 0;

  const confirmToggleAllPolicies = () => {
    if (editablePolicies.length === 0) return;
    if (hasAnyEnabledPolicy) {
      openFccConfirmModal({
        title: t('srv_backup_policies_pause_all_title'),
        message: t(
          'srv_backup_policies_pause_all_msg',
          enabledEditablePolicies.length,
        ),
        confirmLabel: t('srv_backup_policies_pause_all_btn'),
        cancelLabel: t('common_cancel'),
        onConfirm: () => {
          void api.toggleAllPoliciesEnabled(enabledEditablePolicies, false);
        },
      });
    } else {
      openFccConfirmModal({
        title: t('srv_backup_policies_enable_all_title'),
        message: t(
          'srv_backup_policies_enable_all_msg',
          editablePolicies.length,
        ),
        confirmLabel: t('srv_backup_policies_enable_all_btn'),
        cancelLabel: t('common_cancel'),
        onConfirm: () => {
          void api.toggleAllPoliciesEnabled(editablePolicies, true);
        },
      });
    }
  };

  const confirmDelete = (pol: ServerBackupPolicy) => {
    openFccConfirmModal({
      title: t('srv_backup_policy_delete_title'),
      message: `${t('srv_backup_policy_delete_msg')}\n\n${pol.name}`,
      confirmLabel: t('backup_delete_btn'),
      cancelLabel: t('common_cancel'),
      variant: 'danger',
      onConfirm: () => {
        void api.deletePolicy(pol);
      },
    });
  };

  return (
    <div className="access-layout backup-tab-layout">
      <ServerBackupPolicyModal
        opened={modalOpen}
        editing={editing}
        isAdminUser={isAdminUser}
        instances={instances}
        storageOptions={storageOptions}
        saving={api.policyBusy}
        onClose={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        onSave={api.savePolicy}
        t={t}
      />

      <PolicyRowMenu
        open={menuOpen}
        policy={menuPolicy}
        position={menuPos}
        onClose={closeMenu}
        onRunNow={(p) => void api.runPolicyNow(p)}
        onEdit={(p) => {
          setEditing(p);
          setModalOpen(true);
        }}
        onDelete={confirmDelete}
        t={t}
      />

      <div className="maintenance-tab__header backup-tab__header">
        {headerTabs}
        <div className="access-users-bar backup-bar" role="toolbar">
          <SearchField
            type="search"
            id="srvBackupPolicySearch"
            className="access-users-bar__search"
            placeholder={t('search_placeholder')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />

          <div className="access-users-bar__filters">
            <select
              id="srvBackupPolicyTargetFilter"
              className="access-users-bar__select"
              value={targetFilter}
              onChange={(e) => setTargetFilter(e.target.value)}
              aria-label={t('srv_backup_col_target')}
            >
              <option value="all">
                {t('srv_backup_policy_filter_all_targets')}
              </option>
              {isAdminUser && (
                <option value="panel">{t('srv_backup_scope_panel')}</option>
              )}
              <option value="all_servers">{t('srv_backup_scope_all')}</option>
              {sortedInstances.map((inst) => (
                <option key={inst.id} value={inst.id}>
                  {inst.name || inst.id}
                </option>
              ))}
            </select>

            <select
              id="srvBackupPolicyStatusFilter"
              className="access-users-bar__select"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(
                  e.target.value as 'all' | 'enabled' | 'disabled',
                )
              }
              aria-label={t('maintenance_col_status')}
            >
              <option value="all">{t('maintenance_filter_all_status')}</option>
              <option value="enabled">
                {t('srv_backup_policy_filter_enabled')}
              </option>
              <option value="disabled">
                {t('srv_backup_policy_filter_disabled')}
              </option>
            </select>
          </div>

          <RefreshButton
            id="btnSrvBackupPoliciesRefresh"
            title={t('web_refresh')}
            aria-label={t('web_refresh')}
            onClick={() => void api.reload()}
          />

          <div className="access-users-bar__actions">
            <button
              type="button"
              id="btnSrvBackupPoliciesToggleAll"
              className="btn access-users-bar__create-btn"
              disabled={api.policyBusy || editablePolicies.length === 0}
              onClick={confirmToggleAllPolicies}
            >
              {hasAnyEnabledPolicy ? (
                <>
                  <IconPlayerPause size={16} />
                  <span>{t('srv_backup_policies_pause_all_btn')}</span>
                </>
              ) : (
                <>
                  <IconPlayerPlay size={16} />
                  <span>{t('srv_backup_policies_enable_all_btn')}</span>
                </>
              )}
            </button>

            <button
              type="button"
              id="btnSrvBackupPolicyCreate"
              className="btn access-users-bar__create-btn"
              disabled={!isAdminUser && instances.length === 0}
              onClick={() => {
                setEditing(null);
                setModalOpen(true);
              }}
            >
              <IconPlus size={17} />
              <span>{t('srv_backup_policy_create_btn')}</span>
            </button>

            <InstanceColumnsDropdown
              idPrefix="SrvBackupPolicy"
              config={POLICY_COLUMN_CONFIG}
              columns={policyColumns.columns}
              order={policyColumns.order}
              onToggleColumn={policyColumns.setColumn}
              onMoveColumn={policyColumns.moveColumn}
              onReset={policyColumns.resetColumns}
              t={t}
            />
          </div>
        </div>
      </div>

      <div className="table-wrap table-wrap--motion-list backup-tab__table-wrap">
        <div
          className={`backup-tab__table-container ${isTableEntering ? 'backup-tab__table-container--entering' : ''}`}
        >
          {sorted.length === 0 ? (
            <div className="backup-tab__empty-state">
              <div className="backup-tab__empty-icon-wrap">
                <IconClock size={36} />
              </div>
              <span className="backup-tab__empty-title">
                {api.policies.length === 0
                  ? t('srv_backup_policies_empty')
                  : t('instances_search_no_results')}
              </span>
            </div>
          ) : (
            <table
              className="data backup-tab__table"
              id="tblServerBackupPolicies"
              style={{ width: '100%' }}
            >
              <thead>
                <tr>
                  <th
                    style={{ textAlign: 'center', width: 90 }}
                    className={sortThClass('active')}
                    aria-sort={
                      sortCol === 'active'
                        ? sortAsc
                          ? 'ascending'
                          : 'descending'
                        : undefined
                    }
                    onClick={() => handleSort('active')}
                  >
                    {t('srv_backup_col_active')}
                  </th>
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
                      case 'target':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'left' }}
                            className={sortThClass('target')}
                            aria-sort={
                              sortCol === 'target'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('target')}
                          >
                            {t('srv_backup_col_target')}
                          </th>
                        );
                      case 'schedule':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'left' }}
                            className={sortThClass('schedule')}
                            aria-sort={
                              sortCol === 'schedule'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('schedule')}
                          >
                            {t('backup_schedule_section_title')}
                          </th>
                        );
                      case 'retention':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'center' }}
                            className={sortThClass('retention')}
                            aria-sort={
                              sortCol === 'retention'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('retention')}
                          >
                            {t('srv_backup_retention_short')}
                          </th>
                        );
                      case 'lastRun':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'center' }}
                            className={sortThClass('lastRun')}
                            aria-sort={
                              sortCol === 'lastRun'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('lastRun')}
                          >
                            {t('backup_auto_last_run')}
                          </th>
                        );
                      case 'nextRun':
                        return (
                          <th
                            key={key}
                            style={{ textAlign: 'center' }}
                            className={sortThClass('nextRun')}
                            aria-sort={
                              sortCol === 'nextRun'
                                ? sortAsc
                                  ? 'ascending'
                                  : 'descending'
                                : undefined
                            }
                            onClick={() => handleSort('nextRun')}
                          >
                            {t('backup_auto_next_run')}
                          </th>
                        );
                    }
                  })}
                </tr>
              </thead>
              <motion.tbody
                id="tblServerBackupPoliciesBody"
                variants={reduced ? undefined : LIST_CONTAINER_VARIANTS}
                initial={reduced ? false : 'hidden'}
                animate={reduced ? undefined : 'show'}
                onAnimationComplete={() => setIsTableEntering(false)}
              >
                {sorted.map((pol) => {
                  const isRunningThis = api.runningPolicyId === pol.id;
                  const isSelected = menuOpen && menuPolicy?.id === pol.id;
                  return (
                    <motion.tr
                      key={pol.id}
                      className={`backup-tab__row ${isSelected ? 'backup-tab__row--selected' : ''}`}
                      variants={reduced ? undefined : LIST_ROW_VARIANTS}
                      onClick={(ev) =>
                        handleRowClick(pol, ev.currentTarget, ev)
                      }
                      onContextMenu={(ev) =>
                        handleRowContextMenu(pol, ev.currentTarget, ev)
                      }
                      onDoubleClick={(ev) => {
                        if (pol.readOnlyForCaller) return;
                        ev.preventDefault();
                        cancelPendingClick();
                        setMenuOpen(false);
                        setEditing(pol);
                        setModalOpen(true);
                      }}
                    >
                      <td
                        className="backup-tab__cell"
                        style={{ textAlign: 'center' }}
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        <FccSwitch
                          id={`polSwitch_${pol.id}`}
                          checked={pol.enabled}
                          disabled={pol.readOnlyForCaller}
                          onChange={(next) =>
                            void api.togglePolicyEnabled(pol, next)
                          }
                        />
                      </td>

                      <td className="backup-tab__cell">
                        <div className="backup-tab__file-header">
                          <span className="backup-tab__file-name">
                            {pol.name}
                          </span>
                          {pol.readOnlyForCaller && (
                            <span
                              className="backup-tab__badge-latest"
                              title={t('srv_backup_readonly_global_hint')}
                            >
                              <IconLock size={11} />
                              Read-only
                            </span>
                          )}
                          {isRunningThis && (
                            <div className="spinner spinner--sm" />
                          )}
                        </div>
                      </td>

                      {visibleColumns.map((key) => {
                        switch (key) {
                          case 'target':
                            return (
                              <td key={key} className="backup-tab__cell">
                                {renderScopeCell(pol)}
                              </td>
                            );
                          case 'schedule':
                            return (
                              <td key={key} className="backup-tab__cell">
                                {renderScheduleSummary(pol)}
                              </td>
                            );
                          case 'retention':
                            return (
                              <td
                                key={key}
                                className="backup-tab__cell"
                                style={{ textAlign: 'center' }}
                              >
                                <span className="backup-tab__size-badge">
                                  {renderRetentionSummary(pol)}
                                </span>
                              </td>
                            );
                          case 'lastRun':
                            return (
                              <td
                                key={key}
                                className="backup-tab__cell"
                                style={{ textAlign: 'center' }}
                              >
                                <div
                                  style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                  }}
                                >
                                  <span className="backup-tab__file-date">
                                    {formatDate(pol.lastRunAt)}
                                  </span>
                                  {pol.lastSummary && (
                                    <span
                                      style={{
                                        fontSize: '0.74rem',
                                        opacity: 0.72,
                                      }}
                                    >
                                      {pol.targetMode === 'panel'
                                        ? t(
                                            'srv_backup_policy_panel_summary',
                                            pol.lastSummary.backedUpCount,
                                          )
                                        : t(
                                            'srv_backup_policy_summary_short',
                                            pol.lastSummary.backedUpCount,
                                            pol.lastSummary.skippedCount,
                                          )}
                                    </span>
                                  )}
                                </div>
                              </td>
                            );
                          case 'nextRun':
                            return (
                              <td
                                key={key}
                                className="backup-tab__cell"
                                style={{ textAlign: 'center' }}
                              >
                                <span className="backup-tab__file-date">
                                  {pol.enabled
                                    ? formatDate(pol.nextRunAt)
                                    : '—'}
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
      </div>
    </div>
  );
}
