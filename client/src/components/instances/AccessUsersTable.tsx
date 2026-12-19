import { motion } from 'motion/react';
import { useState, useEffect, useMemo, type MouseEvent } from 'react';
import {
  IconShieldCheck,
  IconChevronLeft,
  IconChevronRight,
} from '@tabler/icons-react';
import {
  listUserInstanceLabels,
  listUserTabLabels,
  roleLabel,
} from '../../lib/webUserUtils';
import { formatPanelDateTime } from '../../lib/datetimeUtils';
import { AccessSummaryList } from './AccessSummaryList';
import {
  LIST_CONTAINER_VARIANTS,
  LIST_ROW_VARIANTS,
  listWrapVariants,
} from '../../lib/motionPresets';
import { webEffectsReduced } from '../../theme/webEffects';
import { useDeferredRowClick } from '../../hooks/useDeferredRowClick';
import type { WebAccessInstance, WebUser } from '../../types/webUser';
import type {
  UserAccessColumnKey,
  UserAccessColumnVisibility,
} from '../../lib/userAccessColumnPrefs';
import type { StatusMode } from '../../lib/statusModePrefs';

interface AccessUsersTableProps {
  users: WebUser[];
  accessInstances: WebAccessInstance[];
  selectedUser?: string;
  columns: UserAccessColumnVisibility;
  columnOrder: readonly UserAccessColumnKey[];
  statusMode: StatusMode;
  isLastEnabledAdmin: (username: string) => boolean;
  onOpenEdit: (user: WebUser) => void;
  onToggleEnabled: (user: WebUser) => void;
  onReset2fa: (username: string) => void;
  onDeleteUser: (username: string) => void;
  onRowClick: (
    user: WebUser,
    rowEl: HTMLTableRowElement,
    ev: MouseEvent,
  ) => void;
  t: (key: string, ...args: (string | number)[]) => string;
}

type UserSortCol =
  | 'username'
  | 'role'
  | 'servers'
  | 'createdAt'
  | 'status'
  | 'twofa';

/** Relative column widths; normalized over the visible columns so the table always fills its width. */
const NAME_WEIGHT = 20;
const COLUMN_WEIGHT: Record<UserAccessColumnKey, number> = {
  role: 12,
  status: 10,
  twofa: 8,
  servers: 20,
  perms: 24,
  created: 16,
};

export function AccessUsersTable({
  users,
  accessInstances,
  selectedUser,
  columns,
  columnOrder,
  statusMode,
  onOpenEdit,
  onRowClick,
  t,
}: AccessUsersTableProps) {
  const visibleColumns = columnOrder.filter((key) => columns[key] !== false);
  const totalWeight =
    NAME_WEIGHT +
    visibleColumns.reduce((sum, key) => sum + COLUMN_WEIGHT[key], 0);
  const showStatusDot = statusMode === 'dot';
  const showTwofaColumn = visibleColumns.includes('twofa');
  const reduced = webEffectsReduced();
  const wrapVariants = reduced ? undefined : listWrapVariants(0);
  const [isEntering, setIsEntering] = useState(!reduced);
  const { handleRowClick, handleRowContextMenu, cancelPendingClick } =
    useDeferredRowClick<WebUser, HTMLTableRowElement>(onRowClick);

  useEffect(() => {
    if (!isEntering) return;
    const timer = window.setTimeout(() => {
      setIsEntering(false);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [isEntering]);

  // Sorting
  const [sortCol, setSortCol] = useState<UserSortCol>('username');
  const [sortAsc, setSortAsc] = useState<boolean>(true);

  const handleSort = (col: UserSortCol) => {
    if (sortCol === col) {
      setSortAsc((prev) => !prev);
    } else {
      setSortCol(col);
      setSortAsc(true);
    }
  };

  const sortedUsers = useMemo(() => {
    return [...users].sort((a, b) => {
      let cmp = 0;
      if (sortCol === 'username') {
        cmp = (a.username || '').localeCompare(b.username || '');
      } else if (sortCol === 'role') {
        cmp = (a.role || '').localeCompare(b.role || '');
      } else if (sortCol === 'status') {
        const aVal = a.enabled !== false ? 1 : 0;
        const bVal = b.enabled !== false ? 1 : 0;
        cmp = aVal - bVal;
      } else if (sortCol === 'twofa') {
        cmp = Number(!!a.twoFactorEnabled) - Number(!!b.twoFactorEnabled);
      } else if (sortCol === 'servers') {
        const aCount = a.instance_ids ? a.instance_ids.length : 999;
        const bCount = b.instance_ids ? b.instance_ids.length : 999;
        cmp = aCount - bCount;
      } else if (sortCol === 'createdAt') {
        const aMs = a.createdAt ? Date.parse(a.createdAt) : 0;
        const bMs = b.createdAt ? Date.parse(b.createdAt) : 0;
        cmp =
          (Number.isFinite(aMs) ? aMs : 0) - (Number.isFinite(bMs) ? bMs : 0);
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [users, sortCol, sortAsc]);

  // Pagination
  const [pageSize, setPageSize] = useState<number>(() => {
    const saved = localStorage.getItem('fcc_users_page_size');
    if (saved) {
      const parsed = parseInt(saved, 10);
      if ([10, 15, 20, 50].includes(parsed)) return parsed;
    }
    return 15;
  });
  const [currentPage, setCurrentPage] = useState<number>(1);

  const handlePageSizeChange = (newSize: number) => {
    setPageSize(newSize);
    setCurrentPage(1);
    localStorage.setItem('fcc_users_page_size', String(newSize));
  };

  const totalPages = Math.max(1, Math.ceil(sortedUsers.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);

  const paginatedUsers = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return sortedUsers.slice(start, start + pageSize);
  }, [sortedUsers, safePage, pageSize]);

  const startIndex = sortedUsers.length > 0 ? (safePage - 1) * pageSize + 1 : 0;
  const endIndex = Math.min(safePage * pageSize, sortedUsers.length);

  return (
    <motion.div
      className={`table-wrap table-wrap--motion-list access-users-table-wrap ${isEntering ? 'access-users-table-wrap--entering' : ''}`}
      variants={wrapVariants}
      initial={reduced ? false : 'hidden'}
      animate={reduced ? undefined : 'show'}
    >
      <div className="access-users-table-container">
        <table className="data access-users-table" id="tblWebUsers">
          <thead>
            <tr>
              <th
                className={`access-sort-th ${sortCol === 'username' ? 'access-sort-th--active' : ''} ${sortCol === 'username' && sortAsc ? 'access-sort-th--asc' : ''}`}
                onClick={() => handleSort('username')}
                style={{ width: `${(NAME_WEIGHT / totalWeight) * 100}%` }}
              >
                {t('web_user_label')}
              </th>
              {visibleColumns.map((key) => {
                const width = `${(COLUMN_WEIGHT[key] / totalWeight) * 100}%`;
                switch (key) {
                  case 'role':
                    return (
                      <th
                        key={key}
                        className={`access-sort-th ${sortCol === 'role' ? 'access-sort-th--active' : ''} ${sortCol === 'role' && sortAsc ? 'access-sort-th--asc' : ''}`}
                        onClick={() => handleSort('role')}
                        style={{ width }}
                      >
                        {t('web_role_label')}
                      </th>
                    );
                  case 'status':
                    return (
                      <th
                        key={key}
                        className={`access-sort-th ${sortCol === 'status' ? 'access-sort-th--active' : ''} ${sortCol === 'status' && sortAsc ? 'access-sort-th--asc' : ''}`}
                        onClick={() => handleSort('status')}
                        style={{ width }}
                      >
                        {t('web_user_status_label')}
                      </th>
                    );
                  case 'twofa':
                    return (
                      <th
                        key={key}
                        className={`access-sort-th ${sortCol === 'twofa' ? 'access-sort-th--active' : ''} ${sortCol === 'twofa' && sortAsc ? 'access-sort-th--asc' : ''}`}
                        onClick={() => handleSort('twofa')}
                        style={{ width }}
                      >
                        2FA
                      </th>
                    );
                  case 'servers':
                    return (
                      <th
                        key={key}
                        className={`access-sort-th ${sortCol === 'servers' ? 'access-sort-th--active' : ''} ${sortCol === 'servers' && sortAsc ? 'access-sort-th--asc' : ''}`}
                        onClick={() => handleSort('servers')}
                        style={{ width }}
                      >
                        {t('instances_tab_servers')}
                      </th>
                    );
                  case 'perms':
                    return (
                      <th key={key} style={{ width }}>
                        {t('web_access_perms_label')}
                      </th>
                    );
                  case 'created':
                    return (
                      <th
                        key={key}
                        className={`access-sort-th ${sortCol === 'createdAt' ? 'access-sort-th--active' : ''} ${sortCol === 'createdAt' && sortAsc ? 'access-sort-th--asc' : ''}`}
                        onClick={() => handleSort('createdAt')}
                        style={{ width }}
                      >
                        {t('web_user_created_at_label')}
                      </th>
                    );
                }
              })}
            </tr>
          </thead>
          <motion.tbody
            id="tblWebUsersBody"
            variants={reduced ? undefined : LIST_CONTAINER_VARIANTS}
            initial={reduced ? false : 'hidden'}
            animate={reduced ? undefined : 'show'}
            onAnimationComplete={() => setIsEntering(false)}
          >
            {paginatedUsers.map((u) => {
              const enabled = u.enabled !== false;
              const isAdminUser = u.role === 'administrator';
              const isSelected = selectedUser === u.username;
              const tabLabels = listUserTabLabels(u.tabs, t);
              const instanceLabels = listUserInstanceLabels(
                u.instance_ids,
                accessInstances,
                t,
              );

              const rowClass = [
                'access-users-row',
                isSelected ? 'access-users-row--selected' : '',
                !enabled ? 'access-users-row--disabled' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <motion.tr
                  key={u.username}
                  className={rowClass}
                  variants={reduced ? undefined : LIST_ROW_VARIANTS}
                  onClick={(ev) => handleRowClick(u, ev.currentTarget, ev)}
                  onContextMenu={(ev) =>
                    handleRowContextMenu(u, ev.currentTarget, ev)
                  }
                  onDoubleClick={(ev) => {
                    ev.preventDefault();
                    cancelPendingClick();
                    onOpenEdit(u);
                  }}
                >
                  {/* 1. User */}
                  <td className="access-users-table__col-user">
                    <div className="access-user-table-cell">
                      {showStatusDot && (
                        <span
                          className={`access-user-status-dot ${enabled ? 'access-user-status-dot--on' : ''}`}
                          title={
                            enabled
                              ? t('web_enabled_label')
                              : t('web_user_status_off')
                          }
                        />
                      )}
                      <div className="access-user-identity">
                        <span className="access-users-row__name">
                          {u.username}
                        </span>
                        {u.twoFactorEnabled && !showTwofaColumn && (
                          <span
                            className="access-user-2fa-badge"
                            title={t('web_2fa_enabled_badge')}
                          >
                            <IconShieldCheck size={13} />
                            <span>2FA</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </td>

                  {visibleColumns.map((key) => {
                    switch (key) {
                      case 'role':
                        return (
                          <td
                            key={key}
                            className="access-users-table__col-role"
                          >
                            <span
                              className={`access-users-role-text ${!enabled ? 'access-users-role-text--disabled' : ''}`}
                            >
                              {roleLabel(u.role, t)}
                            </span>
                          </td>
                        );
                      case 'status':
                        return (
                          <td key={key}>
                            <span className="access-users-created-text">
                              {enabled
                                ? t('web_enabled_label')
                                : t('web_user_status_off')}
                            </span>
                          </td>
                        );
                      case 'twofa':
                        return (
                          <td key={key}>
                            <span
                              className={
                                u.twoFactorEnabled
                                  ? 'access-users-created-text'
                                  : 'access-users-role-text--disabled'
                              }
                            >
                              {u.twoFactorEnabled
                                ? t('web_2fa_enabled_badge')
                                : t('web_2fa_disabled_badge')}
                            </span>
                          </td>
                        );
                      case 'servers':
                        return (
                          <td
                            key={key}
                            className="access-users-table__col-servers"
                          >
                            <AccessSummaryList
                              items={instanceLabels}
                              maxVisible={2}
                              variant="table"
                              title={t('instances_tab_servers')}
                            />
                          </td>
                        );
                      case 'perms':
                        return (
                          <td
                            key={key}
                            className="access-users-table__col-perms"
                          >
                            {isAdminUser ? (
                              <AccessSummaryList
                                items={[t('web_users_full_perms')]}
                                maxVisible={1}
                                variant="table"
                                title={t('web_access_perms_label')}
                                highlightSingle
                              />
                            ) : (
                              <AccessSummaryList
                                items={tabLabels}
                                maxVisible={2}
                                variant="table"
                                title={t('web_access_perms_label')}
                              />
                            )}
                          </td>
                        );
                      case 'created':
                        return (
                          <td
                            key={key}
                            className="access-users-table__col-created"
                          >
                            <span className="access-users-created-text">
                              {formatPanelDateTime(u.createdAt)}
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
      </div>

      {/* Pinned Pagination */}
      {sortedUsers.length > 0 && (
        <div className="access-users-pagination">
          <div className="access-users-pagination-left">
            <span className="access-users-pagination-info">
              {startIndex}–{endIndex} of {sortedUsers.length}
            </span>
            <div className="access-users-page-size-picker">
              <span className="access-users-page-size-label">
                {t('page_size_label')}
              </span>
              {[10, 15, 20, 50].map((sz) => (
                <button
                  key={sz}
                  type="button"
                  className={`access-users-page-size-btn ${pageSize === sz ? 'access-users-page-size-btn--active' : ''}`}
                  onClick={() => handlePageSizeChange(sz)}
                >
                  {sz}
                </button>
              ))}
            </div>
          </div>

          {totalPages > 1 && (
            <div className="access-users-pagination-controls">
              <button
                type="button"
                className="access-users-page-btn"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                title={t('pagination_prev')}
              >
                <IconChevronLeft size={16} />
              </button>

              {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`access-users-page-btn ${p === safePage ? 'access-users-page-btn--active' : ''}`}
                  onClick={() => setCurrentPage(p)}
                >
                  {p}
                </button>
              ))}

              <button
                type="button"
                className="access-users-page-btn"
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
    </motion.div>
  );
}
