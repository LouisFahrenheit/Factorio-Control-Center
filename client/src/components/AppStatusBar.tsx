import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { IconChevronDown } from '@tabler/icons-react';
import { AnimatedContextMenu } from './AnimatedContextMenu';
import { AppIcon } from './AppIcon';
import { useClampedMenuStyle } from '../hooks/useClampedMenuStyle';
import { roleLabel } from '../lib/webUserUtils';
import {
  formatDashboardGameVersion,
  resolveStatusKind,
  statusLabel,
  statusTooltip,
  type PanelStatus,
} from '../types/panel';
import {
  formatRamGb,
  formatUptime,
  instanceMaintenanceManualMode,
} from '../lib/instanceUtils';
import type {
  AuthUser,
  HostCpuInfo,
  HostDiskInfo,
  HostMemoryInfo,
  InstanceItem,
} from '../types/instance';

interface AppStatusBarProps {
  mode: 'instances' | 'panel';
  user: AuthUser | null;
  status?: PanelStatus | null;
  serverName?: string;
  instances?: InstanceItem[];
  selectedInstanceId?: string;
  switchingInstance?: boolean;
  getEffectiveInstanceStatus?: (item: InstanceItem) => string;
  onSelectInstance?: (instanceId: string) => void;
  dashboard?: {
    total: number;
    running: number;
    stopped: number;
    online: number;
    hostRam?: HostMemoryInfo;
    hostCpu?: HostCpuInfo;
    hostDisk?: HostDiskInfo;
    hostUptime?: number;
  };
  onLogout: () => void;
  onServers?: () => void;
  onAbout?: () => void;
  onUserSettings?: () => void;
  t: (key: string, ...args: (string | number)[]) => string;
}

function formatPanelUptime(
  sec: number | null | undefined,
  placeholder: string,
): string {
  return formatUptime(sec, placeholder);
}

function useAutoFitText(text: string, minScale = 0.58) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    let rafId: number | null = null;
    let isFitting = false;

    const fit = () => {
      if (isFitting) return;
      isFitting = true;

      try {
        // Reset any inline font size overrides so we can measure the unconstrained size
        el.style.removeProperty('--panel-server-name-font-size');
        el.style.removeProperty('font-size');

        const clientWidth = el.clientWidth;
        if (clientWidth <= 0) return;

        const scrollWidth = el.scrollWidth;
        if (scrollWidth <= clientWidth) {
          // Fits naturally at base CSS font size
          return;
        }

        const computed = window.getComputedStyle(el);
        const baseFontSizePx = parseFloat(computed.fontSize) || 14.72;
        const minPx = Math.max(
          8,
          Math.round(baseFontSizePx * minScale * 10) / 10,
        );

        // Calculate target font size to fit inside clientWidth (with 4% safety margin)
        const ratio = clientWidth / scrollWidth;
        let currentPx = Math.max(
          minPx,
          Math.floor(baseFontSizePx * ratio * 0.96 * 10) / 10,
        );

        const applyFontSize = (px: number) => {
          el.style.setProperty('--panel-server-name-font-size', `${px}px`);
          el.style.setProperty('font-size', `${px}px`, 'important');
        };

        applyFontSize(currentPx);

        // Fine-tune in small steps if font metrics still slightly overflow
        while (el.scrollWidth > clientWidth && currentPx > minPx) {
          currentPx = Math.max(minPx, Math.round((currentPx - 0.3) * 10) / 10);
          applyFontSize(currentPx);
        }
      } finally {
        isFitting = false;
      }
    };

    fit();
    if (typeof requestAnimationFrame !== 'undefined') {
      rafId = requestAnimationFrame(fit);
    }

    if (typeof document !== 'undefined' && 'fonts' in document) {
      void document.fonts.ready.then(() => fit());
    }

    const onResize = () => fit();
    window.addEventListener('resize', onResize);

    return () => {
      if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafId);
      }
      window.removeEventListener('resize', onResize);
    };
  }, [text, minScale]);

  return ref;
}

function resolveSwitcherDotClass(
  item: InstanceItem,
  getEffectiveStatus?: (it: InstanceItem) => string,
): string {
  const statusRaw = getEffectiveStatus
    ? getEffectiveStatus(item)
    : String(item.status || 'ready');
  const isMaintManual = getEffectiveStatus
    ? instanceMaintenanceManualMode(item, getEffectiveStatus)
    : statusRaw === 'maintenance_manual' || !!item.maintenanceManualPending;
  const isMaintLocked = statusRaw === 'maintenance' || !!item.maintenanceLock;

  if (statusRaw === 'restoring') return ' instance-run-dot--restoring';
  if (statusRaw === 'running') return ' instance-run-dot--on';
  if (statusRaw === 'starting' || statusRaw === 'auto_restarting') {
    return ' instance-run-dot--starting';
  }
  if (statusRaw === 'stopping') return ' instance-run-dot--stopping';
  if (isMaintManual) return ' instance-run-dot--maintenance-manual';
  if (isMaintLocked) return ' instance-run-dot--maintenance';
  return '';
}

export function AppStatusBar({
  mode,
  user,
  status,
  serverName,
  instances,
  selectedInstanceId,
  switchingInstance = false,
  getEffectiveInstanceStatus,
  onSelectInstance,
  dashboard,
  onLogout,
  onServers,
  onAbout,
  onUserSettings,
  t,
}: AppStatusBarProps) {
  const isInstances = mode === 'instances';
  const placeholder = t('server_uptime_placeholder');
  const panelServerName = String(serverName || '').trim() || placeholder;
  const serverNameRef = useAutoFitText(panelServerName);
  const switcherItems = useMemo(
    () => (Array.isArray(instances) ? instances : []),
    [instances],
  );
  const canSwitchServer =
    !isInstances && Boolean(onSelectInstance) && switcherItems.length > 1;
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherSearch, setSwitcherSearch] = useState('');
  const [switcherPos, setSwitcherPos] = useState({ x: 0, y: 0 });
  const [switcherMinWidth, setSwitcherMinWidth] = useState(240);
  const switcherBtnRef = useRef<HTMLButtonElement>(null);
  const switcherMenuRef = useRef<HTMLDivElement>(null);
  const switcherSearchRef = useRef<HTMLInputElement>(null);
  const switcherMenuStyle = useClampedMenuStyle(
    switcherOpen,
    switcherPos,
    switcherMenuRef,
  );

  const syncSwitcherPosition = useCallback(() => {
    const btn = switcherBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    setSwitcherPos({
      x: Math.round(rect.left),
      y: Math.round(rect.bottom + 6),
    });
    setSwitcherMinWidth(Math.max(240, Math.round(rect.width)));
  }, []);

  const closeSwitcher = useCallback(() => {
    setSwitcherOpen(false);
    setSwitcherSearch('');
  }, []);

  const toggleSwitcher = useCallback(() => {
    if (!canSwitchServer || switchingInstance) return;
    setSwitcherOpen((prev) => {
      const next = !prev;
      if (next) {
        syncSwitcherPosition();
        setSwitcherSearch('');
      }
      return next;
    });
  }, [canSwitchServer, switchingInstance, syncSwitcherPosition]);

  useEffect(() => {
    if (!switcherOpen) return;

    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (switcherMenuRef.current?.contains(target)) return;
      if (switcherBtnRef.current?.contains(target)) return;
      closeSwitcher();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        closeSwitcher();
      }
    };

    const onReposition = () => syncSwitcherPosition();

    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [switcherOpen, closeSwitcher, syncSwitcherPosition]);

  useEffect(() => {
    if (!switcherOpen || switcherItems.length < 6) return;
    const id = window.requestAnimationFrame(() => {
      switcherSearchRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [switcherOpen, switcherItems.length]);

  const filteredSwitcherItems = useMemo(() => {
    const q = switcherSearch.trim().toLowerCase();
    if (!q) return switcherItems;
    return switcherItems.filter((it) =>
      String(it.name || it.id || '')
        .toLowerCase()
        .includes(q),
    );
  }, [switcherItems, switcherSearch]);

  const handlePickServer = useCallback(
    (id: string) => {
      closeSwitcher();
      if (!onSelectInstance) return;
      if (id === String(selectedInstanceId || '')) return;
      onSelectInstance(id);
    },
    [closeSwitcher, onSelectInstance, selectedInstanceId],
  );
  const kind = resolveStatusKind(status);
  const roleText = user ? roleLabel(user.role, t) : '';
  const userSettingsTitle = user
    ? `${t('web_user_settings_title')} — ${t('web_auth_user_info', user.username || '?', roleText)}`
    : t('web_user_settings_title');
  const statusIcon =
    kind === 'running'
      ? 'start'
      : kind === 'starting' || kind === 'auto_restarting'
        ? 'autostart'
        : kind === 'restoring'
          ? 'restore'
          : kind === 'maintenance' || kind === 'maintenance_manual'
            ? 'maintenance'
            : kind === 'stopping' || kind === 'stopped' || kind === 'error'
              ? 'stop'
              : 'info';

  return (
    <section
      className={
        'status-bar status-bar--top' +
        (isInstances ? ' status-bar--instances' : ' status-bar--panel')
      }
      aria-label="status"
    >
      {!isInstances && onServers ? (
        <button
          type="button"
          className="status-bar__back instance-dashboard-stat status-bar__back--nav"
          id="btnServers"
          title={t('web_back_to_servers')}
          aria-label={t('web_back_to_servers')}
          onClick={onServers}
        >
          <span className="instance-dashboard-stat__icon" aria-hidden="true">
            <AppIcon
              name="arrow_back"
              size={16}
              title={t('web_back_to_servers')}
            />
          </span>
          <div className="instance-dashboard-stat__body">
            <span
              className="instance-dashboard-stat__label"
              data-i18n="instances_tab_servers"
            >
              {t('instances_tab_servers')}
            </span>
            <span
              className="instance-dashboard-stat__value"
              data-i18n="web_back"
            >
              {t('web_back')}
            </span>
          </div>
        </button>
      ) : null}
      <div className="status-main">
        {isInstances ? (
          <div id="serversTopDash" className="instance-dashboard-top">
            <div className="instance-dashboard-stat instance-dashboard-stat--total">
              <span
                className="instance-dashboard-stat__icon"
                aria-hidden="true"
              >
                <AppIcon name="server" size={14} />
              </span>
              <div className="instance-dashboard-stat__body">
                <span
                  className="instance-dashboard-stat__label"
                  data-i18n="instances_total_servers"
                >
                  {t('instances_total_servers')}
                </span>
                <span
                  className="instance-dashboard-stat__value"
                  id="instancesTotalTop"
                >
                  {dashboard?.total ?? 0}
                </span>
              </div>
            </div>
            <div className="instance-dashboard-stat instance-dashboard-stat--running">
              <span
                className="instance-dashboard-stat__icon"
                aria-hidden="true"
              >
                <AppIcon name="start" size={18} />
              </span>
              <div className="instance-dashboard-stat__body">
                <span
                  className="instance-dashboard-stat__label"
                  data-i18n="instances_running_servers"
                >
                  {t('instances_running_servers')}
                </span>
                <span
                  className="instance-dashboard-stat__value"
                  id="instancesRunningTop"
                >
                  {dashboard?.running ?? 0}
                </span>
              </div>
            </div>
            <div className="instance-dashboard-stat instance-dashboard-stat--stopped">
              <span
                className="instance-dashboard-stat__icon"
                aria-hidden="true"
              >
                <AppIcon name="stop" size={18} />
              </span>
              <div className="instance-dashboard-stat__body">
                <span
                  className="instance-dashboard-stat__label"
                  data-i18n="instances_stopped_servers"
                >
                  {t('instances_stopped_servers')}
                </span>
                <span
                  className="instance-dashboard-stat__value"
                  id="instancesStoppedTop"
                >
                  {dashboard?.stopped ?? 0}
                </span>
              </div>
            </div>
            <div className="instance-dashboard-stat instance-dashboard-stat--online">
              <span
                className="instance-dashboard-stat__icon"
                aria-hidden="true"
              >
                <AppIcon name="users" size={16} />
              </span>
              <div className="instance-dashboard-stat__body">
                <span
                  className="instance-dashboard-stat__label"
                  data-i18n="instances_online_all"
                >
                  {t('instances_online_all')}
                </span>
                <span
                  className="instance-dashboard-stat__value"
                  id="instancesOnlineTop"
                >
                  {dashboard?.online ?? 0}
                </span>
              </div>
            </div>
            {dashboard?.hostCpu ||
            dashboard?.hostRam ||
            dashboard?.hostDisk ||
            typeof dashboard?.hostUptime === 'number' ? (
              <div
                className="instance-dashboard-top__divider"
                aria-hidden="true"
              />
            ) : null}
            {dashboard?.hostCpu
              ? (() => {
                  const pct = Math.max(
                    0,
                    Math.min(100, Math.round(dashboard.hostCpu.percent)),
                  );
                  const isCpuDanger = pct >= 90;
                  const isCpuWarn = !isCpuDanger && pct >= 75;
                  const cpuTitle = t(
                    'instances_host_cpu_title',
                    pct,
                    dashboard.hostCpu.cores,
                  );
                  return (
                    <div
                      className={
                        'instance-dashboard-stat instance-dashboard-stat--cpu' +
                        (isCpuDanger
                          ? ' instance-dashboard-stat--cpu-danger'
                          : isCpuWarn
                            ? ' instance-dashboard-stat--cpu-warn'
                            : '')
                      }
                      title={cpuTitle}
                    >
                      <span
                        className="instance-dashboard-stat__icon"
                        aria-hidden="true"
                      >
                        <AppIcon name="cpu" size={16} />
                      </span>
                      <div className="instance-dashboard-stat__body">
                        <span
                          className="instance-dashboard-stat__label"
                          data-i18n="instances_host_cpu"
                        >
                          {t('instances_host_cpu')}
                        </span>
                        <span
                          className="instance-dashboard-stat__value"
                          id="instancesCpuTop"
                        >
                          {pct}
                          <span className="instance-dashboard-stat__unit">
                            %
                          </span>
                        </span>
                      </div>
                    </div>
                  );
                })()
              : null}
            {dashboard?.hostRam
              ? (() => {
                  const usedGb = formatRamGb(dashboard.hostRam.used);
                  const totalGb = formatRamGb(dashboard.hostRam.total);
                  const freeGb = formatRamGb(dashboard.hostRam.free);
                  const pct =
                    dashboard.hostRam.total > 0
                      ? Math.round(
                          (dashboard.hostRam.used / dashboard.hostRam.total) *
                            100,
                        )
                      : 0;
                  const isRamDanger =
                    pct >= 90 ||
                    dashboard.hostRam.free < 1.5 * 1024 * 1024 * 1024;
                  const isRamWarn = !isRamDanger && pct >= 75;
                  const ramTitle = t(
                    'instances_host_ram_title',
                    usedGb,
                    totalGb,
                    pct,
                    freeGb,
                  );
                  return (
                    <div
                      className={
                        'instance-dashboard-stat instance-dashboard-stat--ram' +
                        (isRamDanger
                          ? ' instance-dashboard-stat--ram-danger'
                          : isRamWarn
                            ? ' instance-dashboard-stat--ram-warn'
                            : '')
                      }
                      title={ramTitle}
                    >
                      <span
                        className="instance-dashboard-stat__icon"
                        aria-hidden="true"
                      >
                        <AppIcon name="memory" size={16} />
                      </span>
                      <div className="instance-dashboard-stat__body">
                        <span
                          className="instance-dashboard-stat__label"
                          data-i18n="instances_host_ram"
                        >
                          {t('instances_host_ram')}
                        </span>
                        <span
                          className="instance-dashboard-stat__value instance-dashboard-stat__value--compact-stat"
                          id="instancesRamTop"
                        >
                          {usedGb} / {totalGb}{' '}
                          <span className="instance-dashboard-stat__unit">
                            GB
                          </span>
                        </span>
                      </div>
                    </div>
                  );
                })()
              : null}
            {dashboard?.hostDisk
              ? (() => {
                  const usedGb = formatRamGb(dashboard.hostDisk.used);
                  const totalGb = formatRamGb(dashboard.hostDisk.total);
                  const freeGb = formatRamGb(dashboard.hostDisk.free);
                  const pct =
                    dashboard.hostDisk.total > 0
                      ? Math.round(
                          (dashboard.hostDisk.used / dashboard.hostDisk.total) *
                            100,
                        )
                      : 0;
                  const isDiskDanger =
                    pct >= 90 ||
                    dashboard.hostDisk.free < 10 * 1024 * 1024 * 1024;
                  const isDiskWarn =
                    !isDiskDanger &&
                    (pct >= 80 ||
                      dashboard.hostDisk.free < 25 * 1024 * 1024 * 1024);
                  const diskTitle = t(
                    'instances_host_disk_title',
                    usedGb,
                    totalGb,
                    pct,
                    freeGb,
                  );
                  return (
                    <div
                      className={
                        'instance-dashboard-stat instance-dashboard-stat--disk' +
                        (isDiskDanger
                          ? ' instance-dashboard-stat--disk-danger'
                          : isDiskWarn
                            ? ' instance-dashboard-stat--disk-warn'
                            : '')
                      }
                      title={diskTitle}
                    >
                      <span
                        className="instance-dashboard-stat__icon"
                        aria-hidden="true"
                      >
                        <AppIcon name="disk" size={16} />
                      </span>
                      <div className="instance-dashboard-stat__body">
                        <span
                          className="instance-dashboard-stat__label"
                          data-i18n="instances_host_disk"
                        >
                          {t('instances_host_disk')}
                        </span>
                        <span
                          className="instance-dashboard-stat__value instance-dashboard-stat__value--compact-stat"
                          id="instancesDiskTop"
                        >
                          {usedGb} / {totalGb}{' '}
                          <span className="instance-dashboard-stat__unit">
                            GB
                          </span>
                        </span>
                      </div>
                    </div>
                  );
                })()
              : null}
            {typeof dashboard?.hostUptime === 'number' &&
            dashboard.hostUptime >= 0
              ? (() => {
                  const uptimeFormatted = formatUptime(
                    dashboard.hostUptime,
                    placeholder,
                  );
                  const uptimeTitle = t(
                    'instances_host_uptime_title',
                    uptimeFormatted,
                  );
                  return (
                    <div
                      className="instance-dashboard-stat instance-dashboard-stat--uptime"
                      title={uptimeTitle}
                    >
                      <span
                        className="instance-dashboard-stat__icon"
                        aria-hidden="true"
                      >
                        <AppIcon name="history" size={16} />
                      </span>
                      <div className="instance-dashboard-stat__body">
                        <span
                          className="instance-dashboard-stat__label"
                          data-i18n="instances_host_uptime"
                        >
                          {t('instances_host_uptime')}
                        </span>
                        <span
                          className="instance-dashboard-stat__value instance-dashboard-stat__value--compact-stat"
                          id="instancesUptimeTop"
                        >
                          {uptimeFormatted}
                        </span>
                      </div>
                    </div>
                  );
                })()
              : null}
          </div>
        ) : (
          <>
            <div className="panel-dashboard-top">
              {canSwitchServer ? (
                <>
                  <button
                    type="button"
                    ref={switcherBtnRef}
                    id="btnPanelServerSwitcher"
                    className={
                      'instance-dashboard-stat panel-dashboard-stat--name panel-dashboard-stat--name-switcher' +
                      (switcherOpen ? ' is-open' : '')
                    }
                    aria-label={`${t('dashboard_switch_server')}: ${panelServerName}`}
                    aria-haspopup="listbox"
                    aria-expanded={switcherOpen}
                    disabled={switchingInstance}
                    onClick={toggleSwitcher}
                  >
                    <span
                      className="instance-dashboard-stat__icon"
                      aria-hidden="true"
                    >
                      <AppIcon name="open_panel" size={16} />
                    </span>
                    <div className="instance-dashboard-stat__body">
                      <span
                        className="instance-dashboard-stat__label"
                        data-i18n="dashboard_server_name_label"
                      >
                        {t('dashboard_server_name_label')}
                      </span>
                      <span
                        id="panelServerName"
                        ref={serverNameRef}
                        className="instance-dashboard-stat__value instance-dashboard-stat__value--compact"
                      >
                        {panelServerName}
                      </span>
                    </div>
                    <span
                      className="panel-server-switcher__chevron"
                      aria-hidden="true"
                    >
                      <IconChevronDown size={15} />
                    </span>
                  </button>
                  <AnimatedContextMenu
                    open={switcherOpen}
                    menuRef={switcherMenuRef}
                    id="panelServerSwitcherMenu"
                    className="panel-server-switcher-menu"
                    style={switcherMenuStyle}
                  >
                    <div
                      className="panel-server-switcher-menu__inner"
                      style={{ minWidth: switcherMinWidth }}
                      role="listbox"
                      aria-label={t('dashboard_switch_server')}
                    >
                      {switcherItems.length >= 6 && (
                        <div className="panel-server-switcher-menu__search-wrap">
                          <input
                            ref={switcherSearchRef}
                            type="search"
                            className="input panel-server-switcher-menu__search"
                            placeholder={t('search_placeholder')}
                            value={switcherSearch}
                            onChange={(e) => setSwitcherSearch(e.target.value)}
                            onKeyDown={(e) => {
                              if (
                                e.key === 'Enter' &&
                                filteredSwitcherItems.length > 0
                              ) {
                                e.preventDefault();
                                handlePickServer(
                                  String(filteredSwitcherItems[0].id),
                                );
                              }
                            }}
                          />
                        </div>
                      )}
                      <div className="panel-server-switcher-menu__list">
                        {filteredSwitcherItems.length === 0 ? (
                          <div className="panel-server-switcher-menu__empty muted">
                            {t('instances_search_no_results')}
                          </div>
                        ) : (
                          filteredSwitcherItems.map((it) => {
                            const iid = String(it.id || '');
                            const isCurrent =
                              iid === String(selectedInstanceId || '');
                            const label =
                              String(it.name || '').trim() ||
                              iid ||
                              placeholder;
                            const dotClass = resolveSwitcherDotClass(
                              it,
                              getEffectiveInstanceStatus,
                            );
                            return (
                              <button
                                key={iid}
                                type="button"
                                role="option"
                                aria-selected={isCurrent}
                                className={
                                  'panel-server-switcher-menu__item' +
                                  (isCurrent ? ' is-current' : '')
                                }
                                onClick={() => handlePickServer(iid)}
                              >
                                <span
                                  className={'instance-run-dot' + dotClass}
                                  aria-hidden="true"
                                />
                                <span className="panel-server-switcher-menu__name">
                                  {label}
                                </span>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </AnimatedContextMenu>
                </>
              ) : (
                <div className="instance-dashboard-stat panel-dashboard-stat--name">
                  <span
                    className="instance-dashboard-stat__icon"
                    aria-hidden="true"
                  >
                    <AppIcon name="open_panel" size={16} />
                  </span>
                  <div className="instance-dashboard-stat__body">
                    <span
                      className="instance-dashboard-stat__label"
                      data-i18n="dashboard_server_name_label"
                    >
                      {t('dashboard_server_name_label')}
                    </span>
                    <span
                      id="panelServerName"
                      ref={serverNameRef}
                      className="instance-dashboard-stat__value instance-dashboard-stat__value--compact"
                      title={panelServerName}
                    >
                      {panelServerName}
                    </span>
                  </div>
                </div>
              )}
              <div
                className={
                  'instance-dashboard-stat panel-dashboard-stat--status panel-dashboard-stat--' +
                  kind
                }
                title={status ? statusTooltip(status, t) : undefined}
              >
                <span
                  className="instance-dashboard-stat__icon"
                  aria-hidden="true"
                >
                  <AppIcon name={statusIcon} size={16} />
                </span>
                <div className="instance-dashboard-stat__body">
                  <span
                    className="instance-dashboard-stat__label"
                    data-i18n="server_status"
                  >
                    {t('server_status')}
                  </span>
                  <span
                    id="statusLed"
                    className={
                      'instance-dashboard-stat__value panel-dashboard-stat__value panel-dashboard-stat__value--' +
                      kind
                    }
                    title={status ? statusTooltip(status, t) : undefined}
                  >
                    {status ? statusLabel(status, t) : '—'}
                  </span>
                </div>
              </div>
              <div className="instance-dashboard-stat panel-dashboard-stat--meta">
                <span
                  className="instance-dashboard-stat__icon"
                  aria-hidden="true"
                >
                  <AppIcon name="open_portal" size={16} />
                </span>
                <div className="instance-dashboard-stat__body">
                  <span
                    className="instance-dashboard-stat__label"
                    data-i18n="dashboard_ip_port_label"
                  >
                    {t('dashboard_ip_port_label')}
                  </span>
                  <span
                    id="bindDisplay"
                    className="instance-dashboard-stat__value instance-dashboard-stat__value--compact"
                  >
                    {status?.game_bind || placeholder}
                  </span>
                </div>
              </div>
              <div className="instance-dashboard-stat panel-dashboard-stat--flags">
                <span
                  className="instance-dashboard-stat__icon"
                  aria-hidden="true"
                >
                  <AppIcon name="open_portal" size={16} />
                </span>
                <div className="instance-dashboard-stat__body">
                  <span className="instance-dashboard-stat__label">
                    {t('web_panel_visibility_label')}
                  </span>
                  <div
                    className="panel-dashboard-flags"
                    title={t('web_panel_visibility_label')}
                  >
                    <span
                      id="flagLan"
                      className={
                        'panel-dashboard-flag' +
                        (status?.visibility_lan
                          ? ' panel-dashboard-flag--on'
                          : '')
                      }
                    >
                      LAN
                    </span>
                    <span
                      id="flagPub"
                      className={
                        'panel-dashboard-flag' +
                        (status?.visibility_public
                          ? ' panel-dashboard-flag--on'
                          : '')
                      }
                    >
                      PUB
                    </span>
                    <span
                      id="flagRuv"
                      className={
                        'panel-dashboard-flag' +
                        (status?.require_user_verification
                          ? ' panel-dashboard-flag--on'
                          : '')
                      }
                    >
                      RUV
                    </span>
                  </div>
                </div>
              </div>
              <div className="instance-dashboard-stat panel-dashboard-stat--meta">
                <span
                  className="instance-dashboard-stat__icon"
                  aria-hidden="true"
                >
                  <AppIcon name="update" size={16} />
                </span>
                <div className="instance-dashboard-stat__body">
                  <span className="instance-dashboard-stat__label">
                    {t('web_panel_game_version_label')}
                  </span>
                  <span
                    id="gameVersion"
                    className="instance-dashboard-stat__value instance-dashboard-stat__value--compact"
                  >
                    {formatDashboardGameVersion(
                      status?.game_version,
                      placeholder,
                    )}
                  </span>
                </div>
              </div>
              <div className="instance-dashboard-stat panel-dashboard-stat--online">
                <span
                  className="instance-dashboard-stat__icon"
                  aria-hidden="true"
                >
                  <AppIcon name="users" size={16} />
                </span>
                <div className="instance-dashboard-stat__body">
                  <span
                    className="instance-dashboard-stat__label"
                    data-i18n="players_online"
                  >
                    {t('players_online')}
                  </span>
                  <span
                    id="onlineVal"
                    className="instance-dashboard-stat__value"
                  >
                    {String(status?.online_players?.length ?? 0)}
                  </span>
                </div>
              </div>
              <div className="instance-dashboard-stat panel-dashboard-stat--uptime">
                <span
                  className="instance-dashboard-stat__icon"
                  aria-hidden="true"
                >
                  <AppIcon name="history" size={16} />
                </span>
                <div className="instance-dashboard-stat__body">
                  <span
                    className="instance-dashboard-stat__label"
                    data-i18n="server_uptime"
                  >
                    {t('server_uptime')}
                  </span>
                  <span
                    id="uptimeVal"
                    className="instance-dashboard-stat__value"
                  >
                    {status?.server_running
                      ? formatPanelUptime(status.uptime_seconds, placeholder)
                      : placeholder}
                  </span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
      <div className="status-meta status-meta--right">
        <div className="instance-dashboard-toolbar status-meta__actions status-meta__toolbar-icons">
          <button
            type="button"
            className="instance-dashboard-toolbar__btn"
            id="btnAbout"
            data-i18n-title="about_title"
            title={t('about_title')}
            aria-label={t('about_title')}
            onClick={onAbout}
          >
            <AppIcon name="info" size={18} />
          </button>
          <button
            type="button"
            className="instance-dashboard-toolbar__btn"
            id="btnUserSettings"
            data-i18n-title="web_user_settings_title"
            title={userSettingsTitle}
            aria-label={userSettingsTitle}
            onClick={onUserSettings}
          >
            <AppIcon name="settings_account" size={18} />
          </button>
          <button
            type="button"
            className="instance-dashboard-toolbar__btn instance-dashboard-toolbar__btn--logout"
            id="btnLogout"
            data-i18n-title="web_logout_btn"
            title={t('web_logout_btn')}
            aria-label={t('web_logout_btn')}
            onClick={onLogout}
          >
            <AppIcon name="logout" size={18} />
          </button>
        </div>
      </div>
    </section>
  );
}
