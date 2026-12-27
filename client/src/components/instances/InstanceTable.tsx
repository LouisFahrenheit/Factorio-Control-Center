import { motion } from 'motion/react';
import { useEffect, useState, type MouseEvent, type RefObject } from 'react';
import {
  formatUptime,
  instanceMaintenanceManualMode,
} from '../../lib/instanceUtils';
import {
  formatInstanceRowStatusLabel,
  resolveInstanceDisplaySave,
  type InstanceSortColumn,
} from '../../lib/instanceListUtils';
import {
  DEFAULT_SERVER_LIST_COLUMN_ORDER,
  type ServerListColumnKey,
  type ServerListColumnVisibility,
} from '../../lib/serverListColumnPrefs';
import type { StatusMode } from '../../lib/statusModePrefs';
import {
  LIST_CONTAINER_VARIANTS,
  LIST_ROW_VARIANTS,
  listWrapVariants,
} from '../../lib/motionPresets';
import { useServerListIconsProbe } from '../../lib/serverListIcons';
import { useDeferredRowClick } from '../../hooks/useDeferredRowClick';
import { useUserShowServerListModBadges } from '../../hooks/useUserShowServerListModBadges';
import { useUserShowServerListSpaceAgeBadge } from '../../hooks/useUserShowServerListSpaceAgeBadge';
import { webEffectsReduced } from '../../theme/webEffects';
import { IconLock } from '@tabler/icons-react';
import { AppIcon } from '../AppIcon';
import { saveDisplayLabel } from '../../lib/saveUtils';
import { InstanceGameVersionCell } from './InstanceGameVersionCell';
import { InstanceListBadges } from './InstanceListBadges';
import {
  InstancePeekModal,
  type InstancePeekModalState,
} from './InstancePeekModal';
import type { InstanceItem } from '../../types/instance';

const SORTABLE_COLUMNS: { key: InstanceSortColumn; labelKey: string }[] = [
  { key: 'name', labelKey: 'instances_col_name' },
  { key: 'save', labelKey: 'instances_col_save' },
  { key: 'type', labelKey: 'instances_col_type' },
  { key: 'port', labelKey: 'instances_col_server_port' },
  { key: 'rconPort', labelKey: 'instances_col_rcon_port' },
  { key: 'version', labelKey: 'instances_col_version' },
  { key: 'mods', labelKey: 'mods_btn' },
  { key: 'online', labelKey: 'instances_col_online' },
  { key: 'uptime', labelKey: 'server_uptime' },
  { key: 'status', labelKey: 'instances_col_status' },
];

function SortableTh({
  col,
  sortColumn,
  sortAsc,
  onSortColumn,
  t,
}: {
  col: (typeof SORTABLE_COLUMNS)[number];
  sortColumn: InstanceSortColumn;
  sortAsc: boolean;
  onSortColumn: (col: InstanceSortColumn) => void;
  t: (key: string) => string;
}) {
  const active = sortColumn === col.key;
  const className = [
    'instances-sort-th',
    active ? 'instances-sort-th--active' : '',
    active && sortAsc ? 'instances-sort-th--asc' : '',
    active && !sortAsc ? 'instances-sort-th--desc' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <th
      data-instances-sort={col.key}
      className={className}
      onClick={() => onSortColumn(col.key)}
    >
      {t(col.labelKey)}
    </th>
  );
}

interface InstanceTableProps {
  rows: InstanceItem[];
  /** Changes when the list should play its enter animation (tab focus, rows set). */
  enterKey: string;
  /** Extra delay before the list wrapper fades in (e.g. post-login shell reveal). */
  listEnterDelay?: number;
  getEffectiveStatus: (item: InstanceItem) => string;
  selectedRowId?: string;
  sortColumn: InstanceSortColumn;
  sortAsc: boolean;
  onSortColumn: (col: InstanceSortColumn) => void;
  onRowClick: (
    item: InstanceItem,
    rowEl: HTMLTableRowElement,
    ev: MouseEvent,
  ) => void;
  onRowDoubleClick: (item: InstanceItem, ev: MouseEvent) => void;
  columns?: ServerListColumnVisibility;
  columnOrder?: readonly ServerListColumnKey[];
  statusMode?: StatusMode;
  tableWrapRef?: RefObject<HTMLDivElement | null>;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function InstanceTable({
  rows,
  enterKey,
  listEnterDelay = 0,
  getEffectiveStatus,
  selectedRowId,
  sortColumn,
  sortAsc,
  onSortColumn,
  onRowClick,
  onRowDoubleClick,
  columns,
  columnOrder,
  statusMode,
  tableWrapRef,
  t,
}: InstanceTableProps) {
  const placeholder = t('server_uptime_placeholder');
  const visibleOrder = (columnOrder ?? DEFAULT_SERVER_LIST_COLUMN_ORDER).filter(
    (key) => (columns ? columns[key] !== false : true),
  );
  const showStatusDot = statusMode === 'dot';
  const { ready: listIconsReady, isAvailable: isListIconAvailable } =
    useServerListIconsProbe();
  const showModBadges = useUserShowServerListModBadges();
  const showSABadge = useUserShowServerListSpaceAgeBadge();
  const reduced = webEffectsReduced();
  const wrapVariants = reduced ? undefined : listWrapVariants(listEnterDelay);
  const { handleRowClick, handleRowContextMenu, cancelPendingClick } =
    useDeferredRowClick<InstanceItem, HTMLTableRowElement>(onRowClick);
  const [peekModal, setPeekModal] = useState<InstancePeekModalState | null>(
    null,
  );
  const hasAutoRestarting = rows.some(
    (r) => getEffectiveStatus(r) === 'auto_restarting',
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!hasAutoRestarting) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasAutoRestarting]);

  const openPeek = (
    type: 'players' | 'mods',
    item: InstanceItem,
    ev: MouseEvent,
  ) => {
    ev.stopPropagation();
    cancelPendingClick();
    setPeekModal({ type, item });
  };

  const handleRowDoubleClick = (item: InstanceItem, ev: MouseEvent) => {
    ev.preventDefault();
    cancelPendingClick();
    onRowDoubleClick(item, ev);
  };

  return (
    <motion.div
      className="table-wrap table-wrap--motion-list"
      ref={tableWrapRef}
      variants={wrapVariants}
      initial={reduced ? false : 'hidden'}
      animate={reduced ? undefined : 'show'}
      key={enterKey}
    >
      <table className="data data--instances" id="tblInstances">
        <thead>
          <tr>
            <SortableTh
              col={SORTABLE_COLUMNS[0]}
              sortColumn={sortColumn}
              sortAsc={sortAsc}
              onSortColumn={onSortColumn}
              t={t}
            />
            {visibleOrder.map((key) => {
              const sortable = SORTABLE_COLUMNS.find((col) => col.key === key);
              return sortable ? (
                <SortableTh
                  key={key}
                  col={sortable}
                  sortColumn={sortColumn}
                  sortAsc={sortAsc}
                  onSortColumn={onSortColumn}
                  t={t}
                />
              ) : (
                <th key={key} data-i18n="instances_col_access">
                  {t('instances_col_access')}
                </th>
              );
            })}
          </tr>
        </thead>
        <motion.tbody
          id="tblInstancesBody"
          variants={reduced ? undefined : LIST_CONTAINER_VARIANTS}
          initial={reduced ? false : 'hidden'}
          animate={reduced ? undefined : 'show'}
        >
          {rows.map((it) => {
            const statusRaw = getEffectiveStatus(it);
            const isRunning = statusRaw === 'running';
            const rowStatus = formatInstanceRowStatusLabel(
              it,
              statusRaw,
              nowMs,
              t,
            );
            const modsCount = Number(it.modsCount || 0);
            const modsText =
              modsCount > 0 ? String(modsCount) : t('instances_mods_none');
            const isMaintLocked =
              statusRaw === 'maintenance' || !!it.maintenanceLock;
            const isMaintManual = instanceMaintenanceManualMode(
              it,
              getEffectiveStatus,
            );
            const isMaintRow = isMaintLocked || isMaintManual;
            const nameText = String(it.name || '');
            const saveNameRaw = resolveInstanceDisplaySave(it);
            const isConfiguredLatest = it.launchSave === 'latest';
            const saveDisplayName = saveNameRaw
              ? saveDisplayLabel(saveNameRaw)
              : '';
            const saveFullTitle =
              saveNameRaw && isConfiguredLatest
                ? `${saveNameRaw} (${t('common_latest')})`
                : saveNameRaw;
            const uptimeText =
              typeof it.uptimeSeconds === 'number' && it.uptimeSeconds >= 0
                ? formatUptime(it.uptimeSeconds, placeholder)
                : placeholder;
            const isStarting =
              statusRaw === 'starting' || statusRaw === 'auto_restarting';
            const isStopping = statusRaw === 'stopping';
            const isRestoring = statusRaw === 'restoring';
            const maintDotClass = isMaintManual
              ? ' instance-run-dot--maintenance-manual'
              : isMaintLocked
                ? ' instance-run-dot--maintenance'
                : '';
            const statusDotClass = isRestoring
              ? ' instance-run-dot--restoring'
              : isRunning
                ? ' instance-run-dot--on'
                : isStarting
                  ? ' instance-run-dot--starting'
                  : isStopping
                    ? ' instance-run-dot--stopping'
                    : maintDotClass;

            const rowClass = [
              isRunning ? 'instance-row--running' : 'instance-row--stopped',
              selectedRowId && String(it.id) === selectedRowId
                ? 'instance-row-selected'
                : '',
              isRestoring ? 'instance-row--restoring' : '',
              !isRestoring && isMaintLocked ? 'instance-row--maintenance' : '',
              !isRestoring && isMaintManual
                ? 'instance-row--maintenance-manual'
                : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <motion.tr
                key={it.id}
                className={rowClass || undefined}
                variants={reduced ? undefined : LIST_ROW_VARIANTS}
                onClick={(ev) => handleRowClick(it, ev.currentTarget, ev)}
                onContextMenu={(ev) =>
                  handleRowContextMenu(it, ev.currentTarget, ev)
                }
                onDoubleClick={(ev) => handleRowDoubleClick(it, ev)}
              >
                <td>
                  <span className="instance-name-cell">
                    {showStatusDot && (
                      <span className={'instance-run-dot' + statusDotClass} />
                    )}
                    <span className="instance-name-title">
                      {isRestoring ? (
                        <span
                          className="instance-maint-badge instance-maint-badge--restoring"
                          title={t('instances_restoring_badge')}
                          aria-label={t('instances_restoring_badge')}
                        >
                          <AppIcon name="restore" size={16} />
                        </span>
                      ) : isMaintRow ? (
                        <span
                          className={
                            'instance-maint-badge' +
                            (isMaintManual
                              ? ' instance-maint-badge--manual'
                              : ' instance-maint-badge--locked')
                          }
                          title={
                            isMaintManual
                              ? t('instances_maint_badge_manual')
                              : t('instances_maint_badge_locked')
                          }
                          aria-label={
                            isMaintManual
                              ? t('instances_maint_badge_manual')
                              : t('instances_maint_badge_locked')
                          }
                        >
                          <AppIcon name="maintenance" size={16} />
                        </span>
                      ) : null}
                      <span className="instance-name-text">{nameText}</span>
                      <InstanceListBadges
                        hasSpaceAge={it.hasSpaceAge}
                        modBadges={it.modBadges}
                        showModBadges={showModBadges}
                        showSpaceAgeBadge={showSABadge}
                        iconsReady={listIconsReady}
                        isIconAvailable={isListIconAvailable}
                        t={t}
                      />
                      {it.autostartServer && (
                        <span
                          className="instance-name-mark-icon"
                          title={t('instances_autostart_icon_title')}
                          aria-label={t('instances_autostart_icon_title')}
                        >
                          <AppIcon name="autostart" size={18} />
                        </span>
                      )}
                      {it.autoEnterPanel && (
                        <span
                          className="instance-name-mark-icon"
                          title={t('instances_auto_enter_icon_title')}
                          aria-label={t('instances_auto_enter_icon_title')}
                        >
                          <AppIcon name="favorite" size={18} />
                        </span>
                      )}
                      {it.blockUpdates && (
                        <span
                          className="instance-name-mark-icon"
                          title={t('instances_block_updates_icon_title')}
                          aria-label={t('instances_block_updates_icon_title')}
                        >
                          <AppIcon name="update_disabled" size={18} />
                        </span>
                      )}
                      {it.hasPassword && (
                        <span
                          className="instance-name-mark-icon"
                          title={t('public_servers_password_protected')}
                          aria-label={t('public_servers_password_protected')}
                        >
                          <IconLock size={15} stroke={2} />
                        </span>
                      )}
                    </span>
                  </span>
                </td>
                {visibleOrder.map((key) => {
                  switch (key) {
                    case 'save':
                      return (
                        <td key={key} className="instance-save-cell">
                          {saveDisplayName ? (
                            <span
                              className="instance-save-text"
                              title={saveFullTitle}
                            >
                              <span className="instance-save-name">
                                {saveDisplayName}
                              </span>
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      );
                    case 'type':
                      return (
                        <td key={key} className="instance-type-cell">
                          {t(
                            it.isHybridHeadless
                              ? 'instances_type_hybrid'
                              : 'instances_type_standalone',
                          )}
                        </td>
                      );
                    case 'access':
                      return (
                        <td key={key} className="instance-access-cell">
                          <span className="status-flags status-flags--side">
                            <span
                              className={
                                'status-flag' +
                                (it.visibilityLan ? ' status-flag--on' : '')
                              }
                            >
                              LAN
                            </span>
                            <span
                              className={
                                'status-flag' +
                                (it.visibilityPublic ? ' status-flag--on' : '')
                              }
                            >
                              PUB
                            </span>
                            <span
                              className={
                                'status-flag' +
                                (it.requireUserVerification
                                  ? ' status-flag--on'
                                  : '')
                              }
                            >
                              RUV
                            </span>
                          </span>
                        </td>
                      );
                    case 'port':
                      return (
                        <td key={key} className="instance-mono-cell">
                          {String(it.port || '')}
                        </td>
                      );
                    case 'rconPort':
                      return (
                        <td key={key} className="instance-mono-cell">
                          {String(it.rconPort || '')}
                        </td>
                      );
                    case 'version':
                      return (
                        <td key={key} className="instance-mono-cell">
                          <InstanceGameVersionCell
                            version={it.gameVersion}
                            placeholder={placeholder}
                          />
                        </td>
                      );
                    case 'mods':
                      return (
                        <td key={key} className="instance-num-cell">
                          {modsCount > 0 ? (
                            <button
                              type="button"
                              className="instance-peek-cell-btn"
                              onClick={(ev) => openPeek('mods', it, ev)}
                              onDoubleClick={(ev) => ev.stopPropagation()}
                              aria-label={`${t('mods_btn')}: ${modsText}`}
                            >
                              {modsText}
                            </button>
                          ) : (
                            modsText
                          )}
                        </td>
                      );
                    case 'online': {
                      const onlineCount = Number(it.onlineCount || 0);
                      return (
                        <td key={key} className="instance-num-cell">
                          {onlineCount > 0 ? (
                            <button
                              type="button"
                              className="instance-peek-cell-btn"
                              onClick={(ev) => openPeek('players', it, ev)}
                              onDoubleClick={(ev) => ev.stopPropagation()}
                              aria-label={`${t('online_players')}: ${onlineCount}`}
                            >
                              {String(onlineCount)}
                            </button>
                          ) : (
                            '0'
                          )}
                        </td>
                      );
                    }
                    case 'uptime':
                      return (
                        <td key={key} className="instance-mono-cell">
                          {uptimeText}
                        </td>
                      );
                    case 'status':
                      return (
                        <td key={key}>
                          <span
                            className={
                              'instance-status-line' +
                              (isMaintRow
                                ? ' instance-status-line--maintenance'
                                : '')
                            }
                          >
                            <span
                              className={
                                'instance-status-pill ' +
                                (isRestoring
                                  ? 'instance-status-pill--restoring'
                                  : isMaintManual
                                    ? 'instance-status-pill--maintenance-manual'
                                    : isMaintLocked
                                      ? 'instance-status-pill--maintenance'
                                      : isRunning
                                        ? 'instance-status-pill--running'
                                        : 'instance-status-pill--stopped')
                              }
                            >
                              {rowStatus}
                            </span>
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
      <InstancePeekModal
        open={!!peekModal}
        state={peekModal}
        onClose={() => setPeekModal(null)}
        t={t}
      />
    </motion.div>
  );
}
