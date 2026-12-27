import {
  useEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { AppIcon } from '../AppIcon';
import {
  formatInstanceGameVersion,
  formatUptime,
  instanceMaintenanceManualMode,
} from '../../lib/instanceUtils';
import type { InstanceItem } from '../../types/instance';

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;

interface MobileServerCardProps {
  item: InstanceItem;
  status: string;
  busy: boolean;
  t: (key: string, ...args: (string | number)[]) => string;
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onKill: () => void;
  onOpenDesk?: () => void;
  onLongPress?: () => void;
}

function statusClass(status: string): string {
  const s = String(status || 'stopped');
  if (s === 'running') return 'running';
  if (s === 'auto_restarting') return 'starting';
  if (s === 'starting' || s === 'stopping' || s === 'restoring') return s;
  if (s === 'error') return 'error';
  return 'stopped';
}

function resolveRunDotClass(item: InstanceItem, statusRaw: string): string {
  if (statusRaw === 'restoring') return ' instance-run-dot--restoring';
  if (statusRaw === 'running') return ' instance-run-dot--on';
  if (statusRaw === 'starting' || statusRaw === 'auto_restarting') {
    return ' instance-run-dot--starting';
  }
  if (statusRaw === 'stopping') return ' instance-run-dot--stopping';
  if (instanceMaintenanceManualMode(item, () => statusRaw)) {
    return ' instance-run-dot--maintenance-manual';
  }
  if (statusRaw === 'maintenance' || Boolean(item.maintenanceLock)) {
    return ' instance-run-dot--maintenance';
  }
  return '';
}

export function MobileServerCard({
  item,
  status,
  busy,
  t,
  onStart,
  onStop,
  onRestart,
  onKill,
  onOpenDesk,
  onLongPress,
}: MobileServerCardProps) {
  const pressTimerRef = useRef<number | null>(null);
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);

  const clearPressTimer = () => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
    pressOriginRef.current = null;
  };

  useEffect(() => () => clearPressTimer(), []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (!onLongPress) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.mobile-server-row__actions')) return;

    longPressFiredRef.current = false;
    pressOriginRef.current = { x: e.clientX, y: e.clientY };
    clearPressTimer();
    pressTimerRef.current = window.setTimeout(() => {
      pressTimerRef.current = null;
      pressOriginRef.current = null;
      longPressFiredRef.current = true;
      onLongPress();
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const origin = pressOriginRef.current;
    if (!origin) return;
    const dx = Math.abs(e.clientX - origin.x);
    const dy = Math.abs(e.clientY - origin.y);
    if (
      dx > LONG_PRESS_MOVE_TOLERANCE_PX ||
      dy > LONG_PRESS_MOVE_TOLERANCE_PX
    ) {
      clearPressTimer();
    }
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLElement>) => {
    if (!onLongPress) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.mobile-server-row__actions')) return;
    if (longPressFiredRef.current) {
      e.preventDefault();
    }
  };

  const handleOpenDeskClick = () => {
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    onOpenDesk?.();
  };

  const name = String(item.name || item.id || '?');
  const stClass = statusClass(status);
  const dotClass = resolveRunDotClass(item, String(status || 'stopped'));
  const statusKey = 'instances_status_' + String(status || 'ready');
  const statusText = t(statusKey);
  const online = Number.isFinite(Number(item.onlineCount))
    ? Number(item.onlineCount)
    : 0;
  const placeholder = '—';
  const version = formatInstanceGameVersion(item.gameVersion, placeholder);
  const modsCount = Number(item.modsCount || 0);
  const modsText = modsCount > 0 ? String(modsCount) : t('instances_mods_none');
  const isAutoRestarting = String(status || '') === 'auto_restarting';
  const runningLike = ['running', 'starting', 'stopping'].includes(
    String(status || ''),
  );
  const isRestoring = String(status || '') === 'restoring';
  const uptimeText =
    typeof item.uptimeSeconds === 'number' && item.uptimeSeconds >= 0
      ? formatUptime(item.uptimeSeconds, placeholder)
      : placeholder;
  const showUptime = runningLike && uptimeText !== placeholder;

  return (
    <article
      className={`mobile-server-row mobile-server-row--${stClass}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={clearPressTimer}
      onPointerCancel={clearPressTimer}
      onPointerLeave={clearPressTimer}
      onContextMenu={handleContextMenu}
    >
      <div className="mobile-server-row__head">
        {onOpenDesk ? (
          <button
            type="button"
            className="mobile-server-row__identity mobile-server-row__identity--btn"
            onClick={handleOpenDeskClick}
          >
            <span
              className={'instance-run-dot' + dotClass}
              title={statusText}
              aria-hidden="true"
            />
            <span className="mobile-server-row__name">{name}</span>
          </button>
        ) : (
          <div className="mobile-server-row__identity">
            <span
              className={'instance-run-dot' + dotClass}
              title={statusText}
              aria-hidden="true"
            />
            <h3 className="mobile-server-row__name">{name}</h3>
          </div>
        )}
        <div
          className="mobile-server-row__actions"
          role="group"
          aria-label={name}
        >
          <button
            type="button"
            className="instance-servers-toolbar__btn"
            disabled={busy || runningLike || isRestoring}
            title={t('start_btn')}
            aria-label={t('start_btn')}
            onClick={onStart}
          >
            <AppIcon name="start" size={18} />
          </button>
          <button
            type="button"
            className="instance-servers-toolbar__btn instance-servers-toolbar__btn--danger"
            disabled={
              busy || (!runningLike && !isAutoRestarting) || isRestoring
            }
            title={isAutoRestarting ? t('watchdog_cancel_btn') : t('stop_btn')}
            aria-label={
              isAutoRestarting ? t('watchdog_cancel_btn') : t('stop_btn')
            }
            onClick={onStop}
          >
            <AppIcon name="stop" size={18} />
          </button>
          <button
            type="button"
            className="instance-servers-toolbar__btn"
            disabled={busy || !runningLike || isRestoring}
            title={t('restart_btn')}
            aria-label={t('restart_btn')}
            onClick={onRestart}
          >
            <AppIcon name="restart" size={18} />
          </button>
          <button
            type="button"
            className="instance-servers-toolbar__btn instance-servers-toolbar__btn--danger"
            disabled={busy || !runningLike || isRestoring}
            title={t('kill_btn')}
            aria-label={t('kill_btn')}
            onClick={onKill}
          >
            <AppIcon name="kill" size={18} />
          </button>
        </div>
      </div>

      <div className="mobile-server-row__details">
        <span className="mobile-detail">
          <span className="mobile-detail__label">
            {t('instances_col_online')}
          </span>
          <strong>{online}</strong>
        </span>
        <span className="mobile-detail">
          <span className="mobile-detail__label">
            {t('instances_col_version')}
          </span>
          <strong>{version}</strong>
        </span>
        <span className="mobile-detail">
          <span className="mobile-detail__label">{t('mods_btn')}</span>
          <strong>{modsText}</strong>
        </span>
        {showUptime && (
          <span className="mobile-detail">
            <span className="mobile-detail__label">
              {t('instances_col_uptime')}
            </span>
            <strong>{uptimeText}</strong>
          </span>
        )}
      </div>
    </article>
  );
}
