import { motion } from 'motion/react';
import type { MouseEvent } from 'react';
import {
  IconClock,
  IconServer,
  IconHistory,
  IconPlayerPlay,
  IconPower,
  IconPencil,
  IconTrash,
  IconPackage,
  IconTool,
  IconRotateClockwise,
  IconTerminal2,
} from '@tabler/icons-react';
import {
  formatTaskScheduleTime,
  nextFireCardLabel,
  taskScheduleSummaryLine,
} from '../../lib/maintenanceUtils';
import { INSTANCE_ALL } from '@fcc/shared/maintenance-time';
import {
  LIST_CONTAINER_VARIANTS,
  LIST_ROW_VARIANTS,
} from '../../lib/motionPresets';
import { webEffectsReduced } from '../../theme/webEffects';
import { useDeferredRowClick } from '../../hooks/useDeferredRowClick';
import type { InstanceItem } from '../../types/instance';
import type { MaintenanceTask } from '../../types/maintenance';

interface MaintenanceTaskCardsProps {
  tasks: MaintenanceTask[];
  instances: InstanceItem[];
  selectedTaskId?: string;
  onOpenEdit: (task: MaintenanceTask) => void;
  onToggleActive: (task: MaintenanceTask) => void;
  onRunNow: (task: MaintenanceTask) => void;
  onDeleteTask: (task: MaintenanceTask) => void;
  onCardClick: (
    task: MaintenanceTask,
    targetEl: HTMLElement,
    ev: MouseEvent,
  ) => void;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function MaintenanceTaskCards({
  tasks,
  instances,
  selectedTaskId,
  onOpenEdit,
  onToggleActive,
  onRunNow,
  onDeleteTask,
  onCardClick,
  t,
}: MaintenanceTaskCardsProps) {
  const reduced = webEffectsReduced();
  const { handleRowClick, handleRowContextMenu, cancelPendingClick } =
    useDeferredRowClick<MaintenanceTask, HTMLElement>(onCardClick);

  return (
    <motion.div
      className="access-users-cards maintenance-tasks-cards"
      variants={reduced ? undefined : LIST_CONTAINER_VARIANTS}
      initial={reduced ? false : 'hidden'}
      animate={reduced ? undefined : 'show'}
    >
      {tasks.map((task) => {
        const taskId = String(task.id || '');
        const active = !!task.active;
        const isSelected = selectedTaskId === taskId;
        const scheduleTitle = taskScheduleSummaryLine(task, t);
        const timeFormatted = formatTaskScheduleTime(task);
        const nextShown = nextFireCardLabel(task.next_fire_iso);

        // Server chips
        const rawIds = Array.isArray(task.instance_ids)
          ? task.instance_ids.map((x) => String(x || '').trim()).filter(Boolean)
          : [];
        const isAllServers = rawIds.length === 1 && rawIds[0] === INSTANCE_ALL;

        // Options
        const opts = task.options || {};
        const hasExplicit = 'run_rcon' in opts || 'restart_server' in opts;
        const legacyType =
          opts.action_type ||
          (opts.maintenance
            ? 'maintenance'
            : opts.update_mods || opts.update_factorio
              ? 'update'
              : 'restart');
        const isRcon = hasExplicit
          ? !!opts.run_rcon
          : legacyType === 'rcon_command';
        const isMaint = hasExplicit
          ? !!opts.maintenance
          : legacyType === 'maintenance';
        const isMods = hasExplicit
          ? !!opts.update_mods
          : legacyType === 'update' && !!opts.update_mods;
        const isServer = hasExplicit
          ? !!opts.update_factorio
          : legacyType === 'update' && !!opts.update_factorio;
        const isRestartOnly =
          !isMaint &&
          !isServer &&
          !isMods &&
          (hasExplicit ? !!opts.restart_server : legacyType === 'restart');
        const isOnlyIfUpdates =
          (isServer || isMods) && !!opts.restart_only_if_updates;
        const skipPlayers = !!opts.skip_if_players_online;
        const deferPlayers =
          skipPlayers && opts.players_online_policy === 'defer';
        const rconCmd = String(opts.rcon_command || '').trim();

        const cardClass = [
          'access-user-card maintenance-card-item',
          !active ? 'maintenance-card-item--inactive' : '',
          isSelected ? 'access-user-card--selected' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return (
          <motion.div
            key={taskId}
            className={cardClass}
            variants={reduced ? undefined : LIST_ROW_VARIANTS}
            onClick={(ev) => handleRowClick(task, ev.currentTarget, ev)}
            onDoubleClick={(ev) => {
              ev.preventDefault();
              cancelPendingClick();
              onOpenEdit(task);
            }}
            onContextMenu={(ev) =>
              handleRowContextMenu(task, ev.currentTarget, ev)
            }
            tabIndex={0}
            role="region"
            aria-label={scheduleTitle}
          >
            {/* Top Glow Accent Bar */}
            <div className="access-user-card__glow-bar" />

            {/* 1. Header: Status dot, Title, Time, Status Badge */}
            <div className="access-user-card__header">
              <div className="access-user-card__header-left">
                <span
                  className={
                    'instance-run-dot' + (active ? ' instance-run-dot--on' : '')
                  }
                  title={
                    active
                      ? t('maintenance_card_active')
                      : t('maintenance_card_inactive')
                  }
                />
                <div className="access-user-card__identity">
                  <div className="access-user-card__name-row">
                    <h3
                      className="access-user-card__username"
                      title={
                        task.name || task.options?.task_name || scheduleTitle
                      }
                    >
                      {task.name || task.options?.task_name || scheduleTitle}
                    </h3>
                  </div>
                  {(task.name || task.options?.task_name) && (
                    <span
                      className="muted"
                      style={{ fontSize: '0.78rem', lineHeight: 1.25 }}
                    >
                      {scheduleTitle}
                    </span>
                  )}
                  {!task.manual_only && (
                    <span className="maintenance-card-time-sub">
                      <IconClock
                        size={13}
                        className="maintenance-card-icon-sub"
                      />
                      {timeFormatted}
                    </span>
                  )}
                </div>
              </div>
              <span
                className={
                  'maintenance-task-badge ' +
                  (active
                    ? 'maintenance-task-badge--on'
                    : 'maintenance-task-badge--off')
                }
              >
                {active
                  ? t('maintenance_card_active')
                  : t('maintenance_card_inactive')}
              </span>
            </div>

            {/* 2. Target Servers */}
            <div className="access-user-card__meta">
              <div className="access-user-card__meta-item">
                <IconServer size={14} className="access-user-card__meta-icon" />
                <div className="access-user-card__servers-list">
                  {isAllServers ? (
                    <span className="access-users-chip access-users-chip--all-servers">
                      {t('maintenance_instance_all')}
                    </span>
                  ) : rawIds.length ? (
                    rawIds.map((id) => {
                      const row = instances.find(
                        (x) => String(x.id || '') === id,
                      );
                      const name = row
                        ? String(row.name || id).trim() || id
                        : id;
                      return (
                        <span
                          key={`${taskId}-inst-${id}`}
                          className="access-users-chip access-users-chip--server"
                        >
                          {name}
                        </span>
                      );
                    })
                  ) : (
                    <span className="access-users-chip-muted">—</span>
                  )}
                </div>
              </div>

              {/* Next run time */}
              <div className="access-user-card__meta-item">
                <IconHistory
                  size={14}
                  className="access-user-card__meta-icon"
                />
                <span className="maintenance-card-next-fire-val">
                  {task.manual_only
                    ? t('maintenance_card_next_manual')
                    : nextShown}
                </span>
              </div>
            </div>

            {/* 3. Options Section */}
            <div className="access-user-card__perms-section">
              <span className="access-user-card__perms-title">
                {t('maintenance_card_row_options')}
              </span>
              <div className="access-users-chip-list">
                {isServer && (
                  <span className="access-users-chip access-users-chip--perm">
                    <IconServer size={13} style={{ marginRight: 4 }} />
                    {t('maintenance_card_tag_server')}
                  </span>
                )}
                {isMods && (
                  <span className="access-users-chip access-users-chip--perm">
                    <IconPackage size={13} style={{ marginRight: 4 }} />
                    {t('maintenance_card_tag_mods')}
                  </span>
                )}
                {isMaint && (
                  <span className="access-users-chip access-users-chip--perm">
                    <IconTool size={13} style={{ marginRight: 4 }} />
                    {t('maintenance_card_tag_maintenance')}
                  </span>
                )}
                {isRcon && (
                  <span
                    className="access-users-chip access-users-chip--perm"
                    title={rconCmd}
                  >
                    <IconTerminal2 size={13} style={{ marginRight: 4 }} />
                    {rconCmd
                      ? `RCON: ${rconCmd.length > 24 ? rconCmd.slice(0, 23) + '…' : rconCmd}`
                      : t('maintenance_action_type_rcon')}
                  </span>
                )}
                {isRestartOnly && (
                  <span className="access-users-chip access-users-chip--perm">
                    <IconRotateClockwise size={13} style={{ marginRight: 4 }} />
                    {t('maintenance_card_tag_none')}
                  </span>
                )}
                {isOnlyIfUpdates && (
                  <span className="access-users-chip">
                    {t('maintenance_card_tag_only_if_updates')}
                  </span>
                )}
                {skipPlayers && (
                  <span className="access-users-chip">
                    {deferPlayers
                      ? t('maintenance_card_tag_defer_players')
                      : t('maintenance_card_tag_skip_players')}
                  </span>
                )}
              </div>
            </div>

            {/* 4. Action Buttons Footer */}
            <div
              className="access-user-card__actions"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="btn access-user-card__action-btn"
                title={t('maintenance_menu_run_now')}
                onClick={() => onRunNow(task)}
              >
                <IconPlayerPlay size={15} />
                <span>{t('maintenance_menu_run_now')}</span>
              </button>

              <button
                type="button"
                className={
                  'btn access-user-card__action-btn ' +
                  (active
                    ? 'access-user-card__action-btn--toggle-off'
                    : 'access-user-card__action-btn--toggle-on')
                }
                title={
                  active
                    ? t('maintenance_menu_deactivate')
                    : t('maintenance_menu_activate')
                }
                onClick={() => onToggleActive(task)}
              >
                <IconPower size={15} />
              </button>

              <button
                type="button"
                className="btn access-user-card__action-btn access-user-card__action-btn--edit"
                title={t('maintenance_menu_edit')}
                onClick={() => onOpenEdit(task)}
              >
                <IconPencil size={15} />
              </button>

              <button
                type="button"
                className="btn access-user-card__action-btn access-user-card__action-btn--danger"
                title={t('maintenance_menu_delete')}
                onClick={() => onDeleteTask(task)}
              >
                <IconTrash size={15} />
              </button>
            </div>
          </motion.div>
        );
      })}
    </motion.div>
  );
}
