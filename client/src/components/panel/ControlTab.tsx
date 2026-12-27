import { motion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { FactorioUpdateApi } from '../../hooks/useFactorioUpdate';
import type { ServerLogHistoryApi } from '../../hooks/useServerLogHistory';
import type { useServerControl } from '../../hooks/useServerControl';
import type { IncompatibleStartupMod } from '../../types/panel';
import {
  ensureLogStickyFollow,
  formatManagerLogHtml,
  hasActiveSelectionInside,
  scrollLogIfFollowing,
} from '../../lib/logUtils';
import {
  PANEL_BLOCK_VARIANTS,
  PANEL_TAB_VARIANTS,
  listWrapVariants,
} from '../../lib/motionPresets';
import { webEffectsReduced } from '../../theme/webEffects';
import { AppIcon } from '../AppIcon';
import { ServerIpCombobox } from '../ServerIpCombobox';
import { ServerSaveSelect } from '../ServerSaveSelect';
import { RefreshButton } from '../RefreshButton';
import { FactorioUpdateModal } from './FactorioUpdateModal';
import { HybridCoreRebuildModal } from './HybridCoreRebuildModal';
import { ServerLogHistoryModal } from './ServerLogHistoryModal';

type Control = ReturnType<typeof useServerControl>;

const RCON_HISTORY_STORAGE_KEY = 'fcc_rcon_history';
const MAX_RCON_HISTORY = 100;

function getRconStorageKey(instanceId?: string): string {
  const cleanId = String(instanceId ?? '').trim();
  return cleanId ? `fcc_rcon_history_${cleanId}` : RCON_HISTORY_STORAGE_KEY;
}

function loadRconHistory(instanceId?: string): string[] {
  try {
    const key = getRconStorageKey(instanceId);
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (item): item is string => typeof item === 'string',
        );
      }
    }
    // Fallback: check global legacy history if instance history is empty
    if (instanceId) {
      const legacyRaw = localStorage.getItem(RCON_HISTORY_STORAGE_KEY);
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw);
        if (Array.isArray(parsed)) {
          return parsed.filter(
            (item): item is string => typeof item === 'string',
          );
        }
      }
    }
  } catch {
    /* ignore */
  }
  return [];
}

function saveRconHistory(history: string[], instanceId?: string): void {
  try {
    localStorage.setItem(
      getRconStorageKey(instanceId),
      JSON.stringify(history),
    );
  } catch {
    /* ignore */
  }
}

interface ControlTabProps {
  control: Control;
  factorioUpdate: FactorioUpdateApi;
  logHistory: ServerLogHistoryApi;
  reformatLogTimestamps?: boolean;
  colorizeLog?: boolean;
  blockUpdates: boolean;
  isHybridHeadless?: boolean;
  canRebuildHybrid?: boolean;
  canCommands: boolean;
  canMods?: boolean;
  incompatibleStartupMods?: IncompatibleStartupMod[];
  onOpenModsTab?: () => void;
  onDisableIncompatibleMods?: (names: string[]) => void | Promise<unknown>;
  enterDelay?: number;
  instanceId?: string;
  gameVersion?: string;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ControlTab({
  control,
  factorioUpdate,
  logHistory,
  reformatLogTimestamps = true,
  colorizeLog = true,
  blockUpdates,
  isHybridHeadless = false,
  canRebuildHybrid = true,
  canCommands,
  canMods = false,
  incompatibleStartupMods = [],
  onOpenModsTab,
  onDisableIncompatibleMods,
  enterDelay = 0,
  instanceId,
  gameVersion = '',
  t,
}: ControlTabProps) {
  const [hybridModalOpen, setHybridModalOpen] = useState(false);
  const reduced = webEffectsReduced();
  const wrapVariants = reduced ? undefined : listWrapVariants(enterDelay);
  const blockVariants = reduced ? undefined : PANEL_BLOCK_VARIANTS;
  const sectionVariants = reduced ? undefined : PANEL_TAB_VARIANTS;
  const [rconInput, setRconInput] = useState('');
  const [history, setHistory] = useState<string[]>(() =>
    loadRconHistory(instanceId),
  );
  const [historyIndex, setHistoryIndex] = useState(-1);
  const draftRef = useRef('');

  useEffect(() => {
    setHistory(loadRconHistory(instanceId));
    setHistoryIndex(-1);
    draftRef.current = '';
  }, [instanceId]);
  const rconInputRef = useRef<HTMLInputElement>(null);
  const [ipTouched, setIpTouched] = useState(false);
  const [portTouched, setPortTouched] = useState(false);
  const [savingState, setSavingState] = useState<'idle' | 'saving' | 'saved'>(
    'idle',
  );
  const [backupState, setBackupState] = useState<
    'idle' | 'backingUp' | 'backedUp'
  >('idle');
  const [restarting, setRestarting] = useState(false);
  const [cancellingWatchdog, setCancellingWatchdog] = useState(false);
  const [watchdogNowMs, setWatchdogNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!control.autoRestarting) return;
    setWatchdogNowMs(Date.now());
    const id = window.setInterval(() => setWatchdogNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [control.autoRestarting]);

  const handleCancelWatchdog = useCallback(async () => {
    try {
      setCancellingWatchdog(true);
      await control.cancelWatchdog();
    } finally {
      setCancellingWatchdog(false);
    }
  }, [control]);

  const handleRestart = useCallback(async () => {
    try {
      setRestarting(true);
      await control.restart();
    } catch {
      // ignored
    } finally {
      setRestarting(false);
    }
  }, [control]);

  const handleSave = useCallback(async () => {
    try {
      setSavingState('saving');
      await control.saveGame();
      setSavingState('saved');
      setTimeout(() => setSavingState('idle'), 1200);
    } catch {
      setSavingState('idle');
    }
  }, [control]);

  const handleBackup = useCallback(async () => {
    try {
      setBackupState('backingUp');
      await control.backup();
      setBackupState('backedUp');
      setTimeout(() => setBackupState('idle'), 1200);
    } catch {
      setBackupState('idle');
    }
  }, [control]);
  const logRef = useRef<HTMLPreElement>(null);
  const pendingLogHtmlRef = useRef<string | null>(null);
  const logFormatOptions = useMemo(
    () => ({
      reformatTimestamps: reformatLogTimestamps !== false,
      colorize: colorizeLog !== false,
    }),
    [reformatLogTimestamps, colorizeLog],
  );
  const logHtml = useMemo(
    () => formatManagerLogHtml(control.logLines, logFormatOptions),
    [control.logLines, logFormatOptions],
  );

  useEffect(() => {
    ensureLogStickyFollow(logRef.current);
  }, []);

  useLayoutEffect(() => {
    const el = logRef.current;
    if (!el) return;
    if (hasActiveSelectionInside(el)) {
      pendingLogHtmlRef.current = logHtml;
      return;
    }
    pendingLogHtmlRef.current = null;
    el.innerHTML = logHtml;
    scrollLogIfFollowing(el);
  }, [logHtml]);

  useEffect(() => {
    const flushDeferredLogHtml = () => {
      const el = logRef.current;
      if (!el || pendingLogHtmlRef.current === null) return;
      if (hasActiveSelectionInside(el)) return;
      el.innerHTML = pendingLogHtmlRef.current;
      pendingLogHtmlRef.current = null;
      scrollLogIfFollowing(el);
    };
    document.addEventListener('selectionchange', flushDeferredLogHtml);
    return () => {
      document.removeEventListener('selectionchange', flushDeferredLogHtml);
    };
  }, []);

  function onRconKey(ev: KeyboardEvent<HTMLInputElement>) {
    if (ev.key === 'Enter') {
      const trimmed = rconInput.trim();
      if (!trimmed) return;
      ev.preventDefault();

      setHistory((prev) => {
        const next =
          prev.length > 0 && prev[prev.length - 1] === trimmed
            ? prev
            : [...prev, trimmed].slice(-MAX_RCON_HISTORY);
        saveRconHistory(next, instanceId);
        return next;
      });

      setHistoryIndex(-1);
      draftRef.current = '';
      void control.sendRcon(rconInput).then(() => setRconInput(''));
      return;
    }

    if (ev.key === 'ArrowUp') {
      if (history.length === 0) return;
      ev.preventDefault();

      let nextIndex: number;
      if (historyIndex === -1) {
        draftRef.current = rconInput;
        nextIndex = history.length - 1;
      } else {
        nextIndex = Math.max(0, historyIndex - 1);
      }

      setHistoryIndex(nextIndex);
      const cmd = history[nextIndex] ?? '';
      setRconInput(cmd);
      requestAnimationFrame(() => {
        const el = rconInputRef.current;
        if (el) {
          el.setSelectionRange(cmd.length, cmd.length);
        }
      });
      return;
    }

    if (ev.key === 'ArrowDown') {
      if (historyIndex === -1) return;
      ev.preventDefault();

      const nextIndex = historyIndex + 1;
      if (nextIndex >= history.length) {
        setHistoryIndex(-1);
        const draft = draftRef.current;
        setRconInput(draft);
        requestAnimationFrame(() => {
          const el = rconInputRef.current;
          if (el) {
            el.setSelectionRange(draft.length, draft.length);
          }
        });
      } else {
        setHistoryIndex(nextIndex);
        const cmd = history[nextIndex] ?? '';
        setRconInput(cmd);
        requestAnimationFrame(() => {
          const el = rconInputRef.current;
          if (el) {
            el.setSelectionRange(cmd.length, cmd.length);
          }
        });
      }
      return;
    }

    if (ev.key === 'Escape') {
      if (historyIndex !== -1) {
        ev.preventDefault();
        setHistoryIndex(-1);
        const draft = draftRef.current;
        setRconInput(draft);
        requestAnimationFrame(() => {
          const el = rconInputRef.current;
          if (el) {
            el.setSelectionRange(draft.length, draft.length);
          }
        });
      }
    }
  }

  const showStopIcon = control.running || control.kind === 'stopping';
  const showIpError = ipTouched && control.ipError === 'invalid_ip';
  const showPortError = portTouched && control.portError === 'invalid_port';
  const ipErrorMsg = t('control_invalid_ip');
  const portErrorMsg = t('instances_error_invalid_port');
  const showStartupIncompatBanner =
    control.kind === 'error' && incompatibleStartupMods.length > 0;
  const startupCurrentFactorio =
    incompatibleStartupMods[0]?.current_factorio || '?';
  const startupModChips = incompatibleStartupMods.slice(0, 8);
  const startupModOverflow = Math.max(
    0,
    incompatibleStartupMods.length - startupModChips.length,
  );

  return (
    <motion.div
      id="tabPanelMain"
      className="tab-panel tab-panel--active control-tab"
      role="tabpanel"
      aria-labelledby="tabBtnMain"
      variants={wrapVariants}
      initial={reduced ? false : 'hidden'}
      animate={reduced ? undefined : 'show'}
    >
      <motion.div
        className="control-tab__stack"
        variants={sectionVariants}
        initial={reduced ? false : 'hidden'}
        animate={reduced ? undefined : 'show'}
      >
        <motion.section className="control-tab__top" variants={blockVariants}>
          <div className="control-tab__card control-tab__card--launch">
            <div className="control-tab__launch-grid">
              <label
                className={
                  'control-tab__compact-field control-tab__compact-field--ip' +
                  (showIpError ? ' control-tab__compact-field--invalid' : '')
                }
                htmlFor="inpIp"
                title={showIpError ? ipErrorMsg : undefined}
              >
                <span
                  className="control-tab__compact-label"
                  data-i18n="ip_label"
                >
                  {t('ip_label')}
                </span>
                <ServerIpCombobox
                  id="inpIp"
                  className="input control-tab__compact-input control-tab__compact-input--ip"
                  maxLength={45}
                  value={control.ip}
                  hostIps={control.hostIps}
                  placement="bottom"
                  disabled={control.busy}
                  ariaInvalid={showIpError}
                  ariaDescribedby={showIpError ? 'inpIpError' : undefined}
                  onBlur={() => {
                    setIpTouched(true);
                    void control.saveNetworkConfig();
                  }}
                  onChange={(val) => {
                    control.setIp(val);
                    control.scheduleNetworkSave(val, control.port);
                  }}
                  onSelectOption={(val) => {
                    control.setIp(val);
                    setIpTouched(true);
                    void control.saveStartupConfig(val, undefined, undefined);
                  }}
                  t={t}
                />
              </label>
              <label
                className={
                  'control-tab__compact-field control-tab__compact-field--port' +
                  (showPortError ? ' control-tab__compact-field--invalid' : '')
                }
                htmlFor="inpPort"
                title={showPortError ? portErrorMsg : undefined}
              >
                <span
                  className="control-tab__compact-label"
                  data-i18n="port_label"
                >
                  {t('port_label')}
                </span>
                <input
                  type="text"
                  id="inpPort"
                  className="input control-tab__compact-input control-tab__compact-input--port"
                  autoComplete="off"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={5}
                  value={control.port}
                  disabled={control.busy}
                  aria-invalid={showPortError}
                  aria-describedby={showPortError ? 'inpPortError' : undefined}
                  onBlur={() => {
                    setPortTouched(true);
                    void control.saveNetworkConfig();
                  }}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, '');
                    control.setPort(val);
                    control.scheduleNetworkSave(control.ip, val);
                  }}
                />
              </label>
              <div className="control-tab__compact-field control-tab__compact-field--save">
                <span className="control-tab__compact-label">
                  {t('control_save_label')}
                </span>
                <ServerSaveSelect
                  id="selSave"
                  value={control.save}
                  latestLabel={control.latestLabel}
                  saves={control.saves}
                  disabled={control.busy}
                  onChange={(val) => {
                    control.setSave(val);
                    void control.saveStartupConfig(undefined, undefined, val);
                  }}
                  t={t}
                />
              </div>
              <RefreshButton
                className="btn btn--toolbar-icon control-tab__launch-refresh"
                id="btnReloadSaves"
                title={t('saves_manager_refresh')}
                aria-label={t('saves_manager_refresh')}
                disabled={control.busy}
                onClick={() => void control.reloadSaves()}
              />
            </div>
            {(showIpError || showPortError) && (
              <div className="control-tab__launch-errors" role="alert">
                {showIpError && (
                  <p id="inpIpError" className="control-tab__launch-error">
                    {ipErrorMsg}
                  </p>
                )}
                {showPortError && (
                  <p id="inpPortError" className="control-tab__launch-error">
                    {portErrorMsg}
                  </p>
                )}
              </div>
            )}
            <div className="control-tab__console-row">
              {canCommands && (
                <div className="control-tab__rcon">
                  <label
                    htmlFor="inpControlRcon"
                    className="control-tab__field-label"
                    data-i18n="console_label"
                  >
                    {t('console_label')}
                  </label>
                  <input
                    ref={rconInputRef}
                    type="text"
                    id="inpControlRcon"
                    className="input control-rcon__input"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t('console_placeholder')}
                    disabled={!control.running || control.maintLocked}
                    value={rconInput}
                    onChange={(e) => {
                      setRconInput(e.target.value);
                      if (historyIndex === -1) {
                        draftRef.current = e.target.value;
                      }
                    }}
                    onKeyDown={onRconKey}
                  />
                </div>
              )}
              <button
                type="button"
                className="btn btn--with-icon control-tab__history-btn"
                id="btnServerLogHistory"
                data-i18n="server_log_history_btn"
                onClick={() => void logHistory.openDialog()}
              >
                <AppIcon name="history" size={16} />
                {t('server_log_history_btn')}
              </button>
            </div>
          </div>

          <div className="control-tab__card control-tab__card--actions">
            <div className="control-tab__action-grid">
              <button
                type="button"
                className="btn btn--with-icon control-tab__action-btn"
                id="btnStartStop"
                disabled={control.startStopDisabled}
                onClick={() => void control.toggleStartStop()}
              >
                <AppIcon
                  name={
                    control.kind === 'starting' || control.kind === 'stopping'
                      ? 'refresh'
                      : showStopIcon
                        ? 'stop'
                        : 'start'
                  }
                  size={16}
                  className={
                    control.kind === 'starting' || control.kind === 'stopping'
                      ? 'refresh-icon--spinning-infinite'
                      : undefined
                  }
                />
                {control.startStopLabel}
              </button>
              <button
                type="button"
                className="btn btn--with-icon control-tab__action-btn"
                id="btnRestartServer"
                data-i18n="restart_server_btn"
                disabled={
                  control.kind !== 'running' ||
                  control.maintLocked ||
                  restarting
                }
                onClick={() => void handleRestart()}
              >
                <AppIcon
                  name={restarting ? 'refresh' : 'restart'}
                  size={16}
                  className={
                    restarting ? 'refresh-icon--spinning-infinite' : undefined
                  }
                />
                {t('restart_server_btn')}
              </button>
              <button
                type="button"
                className="btn btn--danger btn--with-icon control-tab__action-btn"
                id="btnKill"
                data-i18n="kill_btn"
                disabled={
                  !(
                    control.running ||
                    control.kind === 'starting' ||
                    control.kind === 'stopping'
                  ) || control.maintLocked
                }
                onClick={() => void control.kill().catch(() => {})}
              >
                <AppIcon name="kill" size={16} />
                {t('kill_btn')}
              </button>
              <button
                type="button"
                className="btn btn--with-icon control-tab__action-btn"
                id="btnSaveGame"
                data-i18n="save_game_btn"
                disabled={!control.running || savingState === 'saving'}
                onClick={() => void handleSave()}
              >
                <AppIcon
                  name={
                    savingState === 'saving'
                      ? 'refresh'
                      : savingState === 'saved'
                        ? 'check'
                        : 'save'
                  }
                  size={16}
                  className={
                    savingState === 'saving'
                      ? 'refresh-icon--spinning-infinite'
                      : undefined
                  }
                />
                {t('save_game_btn')}
              </button>
              <button
                type="button"
                className="btn btn--with-icon control-tab__action-btn"
                id="btnBackup"
                data-i18n="backup_btn"
                disabled={!control.running || backupState === 'backingUp'}
                onClick={() => void handleBackup()}
              >
                <AppIcon
                  name={
                    backupState === 'backingUp'
                      ? 'refresh'
                      : backupState === 'backedUp'
                        ? 'check'
                        : 'file_copy'
                  }
                  size={16}
                  className={
                    backupState === 'backingUp'
                      ? 'refresh-icon--spinning-infinite'
                      : undefined
                  }
                />
                {t('backup_btn')}
              </button>
              <button
                type="button"
                className={
                  'btn btn--with-icon control-tab__action-btn' +
                  (factorioUpdate.updateAvailable
                    ? ' btn--update-available'
                    : '')
                }
                id="btnFactorioUpdate"
                data-i18n="about_check_factorio_updates"
                disabled={
                  control.busy ||
                  blockUpdates ||
                  factorioUpdate.checking ||
                  (isHybridHeadless && !canRebuildHybrid)
                }
                title={isHybridHeadless ? t('hybrid_rebuild_title') : undefined}
                onClick={() => {
                  if (isHybridHeadless) {
                    setHybridModalOpen(true);
                  } else {
                    void factorioUpdate.openUpdateFlow();
                  }
                }}
              >
                <AppIcon name="update" size={16} />
                {t('about_check_factorio_updates')}
              </button>
            </div>
          </div>
        </motion.section>

        {control.autoRestarting && (
          <motion.section
            className="control-tab__startup-alert"
            role="status"
            variants={blockVariants}
          >
            <div className="control-tab__startup-alert-main">
              <AppIcon
                name="autostart"
                size={18}
                className="control-tab__startup-alert-icon"
              />
              <div className="control-tab__startup-alert-body">
                <div className="control-tab__startup-alert-title">
                  {control.watchdogNextAt
                    ? t(
                        'status_auto_restarting_timer',
                        control.watchdogAttempt || 1,
                        control.watchdogMaxAttempts || 3,
                        Math.max(
                          0,
                          Math.ceil(
                            (control.watchdogNextAt - watchdogNowMs) / 1000,
                          ),
                        ),
                      )
                    : t(
                        'status_auto_restarting_attempt',
                        control.watchdogAttempt || 1,
                        control.watchdogMaxAttempts || 3,
                      )}
                </div>
                <div className="control-tab__startup-alert-desc">
                  {t('watchdog_banner_desc')}
                </div>
              </div>
            </div>
            <div className="control-tab__startup-alert-actions">
              <button
                type="button"
                id="btnCancelWatchdog"
                className="btn btn--sm btn--danger btn--with-icon"
                disabled={cancellingWatchdog}
                onClick={() => void handleCancelWatchdog()}
              >
                <AppIcon name="stop" size={14} />
                {t('watchdog_cancel_btn')}
              </button>
            </div>
          </motion.section>
        )}

        {showStartupIncompatBanner && (
          <motion.section
            className="control-tab__startup-alert"
            role="alert"
            variants={blockVariants}
          >
            <div className="control-tab__startup-alert-main">
              <AppIcon
                name="warning"
                size={18}
                className="control-tab__startup-alert-icon"
              />
              <div className="control-tab__startup-alert-body">
                <div className="control-tab__startup-alert-title">
                  {t(
                    'server_start_incompatible_mods_title',
                    incompatibleStartupMods.length,
                    startupCurrentFactorio,
                  )}
                </div>
                <div className="control-tab__startup-alert-desc">
                  {t('server_start_incompatible_mods_desc')}
                </div>
                <div className="control-tab__startup-alert-list">
                  {startupModChips.map((item) => (
                    <span
                      key={item.name}
                      className="control-tab__startup-alert-chip"
                    >
                      {item.name}
                      {item.required_factorio
                        ? ` (${item.required_factorio})`
                        : ''}
                    </span>
                  ))}
                  {startupModOverflow > 0 ? (
                    <span className="control-tab__startup-alert-chip control-tab__startup-alert-chip--more">
                      +{startupModOverflow}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
            {canMods && (
              <div className="control-tab__startup-alert-actions">
                {onOpenModsTab ? (
                  <button
                    type="button"
                    className="btn btn--sm btn--with-icon"
                    onClick={onOpenModsTab}
                  >
                    <AppIcon name="packages" size={14} />
                    {t('server_start_incompatible_open_mods_btn')}
                  </button>
                ) : null}
                {onDisableIncompatibleMods ? (
                  <button
                    type="button"
                    className="btn btn--sm btn--danger btn--with-icon"
                    disabled={control.busy || control.maintLocked}
                    onClick={() =>
                      void onDisableIncompatibleMods(
                        incompatibleStartupMods.map((item) => item.name),
                      )
                    }
                  >
                    <AppIcon name="mode_off_on" size={14} />
                    {t('mod_list_disable_incompatible_btn')}
                  </button>
                ) : null}
              </div>
            )}
          </motion.section>
        )}

        <motion.section
          className="panel panel--control-log control-tab__log"
          variants={blockVariants}
        >
          <div className="panel__body">
            <pre
              id="managerLog"
              ref={logRef}
              className="log-view control-tab__log-view"
              tabIndex={0}
            />
          </div>
        </motion.section>
      </motion.div>

      <FactorioUpdateModal factorioUpdate={factorioUpdate} t={t} />
      {isHybridHeadless && instanceId ? (
        <HybridCoreRebuildModal
          open={hybridModalOpen}
          instanceId={instanceId}
          currentVersion={gameVersion}
          serverRunning={control.running}
          onClose={() => setHybridModalOpen(false)}
          t={t}
        />
      ) : null}
      <ServerLogHistoryModal logHistory={logHistory} t={t} />
    </motion.div>
  );
}
