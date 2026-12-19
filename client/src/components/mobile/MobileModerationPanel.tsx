import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { IconBan, IconMessage, IconSend } from '@tabler/icons-react';
import { api } from '../../api/client';
import { isSocketConnected } from '../../api/socket';
import { AppIcon } from '../AppIcon';
import { RefreshButton } from '../RefreshButton';
import { PlayerReasonModal } from '../panel/PlayerReasonModal';
import { PlayerRowMenu } from '../panel/PlayerRowMenu';
import { userHasTab } from '../../hooks/useAuth';
import type { useInstances } from '../../hooks/useInstances';
import { usePlayers } from '../../hooks/usePlayers';
import { useSocketLogLines } from '../../hooks/useSocket';
import { isDemoModeEnabled } from '../../lib/demoMode';
import { instanceMaintenanceManualMode } from '../../lib/instanceUtils';
import {
  notifyApiError,
  resolveApiErrorMessage,
} from '../../lib/networkErrors';
import { notifyErr } from '../../lib/notify';
import { parseActiveBan } from '../../lib/playerUtils';
import type { AuthUser, InstanceItem } from '../../types/instance';

type FeedMode = 'chat' | 'console';

function resolveServerDotClass(
  item: InstanceItem | undefined,
  statusRaw: string,
): string {
  if (!item) return '';
  if (statusRaw === 'restoring') return ' instance-run-dot--restoring';
  if (statusRaw === 'running') return ' instance-run-dot--on';
  if (statusRaw === 'starting') return ' instance-run-dot--starting';
  if (statusRaw === 'stopping') return ' instance-run-dot--stopping';
  if (instanceMaintenanceManualMode(item, () => statusRaw)) {
    return ' instance-run-dot--maintenance-manual';
  }
  if (statusRaw === 'maintenance' || Boolean(item.maintenanceLock)) {
    return ' instance-run-dot--maintenance';
  }
  return '';
}

interface MobileModerationPanelProps {
  enabled: boolean;
  user: AuthUser;
  globalBans: boolean;
  globalAdmins: boolean;
  globalWhitelist: boolean;
  banServerId: string;
  modServerId: string;
  onModServerIdChange: (id: string) => void;
  instances: ReturnType<typeof useInstances>;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function MobileModerationPanel({
  enabled,
  user,
  globalBans,
  globalAdmins,
  globalWhitelist,
  banServerId,
  modServerId,
  onModServerIdChange,
  instances,
  t,
}: MobileModerationPanelProps) {
  const qc = useQueryClient();
  const canPlayers = userHasTab(user, 'players');
  const canControl = userHasTab(user, 'control');
  const canCommands = userHasTab(user, 'commands');
  const canConsole = canControl || canCommands;

  const targetServerId = String(
    modServerId || banServerId || instances.selectedId || '',
  ).trim();
  const targetServer = useMemo(
    () => instances.rows.find((x) => String(x.id) === targetServerId),
    [instances.rows, targetServerId],
  );
  const targetStatus = targetServer
    ? instances.getEffectiveStatus(targetServer)
    : 'stopped';
  const isServerRunning = targetStatus === 'running';
  const runningLike = ['running', 'starting', 'stopping'].includes(
    targetStatus,
  );
  const isRestoring = targetStatus === 'restoring';
  const targetDotClass = resolveServerDotClass(targetServer, targetStatus);
  const targetStatusLabel = t(
    'instances_status_' + String(targetStatus || 'ready'),
  );

  const [syncedServerId, setSyncedServerId] = useState(() =>
    instances.selectedId === targetServerId ? targetServerId : '',
  );
  const [busy, setBusy] = useState(false);

  // Player context menu & reason modal (matching desktop StatsTab)
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPlayer, setMenuPlayer] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 });
  const [reasonModalOpen, setReasonModalOpen] = useState(false);
  const [reasonPlayer, setReasonPlayer] = useState('');
  const [reasonAction, setReasonAction] = useState<'kick' | 'ban'>('kick');

  const { selectInstance } = instances;
  useEffect(() => {
    if (!enabled || !targetServerId) return;
    if (instances.selectedId === targetServerId) {
      setSyncedServerId(targetServerId);
      return;
    }
    let cancelled = false;
    void selectInstance(targetServerId)
      .then(() => {
        if (!cancelled) setSyncedServerId(targetServerId);
      })
      .catch(() => {
        if (!cancelled) setSyncedServerId(targetServerId);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, targetServerId, instances.selectedId, selectInstance]);

  const serverReady = Boolean(
    targetServerId &&
    (syncedServerId === targetServerId ||
      instances.selectedId === targetServerId),
  );

  const players = usePlayers(enabled && canPlayers && serverReady, user, t, {
    instanceId: targetServerId,
  });
  const summary = players.summary;

  const [feedMode, setFeedMode] = useState<FeedMode>(() =>
    canPlayers ? 'chat' : 'console',
  );
  useEffect(() => {
    if (feedMode === 'chat' && !canPlayers && canConsole) {
      setFeedMode('console');
    } else if (feedMode === 'console' && !canConsole && canPlayers) {
      setFeedMode('chat');
    }
  }, [feedMode, canPlayers, canConsole]);

  // ── Live Console & RCON state ────────────────────────────────────────
  const [consoleLines, setConsoleLines] = useState<string[]>([]);
  const [consoleLoading, setConsoleLoading] = useState(false);
  const [rconCommand, setRconCommand] = useState('');
  const [rconBusy, setRconBusy] = useState(false);
  const [rconHistory, setRconHistory] = useState<string[]>([]);
  const [rconHistIdx, setRconHistIdx] = useState(-1);

  const chatFeedRef = useRef<HTMLPreElement>(null);
  const consoleFeedRef = useRef<HTMLPreElement>(null);
  const chatPinnedRef = useRef(true);
  const consolePinnedRef = useRef(true);
  const chatLastScrollTopRef = useRef(0);
  const consoleLastScrollTopRef = useRef(0);
  const logSeqRef = useRef(0);

  const refreshConsoleLogs = useCallback(async () => {
    if (!enabled || !canControl || !targetServerId) return;
    const seq = ++logSeqRef.current;
    setConsoleLoading(true);
    try {
      const qs = new URLSearchParams({
        tail: '160',
        instance_id: targetServerId,
      });
      const res = await api<{
        lines?: string[];
        instance_log_disabled?: boolean;
      }>(`/api/logs?${qs}`);
      if (seq !== logSeqRef.current) return;
      if (res.instance_log_disabled) {
        setConsoleLines([t('server_log_live_disabled')]);
        return;
      }
      setConsoleLines(Array.isArray(res.lines) ? res.lines.map(String) : []);
    } catch (err: unknown) {
      if (seq !== logSeqRef.current) return;
      setConsoleLines([resolveApiErrorMessage(err, t)]);
    } finally {
      if (seq === logSeqRef.current) setConsoleLoading(false);
    }
  }, [enabled, canControl, targetServerId, t]);

  useEffect(() => {
    setConsoleLines([]);
    if (!enabled || !canControl || !targetServerId || feedMode !== 'console') {
      return;
    }
    void refreshConsoleLogs();
    const pollMs = isSocketConnected() ? 25_000 : 3000;
    const timer = window.setInterval(() => {
      void refreshConsoleLogs();
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [enabled, canControl, targetServerId, feedMode, refreshConsoleLogs]);

  const appendWsLogLine = useCallback((line: string) => {
    if (isDemoModeEnabled()) return;
    setConsoleLines((prev) => {
      const next = [...prev, line];
      return next.length > 250 ? next.slice(-250) : next;
    });
  }, []);

  useSocketLogLines(
    enabled && canControl && serverReady && feedMode === 'console',
    appendWsLogLine,
  );

  // Reset sticky pin when switching server or feed tab
  useLayoutEffect(() => {
    chatPinnedRef.current = true;
    consolePinnedRef.current = true;
    chatLastScrollTopRef.current = 0;
    consoleLastScrollTopRef.current = 0;
  }, [targetServerId, feedMode]);

  // Sticky auto-scroll for chat & console feeds
  useLayoutEffect(() => {
    const el = chatFeedRef.current;
    if (!el || !chatPinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
    chatLastScrollTopRef.current = el.scrollTop;
  }, [players.chatText, feedMode]);

  useLayoutEffect(() => {
    const el = consoleFeedRef.current;
    if (!el || !consolePinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
    consoleLastScrollTopRef.current = el.scrollTop;
  }, [consoleLines, feedMode]);

  async function ensureSelectedServer(): Promise<boolean> {
    if (!targetServerId) {
      notifyErr(t('mobile_title'), t('mobile_server_required'));
      return false;
    }
    if (!instances.rows.length) return false;
    if (instances.selectedId !== targetServerId) {
      await instances.selectInstance(targetServerId);
      setSyncedServerId(targetServerId);
    }
    return true;
  }

  async function withSelectedServer(run: () => void | Promise<void>) {
    setBusy(true);
    try {
      const ok = await ensureSelectedServer();
      if (!ok) return;
      await run();
    } catch (e: unknown) {
      notifyApiError(t('mobile_title'), e, t);
    } finally {
      setBusy(false);
    }
  }

  async function runServerAction(
    action: 'start' | 'stop' | 'restart' | 'kill',
  ) {
    if (!targetServerId || busy) return;
    setBusy(true);
    try {
      await instances.quickAction(targetServerId, action);
    } catch (e: unknown) {
      instances.handleError(e);
    } finally {
      setBusy(false);
    }
  }

  async function handleSendChat() {
    if (!players.chatMessage.trim()) return;
    await withSelectedServer(async () => {
      await players.sendChat();
    });
  }

  async function handleSendRcon() {
    const cmd = rconCommand.trim();
    if (!cmd || rconBusy) return;
    if (!isServerRunning) {
      setConsoleLines((prev) => [
        ...prev.slice(-249),
        `[Error] ${t('server_not_running_msg')}`,
      ]);
      return;
    }
    setRconBusy(true);
    try {
      const ok = await ensureSelectedServer();
      if (!ok) return;
      setRconCommand('');
      setRconHistIdx(-1);
      setRconHistory((prev) => {
        const dedup = prev.filter((x) => x !== cmd);
        return [cmd, ...dedup].slice(0, 20);
      });
      const res = await api<{
        ok?: boolean;
        error?: string;
        response?: string;
        output?: string;
      }>('/api/rcon', {
        method: 'POST',
        body: JSON.stringify({ command: cmd, source: 'console' }),
      });
      void qc.invalidateQueries({ queryKey: ['players'] });
      if (!canControl || !isSocketConnected()) {
        if (res?.ok === false) {
          setConsoleLines((prev) => [
            ...prev.slice(-248),
            `> ${cmd}`,
            `${t('error_title')}: ${res.error || 'rcon_failed'}`,
          ]);
        } else {
          const raw = String(res.response || res.output || '').trim();
          const out = raw ? raw.split(/\r?\n/) : [];
          setConsoleLines((prev) => [
            ...prev.slice(-(249 - out.length)),
            `> ${cmd}`,
            ...out,
          ]);
        }
      }
    } catch (err: unknown) {
      const msg = resolveApiErrorMessage(err, t);
      setConsoleLines((prev) => [
        ...prev.slice(-248),
        `> ${cmd}`,
        `${t('error_title')}: ${msg}`,
      ]);
    } finally {
      setRconBusy(false);
    }
  }

  function handleRconKeyDown(ev: KeyboardEvent<HTMLInputElement>) {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      void handleSendRcon();
      return;
    }
    if (ev.key === 'ArrowUp' && rconHistory.length > 0) {
      ev.preventDefault();
      const nextIdx = Math.min(rconHistory.length - 1, rconHistIdx + 1);
      setRconHistIdx(nextIdx);
      setRconCommand(rconHistory[nextIdx] || '');
    } else if (ev.key === 'ArrowDown' && rconHistIdx >= 0) {
      ev.preventDefault();
      const nextIdx = rconHistIdx - 1;
      setRconHistIdx(nextIdx);
      setRconCommand(nextIdx >= 0 ? rconHistory[nextIdx] || '' : '');
    }
  }

  function openPlayerMenu(
    playerName: string,
    ev?: ReactMouseEvent<HTMLElement>,
  ) {
    const clean = playerName.trim();
    if (!clean) return;
    const rect = ev?.currentTarget.getBoundingClientRect();
    const x = ev?.clientX || (rect ? Math.round(rect.left) : 24);
    const y = ev?.clientY || (rect ? Math.round(rect.bottom + 6) : 200);
    setMenuPlayer(clean);
    setMenuPos({ x: Math.round(x), y: Math.round(y) });
    setMenuOpen(true);
  }

  function handleMenuKick(player: string) {
    setReasonPlayer(player);
    setReasonAction('kick');
    setReasonModalOpen(true);
  }

  function handleMenuBan(player: string) {
    setReasonPlayer(player);
    setReasonAction('ban');
    setReasonModalOpen(true);
  }

  function handleReasonSubmit(reason: string) {
    setReasonModalOpen(false);
    if (!reasonPlayer) return;
    void withSelectedServer(() => {
      if (reasonAction === 'ban') {
        players.ban(reasonPlayer, reason);
      } else {
        players.kick(reasonPlayer, reason);
      }
    });
  }

  function handleMenuToggleAdmin(player: string) {
    const isCurrentlyAdmin = adminSet.has(player.toLowerCase());
    void withSelectedServer(() => {
      if (isCurrentlyAdmin) {
        players.removeAdmin(player);
      } else {
        players.addAdmin(player);
      }
    });
  }

  function runWhitelistAdd() {
    void withSelectedServer(async () => {
      await players.whitelistAdd();
    });
  }

  function runWhitelistRemove(name: string) {
    void withSelectedServer(async () => {
      await players.whitelistRemove(name);
    });
  }

  function runWhitelistClear() {
    void withSelectedServer(async () => {
      await players.whitelistClear();
    });
  }

  const disabled = busy || !instances.rows.length;
  const onlineList = useMemo(
    () =>
      (summary?.online || [])
        .map((o) => String(o.name || '').trim())
        .filter(Boolean),
    [summary?.online],
  );
  const parsedBans = useMemo(
    () =>
      (summary?.active_bans || [])
        .map((b) => parseActiveBan(b))
        .filter((b) => Boolean(b.player)),
    [summary?.active_bans],
  );
  const adminSet = useMemo(
    () => new Set(players.admins.map((a) => a.toLowerCase())),
    [players.admins],
  );
  const bannedSet = useMemo(
    () => new Set(parsedBans.map((b) => b.player.toLowerCase())),
    [parsedBans],
  );
  const whitelist = summary?.whitelist_players || [];

  return (
    <>
      {/* 1. Target Server Bar */}
      <section className="mobile-section mobile-section--server-picker">
        <div className="mobile-section__head mobile-section__head--servers">
          <div className="mobile-server-picker__heading">
            {targetServer ? (
              <span
                className={'instance-run-dot' + targetDotClass}
                title={targetStatusLabel}
                aria-label={targetStatusLabel}
              />
            ) : null}
            <h2 className="mobile-section__title mobile-servers-heading__title">
              {t('mobile_moderation_server')}
            </h2>
          </div>
          {canControl && targetServer ? (
            <div className="mobile-section-tools">
              <div
                className="instance-servers-toolbar mobile-toolbar"
                role="group"
                aria-label={String(targetServer.name || targetServerId)}
              >
                <div className="instance-servers-toolbar__segment">
                  <button
                    type="button"
                    className="instance-servers-toolbar__btn"
                    disabled={disabled || runningLike || isRestoring}
                    title={t('start_btn')}
                    aria-label={t('start_btn')}
                    onClick={() => void runServerAction('start')}
                  >
                    <AppIcon name="start" size={18} />
                  </button>
                  <button
                    type="button"
                    className="instance-servers-toolbar__btn instance-servers-toolbar__btn--danger"
                    disabled={disabled || !runningLike || isRestoring}
                    title={t('stop_btn')}
                    aria-label={t('stop_btn')}
                    onClick={() => void runServerAction('stop')}
                  >
                    <AppIcon name="stop" size={18} />
                  </button>
                  <button
                    type="button"
                    className="instance-servers-toolbar__btn"
                    disabled={disabled || !runningLike || isRestoring}
                    title={t('restart_btn')}
                    aria-label={t('restart_btn')}
                    onClick={() => void runServerAction('restart')}
                  >
                    <AppIcon name="restart" size={18} />
                  </button>
                  <button
                    type="button"
                    className="instance-servers-toolbar__btn instance-servers-toolbar__btn--danger"
                    disabled={disabled || !runningLike || isRestoring}
                    title={t('kill_btn')}
                    aria-label={t('kill_btn')}
                    onClick={() => void runServerAction('kill')}
                  >
                    <AppIcon name="kill" size={18} />
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
        <div className="mobile-section__body mobile-server-picker-body">
          <select
            id="mobileBanServer"
            className="input mobile-server-picker__select"
            value={targetServerId}
            disabled={disabled}
            aria-label={t('mobile_moderation_server')}
            onChange={(e) => onModServerIdChange(e.target.value)}
          >
            {instances.rows.map((it) => {
              const iid = String(it.id);
              const st = instances.getEffectiveStatus(it);
              const online = Number(it.onlineCount || 0);
              const dot = st === 'running' ? '● ' : '○ ';
              const suffix = online > 0 ? ` (${online})` : '';
              return (
                <option key={iid} value={iid}>
                  {dot}
                  {String(it.name || iid)}
                  {suffix}
                </option>
              );
            })}
          </select>
        </div>
      </section>

      {/* 2. Compact Live Chat & RCON Console */}
      {(canPlayers || canConsole) && (
        <section className="mobile-section mobile-section--live-desk">
          <div className="mobile-section__head mobile-live-desk__head">
            {canPlayers && canConsole ? (
              <div className="mobile-seg-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={feedMode === 'chat'}
                  className={
                    'mobile-seg-tabs__btn' +
                    (feedMode === 'chat' ? ' is-active' : '')
                  }
                  onClick={() => setFeedMode('chat')}
                >
                  <IconMessage size={15} />
                  <span>{t('mobile_chat_tab')}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={feedMode === 'console'}
                  className={
                    'mobile-seg-tabs__btn' +
                    (feedMode === 'console' ? ' is-active' : '')
                  }
                  onClick={() => setFeedMode('console')}
                >
                  <AppIcon name="terminal" size={15} />
                  <span>{t('mobile_console_tab')}</span>
                </button>
              </div>
            ) : (
              <h2 className="mobile-section__title">
                {feedMode === 'chat'
                  ? t('chat_log_viewer_title')
                  : t('mobile_console_tab')}
              </h2>
            )}
            <RefreshButton
              className="mobile-icon-btn"
              size={16}
              title={t('mobile_refresh_btn')}
              aria-label={t('mobile_refresh_btn')}
              disabled={disabled}
              loading={consoleLoading}
              onClick={() => {
                if (feedMode === 'chat') {
                  void players.reload();
                } else {
                  void refreshConsoleLogs();
                }
              }}
            />
          </div>

          <div className="mobile-section__body mobile-live-desk__body">
            {feedMode === 'chat' && canPlayers ? (
              <>
                <pre
                  ref={chatFeedRef}
                  id="mobileChatFeed"
                  className="mobile-live-feed"
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    const atBottom =
                      el.scrollHeight - el.scrollTop - el.clientHeight < 40;
                    if (atBottom) {
                      chatPinnedRef.current = true;
                    } else if (
                      el.scrollTop <
                      chatLastScrollTopRef.current - 2
                    ) {
                      chatPinnedRef.current = false;
                    }
                    chatLastScrollTopRef.current = el.scrollTop;
                    if (atBottom) {
                      chatPinnedRef.current = true;
                    } else if (
                      el.scrollTop <
                      chatLastScrollTopRef.current - 2
                    ) {
                      chatPinnedRef.current = false;
                    }
                    chatLastScrollTopRef.current = el.scrollTop;
                  }}
                >
                  {players.chatText.trim()
                    ? players.chatText
                    : t('mobile_chat_empty')}
                </pre>
                <div className="mobile-compose-row">
                  <input
                    id="mobileChatInput"
                    type="text"
                    className="input mobile-compose-row__input"
                    autoComplete="off"
                    maxLength={512}
                    disabled={disabled || !isServerRunning}
                    placeholder={
                      isServerRunning
                        ? t('players_send_message_placeholder')
                        : t('server_not_running_msg')
                    }
                    value={players.chatMessage}
                    onChange={(e) => players.setChatMessage(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleSendChat();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn--primary mobile-compose-row__send"
                    disabled={
                      disabled ||
                      !isServerRunning ||
                      !players.chatMessage.trim()
                    }
                    title={t('players_send_message_btn')}
                    aria-label={t('players_send_message_btn')}
                    onClick={() => void handleSendChat()}
                  >
                    <IconSend size={17} />
                  </button>
                </div>
              </>
            ) : (
              <>
                <pre
                  ref={consoleFeedRef}
                  id="mobileConsoleFeed"
                  className="mobile-live-feed mobile-live-feed--mono"
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    const atBottom =
                      el.scrollHeight - el.scrollTop - el.clientHeight < 40;
                    if (atBottom) {
                      consolePinnedRef.current = true;
                    } else if (
                      el.scrollTop <
                      consoleLastScrollTopRef.current - 2
                    ) {
                      consolePinnedRef.current = false;
                    }
                    consoleLastScrollTopRef.current = el.scrollTop;
                  }}
                >
                  {consoleLines.length > 0
                    ? consoleLines.join('\n')
                    : t('mobile_console_empty')}
                </pre>
                {canCommands && (
                  <div className="mobile-compose-row">
                    <input
                      id="mobileRconInput"
                      type="text"
                      className="input mobile-compose-row__input mobile-compose-row__input--mono"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={disabled || rconBusy || !isServerRunning}
                      placeholder={
                        isServerRunning
                          ? t('console_placeholder')
                          : t('server_not_running_msg')
                      }
                      value={rconCommand}
                      onChange={(e) => setRconCommand(e.target.value)}
                      onKeyDown={handleRconKeyDown}
                    />
                    <button
                      type="button"
                      className="btn btn--primary mobile-compose-row__send"
                      disabled={
                        disabled ||
                        rconBusy ||
                        !isServerRunning ||
                        !rconCommand.trim()
                      }
                      title={t('console_label')}
                      aria-label={t('console_label')}
                      onClick={() => void handleSendRcon()}
                    >
                      <IconSend size={17} />
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      )}

      {/* 3. Roster Chips & Moderation Controls */}
      {canPlayers && (
        <>
          <section className="mobile-section mobile-section--moderation">
            <div className="mobile-section__head mobile-section__head--plain">
              <h2 className="mobile-section__title mobile-servers-heading__title">
                {t('mobile_moderation_title')}
              </h2>
            </div>

            <div className="mobile-section__body">
              {/* Online Players Chips */}
              <div className="mobile-roster-group">
                <div className="mobile-roster-group__head">
                  <span className="mobile-roster-group__title">
                    {t('players_online')}
                  </span>
                  <span className="mobile-roster-group__count">
                    {onlineList.length}
                  </span>
                </div>
                {onlineList.length === 0 ? (
                  <p className="mobile-roster-empty">
                    {t('mobile_online_empty')}
                  </p>
                ) : (
                  <div className="mobile-player-chips">
                    {onlineList.map((name) => {
                      const isAdm = adminSet.has(name.toLowerCase());
                      return (
                        <button
                          key={name}
                          type="button"
                          className={
                            'mobile-player-chip mobile-player-chip--online' +
                            (isAdm ? ' is-admin' : '')
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            openPlayerMenu(name, e);
                          }}
                        >
                          <span
                            className="mobile-player-chip__dot"
                            aria-hidden="true"
                          />
                          {isAdm && (
                            <AppIcon
                              name="person_shield"
                              size={14}
                              className="mobile-player-chip__shield"
                            />
                          )}
                          <span className="mobile-player-chip__name">
                            {name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Active Bans Chips */}
              <div className="mobile-roster-group">
                <div className="mobile-roster-group__head">
                  <span className="mobile-roster-group__title">
                    {t('active_bans')}
                    {globalBans ? ` (${t('mobile_global_short')})` : ''}
                  </span>
                  <div className="mobile-roster-group__tools">
                    <span className="mobile-roster-group__count">
                      {parsedBans.length}
                    </span>
                    {parsedBans.length > 0 && (
                      <button
                        type="button"
                        className="mobile-roster-clear-btn"
                        disabled={disabled}
                        onClick={() =>
                          void withSelectedServer(async () => {
                            await players.bansClear();
                          })
                        }
                      >
                        {t('reset_btn')}
                      </button>
                    )}
                  </div>
                </div>
                {parsedBans.length === 0 ? (
                  <p className="mobile-roster-empty">
                    {t('mobile_bans_empty')}
                  </p>
                ) : (
                  <div className="mobile-player-chips">
                    {parsedBans.map((b, idx) => (
                      <button
                        key={`${b.player}-${idx}`}
                        type="button"
                        className="mobile-player-chip mobile-player-chip--ban"
                        title={
                          b.reason && b.reason !== '—' ? b.reason : undefined
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          openPlayerMenu(b.player, e);
                        }}
                      >
                        <IconBan size={13} aria-hidden="true" />
                        <span className="mobile-player-chip__name">
                          {b.player}
                        </span>
                        {b.reason && b.reason !== '—' && (
                          <span className="mobile-player-chip__reason">
                            {b.reason}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Admins Chips */}
              {players.admins.length > 0 && (
                <div className="mobile-roster-group">
                  <div className="mobile-roster-group__head">
                    <span className="mobile-roster-group__title">
                      {t('admin_editor_title')}
                      {globalAdmins ? ` (${t('mobile_global_short')})` : ''}
                    </span>
                    <span className="mobile-roster-group__count">
                      {players.admins.length}
                    </span>
                  </div>
                  <div className="mobile-player-chips">
                    {players.admins.map((name) => (
                      <button
                        key={name}
                        type="button"
                        className="mobile-player-chip mobile-player-chip--admin"
                        onClick={(e) => {
                          e.stopPropagation();
                          openPlayerMenu(name, e);
                        }}
                      >
                        <AppIcon
                          name="person_shield"
                          size={14}
                          className="mobile-player-chip__shield"
                        />
                        <span className="mobile-player-chip__name">{name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(onlineList.length > 0 ||
                parsedBans.length > 0 ||
                players.admins.length > 0) && (
                <p className="mobile-hint mobile-tap-hint">
                  {t('mobile_tap_player_hint')}
                </p>
              )}

              {/* Manual player lookup to open the same action menu */}
              <div className="mobile-compose-row">
                <input
                  id="mobileModerationPlayer"
                  className="input mobile-compose-row__input"
                  type="text"
                  autoComplete="off"
                  value={players.moderationPlayer}
                  disabled={disabled}
                  placeholder={t('ban_player_name')}
                  onChange={(e) => players.setModerationPlayer(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && players.moderationPlayer.trim()) {
                      e.preventDefault();
                      openPlayerMenu(players.moderationPlayer);
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn mobile-compose-row__send"
                  disabled={disabled || !players.moderationPlayer.trim()}
                  title={t('mobile_moderation_title')}
                  aria-label={t('mobile_moderation_title')}
                  onClick={(e) => {
                    e.stopPropagation();
                    openPlayerMenu(players.moderationPlayer, e);
                  }}
                >
                  <AppIcon name="person_shield" size={18} />
                </button>
              </div>
            </div>
          </section>

          {/* 4. Whitelist */}
          <section className="mobile-section mobile-section--whitelist">
            <div className="mobile-section__head mobile-section__head--plain">
              <h2 className="mobile-section__title mobile-servers-heading__title">
                {t('whitelist_tab')}
                {globalWhitelist ? ` (${t('mobile_global_short')})` : ''}
              </h2>
            </div>
            <div className="mobile-section__body">
              <p className="hint mobile-whitelist-status">
                <span>{t('whitelist_status_label')}</span>{' '}
                <strong>
                  {summary?.whitelist_enabled
                    ? t('whitelist_status_enabled')
                    : t('whitelist_status_disabled')}
                </strong>
              </p>
              <div className="mobile-whitelist-form">
                <input
                  id="mobileWhitelistPlayer"
                  className="input"
                  type="text"
                  autoComplete="off"
                  value={players.whitelistPlayer}
                  disabled={disabled}
                  placeholder={t('ban_player_name')}
                  onChange={(e) => players.setWhitelistPlayer(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') runWhitelistAdd();
                  }}
                />
                <button
                  type="button"
                  className="btn btn--with-icon mobile-whitelist-form__btn"
                  disabled={disabled}
                  onClick={() => runWhitelistAdd()}
                >
                  <AppIcon name="person_add" size={16} />
                  {t('add_btn')}
                </button>
                <button
                  type="button"
                  className="btn btn--danger btn--with-icon mobile-whitelist-form__btn"
                  disabled={disabled}
                  onClick={() => runWhitelistClear()}
                >
                  <AppIcon name="reset" size={16} />
                  {t('reset_btn')}
                </button>
              </div>
              <ul className="mobile-whitelist-list">
                {!whitelist.length ? (
                  <li className="mobile-whitelist-list__empty">
                    {t('mobile_whitelist_empty')}
                  </li>
                ) : (
                  whitelist.map((name) => (
                    <li key={name} className="mobile-whitelist-list__item">
                      <span className="mobile-whitelist-list__name">
                        {name}
                      </span>
                      <button
                        type="button"
                        className="btn btn-remove btn--with-icon mobile-whitelist-list__remove"
                        disabled={disabled}
                        onClick={() => runWhitelistRemove(name)}
                      >
                        <AppIcon name="delete" size={16} />
                        {t('delete_btn')}
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </div>
          </section>

          <PlayerRowMenu
            open={menuOpen}
            player={menuPlayer}
            position={menuPos}
            isAdmin={
              menuPlayer ? adminSet.has(menuPlayer.toLowerCase()) : false
            }
            isBanned={
              menuPlayer ? bannedSet.has(menuPlayer.toLowerCase()) : false
            }
            canEditAdmins={players.canEditAdmins}
            onClose={() => setMenuOpen(false)}
            onKick={handleMenuKick}
            onBan={handleMenuBan}
            onUnban={(pl) => void withSelectedServer(() => players.unban(pl))}
            onMute={(pl) => void withSelectedServer(() => players.mute(pl))}
            onUnmute={(pl) => void withSelectedServer(() => players.unmute(pl))}
            onPurge={(pl) => void withSelectedServer(() => players.purge(pl))}
            onToggleAdmin={handleMenuToggleAdmin}
            t={t}
          />

          <PlayerReasonModal
            open={reasonModalOpen}
            player={reasonPlayer}
            action={reasonAction}
            onClose={() => setReasonModalOpen(false)}
            onSubmit={handleReasonSubmit}
            t={t}
          />
        </>
      )}
    </>
  );
}
