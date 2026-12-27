import {
  Injectable,
  Logger,
  OnModuleDestroy,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { spawn, execFile, ChildProcessWithoutNullStreams } from 'child_process';
import { promisify } from 'util';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { randomBytes } from 'crypto';
import { StringDecoder } from 'string_decoder';
import { PathManager } from './path-manager';
import { readJsonFile, writeJsonFile } from '../common/json-store';
import { RconService } from './rcon.service';
import type { GlobalChatHooks } from './global-chat/global-chat.types';
import { InstanceItem } from '../common/types';
import { PathsService } from '../config/paths.service';
import { InstancesService } from '../instances/instances.service';
import { LogRotationService } from '../logging/log-rotation.service';
import { trimHost } from '../common/trim.util';
import {
  isValidGameBindIp,
  isValidGamePort,
} from '../common/network-validation';
import { FccConfigService } from '../config/fcc-config.service';
import { FirewallService } from './firewall/firewall.service';
import {
  ensureServerSettingsFile,
  ensureServerSettingsOptionsFromWebPanel,
  gameVersion,
  hasSpaceAge,
  safeJoin,
} from './ops-utils';
import {
  parseIncompatibleStartupMods,
  parseMissingStartupDependencies,
  recordMissingStartupDepLine,
  type IncompatibleStartupMod,
} from './mod-deps';
import { InstanceHistoryService } from './instance-history.service';
import { panelLogLineTimestamp, panelTimestamp } from '../common/datetime.util';
import { EventsGateway } from '../ws/events.gateway';
import {
  FactorioLogSessionState,
  LIVE_LOG_RING_MAX,
  liveLogTail,
  trimLiveLogRing,
} from '../shared/factorio-log-timestamps';
import { NotificationsService } from '../notifications/notifications.service';
import type { CrashWatchdogNotifInfo } from '../notifications/notifications-config';
import {
  recordPlayerJoin,
  recordPlayerLeave,
  batchAddPlayerOnlineSeconds,
} from './players/player-stats-storage';

export interface InstanceRuntime {
  proc: ChildProcessWithoutNullStreams | null;
  startedAt: number;
  bind: string;
  saveName: string;
  serverPath: string;
  logRing: string[];
  sessionRawLines: string[];
  logSession: FactorioLogSessionState;
  logPath: string;
  stopping: boolean;
  inGame: boolean;
  wasEverInGame: boolean;
  onlinePlayers: Record<string, string>;
  playerLastTick: Record<string, number>;
  rconHost: string;
  rconPort: number;
  rconPassword: string;
  lastExitCode: number;
  lastStartFailed: boolean;
  missingStartupDependencies: string[];
  missingStartupDepsSeen: Set<string>;
  incompatibleStartupMods: IncompatibleStartupMod[];
  gameVersion: string;
  sawShutdownMarker: boolean;
  sawSaveProgress100: boolean;
  sawRemoteQuit: boolean;
  killRequested: boolean;
  stopWatchdogActive: boolean;
  serverShutdownLogged: boolean;
  shutdownMarkerAt: number;
  shutdownKillScheduled: boolean;
  instanceId: string;
}

const STOP_WATCHDOG_POLL_MS = 500;
const STOP_WATCHDOG_TIMEOUT_SEC = 30;
const STOP_SAVE_FALLBACK_MS = 180_000;
const STOP_MARKER_KILL_DELAY_MS = 4000;
const STOP_WAIT_POLL_MS = 450;
const MAX_STARTUP_RAW_LINES = 2000;
export const WATCHDOG_BACKOFF_SEC = [10, 30, 90] as const;
export const WATCHDOG_STABLE_RESET_MS = 10 * 60 * 1000;
const CRASH_LOG_TAIL_LINES = 15;
const CRASH_LOG_TAIL_MAX_CHARS = 1200;

export interface CrashWatchdogStatus {
  active: true;
  attempt: number;
  maxAttempts: number;
  nextRestartAt: number;
}

interface CrashWatchdogEntry {
  attempts: number;
  pendingAttempt: number | null;
  nextRestartAt: number | null;
  timer: NodeJS.Timeout | null;
  stableResetTimer: NodeJS.Timeout | null;
}

export function extractCrashLogTail(
  lines: readonly string[],
  maxLines = CRASH_LOG_TAIL_LINES,
): string {
  if (!Array.isArray(lines) || lines.length === 0) return '';
  const filtered: string[] = [];
  for (let i = lines.length - 1; i >= 0 && filtered.length < maxLines; i -= 1) {
    const line = String(lines[i] || '').trim();
    if (!line) continue;
    if (
      line.includes('*** SERVER SHUTDOWN COMPLETE ***') ||
      line.includes('*** CRASH WATCHDOG')
    ) {
      continue;
    }
    filtered.push(line);
  }
  if (!filtered.length) return '';
  filtered.reverse();
  const joined = filtered.join('\n');
  return joined.length > CRASH_LOG_TAIL_MAX_CHARS
    ? `…${joined.slice(-(CRASH_LOG_TAIL_MAX_CHARS - 1))}`
    : joined;
}

function createUtf8LinePump(onLine: (line: string) => void): {
  push: (chunk: Buffer | string) => void;
  flush: () => void;
} {
  const decoder = new StringDecoder('utf8');
  let remainder = '';

  const drainText = (text: string): void => {
    const combined = remainder + text;
    const parts = combined.split(/\r?\n/);
    remainder = parts.pop() ?? '';
    for (const line of parts) {
      if (!line) continue;
      onLine(line);
    }
  };

  return {
    push: (chunk: Buffer | string) => {
      const decoded = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      if (decoded) drainText(decoded);
    },
    flush: () => {
      const tail = remainder + decoder.end();
      remainder = '';
      for (const line of tail.split(/\r?\n/)) {
        if (!line) continue;
        onLine(line);
      }
    },
  };
}

const execFileAsync = promisify(execFile);

const CHAT_LOG_TAG_RE = /\[CHAT\]/i;
const JOIN_RE = /\[JOIN\]\s+([^\s]+)\s+joined the game/i;
const LEAVE_RE = /\[LEAVE\]\s+([^\s]+)\s+left the game/i;
const KICK_RE = /\[KICK\]\s+([^\s]+)\s+was kicked by/i;
const BAN_RE = /\[BAN\]\s+([^\s]+)\s+was banned by/i;
const KICK_DETAIL_RE =
  /\[KICK\]\s+([^\s]+)\s+was kicked by\s+([^\s.]+)(?:\.\s*Reason:\s*(.*))?/i;
const BAN_DETAIL_RE =
  /\[BAN\]\s+([^\s]+)\s+was banned by\s+([^\s.]+)(?:\.\s*Reason:\s*(.*))?/i;
const UNBAN_DETAIL_RE =
  /(?:\[UNBAN\]\s+([^\s]+)\s+was unbanned by\s+([^\s.]+)|([^\s]+)\s+was unbanned by\s+([^\s.]+))/i;
const MUTE_MSG_RE = /([^\s]+)\s+was muted by\s+([^\s.]+)/i;
const UNMUTE_MSG_RE = /([^\s]+)\s+was unmuted by\s+([^\s.]+)/i;
const PROMOTE_MSG_RE =
  /([^\s]+)\s+(?:was promoted to admin|was added to the admin list)\s+by\s+([^\s.]+)/i;
const DEMOTE_MSG_RE =
  /([^\s]+)\s+(?:was demoted from admin|was removed from the admin list)\s+by\s+([^\s.]+)/i;
const WHITELIST_ADD_MSG_RE =
  /([^\s]+)\s+was added to the whitelist by\s+([^\s.]+)/i;
const WHITELIST_REMOVE_MSG_RE =
  /([^\s]+)\s+was removed from the whitelist by\s+([^\s.]+)/i;
const WHITELIST_CLEAR_MSG_RE =
  /(?:Whitelist was cleared by\s+([^\s.]+)|Whitelist has been cleared)/i;
const COMMAND_RE = /\[COMMAND\]\s*([^\s:]+)(?:\s+\(command\))?:\s+(.*)/i;
const COMMAND_FAILED_RE =
  /\[COMMAND\]\s*([^\s]+)\s+tried to run a command, which isn't allowed for them:\s+(.*)/i;
const SAVE_PROGRESS_100_RE = /saving progress:\s*100(?:\.0+)?%/i;

@Injectable()
export class RuntimeService implements OnModuleDestroy {
  private readonly log = new Logger(RuntimeService.name);
  readonly runtimes = new Map<string, InstanceRuntime>();
  private readonly startingInstances = new Set<string>();
  private readonly watchdogs = new Map<string, CrashWatchdogEntry>();
  private shuttingDown = false;

  private playerStatsTimer: NodeJS.Timeout | null = null;
  private readonly stopHooks: ((instanceId: string) => void)[] = [];
  private globalChatHooks: GlobalChatHooks | null = null;

  getWatchdogStatus(instanceId: string): CrashWatchdogStatus | null {
    const iid = String(instanceId || '').trim();
    if (!iid) return null;
    const entry = this.watchdogs.get(iid);
    if (
      !entry ||
      !entry.timer ||
      entry.pendingAttempt === null ||
      entry.nextRestartAt === null
    ) {
      return null;
    }
    return {
      active: true,
      attempt: entry.pendingAttempt,
      maxAttempts: WATCHDOG_BACKOFF_SEC.length,
      nextRestartAt: entry.nextRestartAt,
    };
  }

  cancelWatchdog(
    instanceId: string,
    resetAttempts = true,
    logCancelled = true,
  ): boolean {
    const iid = String(instanceId || '').trim();
    if (!iid) return false;
    const entry = this.watchdogs.get(iid);
    if (!entry) return false;
    const wasPending = entry.timer !== null;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.clearWatchdogStableTimer(iid);
    entry.pendingAttempt = null;
    entry.nextRestartAt = null;
    if (resetAttempts) {
      entry.attempts = 0;
    }
    if (wasPending) {
      if (logCancelled) {
        this.appendSystemLog(
          iid,
          '*** CRASH WATCHDOG: Auto-restart cancelled ***',
        );
      }
      const rt = this.runtimes.get(iid);
      if (rt) {
        this.emitRuntimeStatus(rt);
      } else {
        this.emitIdleWatchdogStatus(iid);
      }
    }
    return wasPending;
  }

  private getOrCreateWatchdog(instanceId: string): CrashWatchdogEntry {
    let entry = this.watchdogs.get(instanceId);
    if (!entry) {
      entry = {
        attempts: 0,
        pendingAttempt: null,
        nextRestartAt: null,
        timer: null,
        stableResetTimer: null,
      };
      this.watchdogs.set(instanceId, entry);
    }
    return entry;
  }

  private clearWatchdogStableTimer(instanceId: string): void {
    const entry = this.watchdogs.get(instanceId);
    if (entry?.stableResetTimer) {
      clearTimeout(entry.stableResetTimer);
      entry.stableResetTimer = null;
    }
  }

  private scheduleWatchdogStabilityReset(instanceId: string): void {
    const entry = this.watchdogs.get(instanceId);
    if (!entry || entry.attempts <= 0) return;
    this.clearWatchdogStableTimer(instanceId);
    entry.stableResetTimer = setTimeout(() => {
      entry.stableResetTimer = null;
      entry.attempts = 0;
    }, WATCHDOG_STABLE_RESET_MS);
    entry.stableResetTimer.unref?.();
  }

  private emitIdleWatchdogStatus(instanceId: string): void {
    try {
      const wd = this.getWatchdogStatus(instanceId);
      const item = this.instances.getById(instanceId);
      this.eventsGateway.emitStatusUpdate(instanceId, {
        server_running: false,
        server_starting: false,
        server_stopping: false,
        status_kind: wd ? 'auto_restarting' : 'stopped',
        watchdog_active: !!wd,
        watchdog_attempt: wd?.attempt ?? 0,
        watchdog_max_attempts: wd?.maxAttempts ?? WATCHDOG_BACKOFF_SEC.length,
        watchdog_next_at: wd?.nextRestartAt ?? null,
        last_start_failed: false,
        last_exit_code: 0,
        game_bind: `0.0.0.0:${item?.port || '34197'}`,
        uptime_seconds: null,
        online_players: [],
        game_version: item ? gameVersion(item.serverPath) : '',
      });
    } catch {
      /* ignore WS errors */
    }
  }

  private async runWatchdogRestart(
    instanceId: string,
    attempt: number,
  ): Promise<void> {
    const entry = this.watchdogs.get(instanceId);
    if (!entry) return;
    entry.timer = null;
    entry.pendingAttempt = null;
    entry.nextRestartAt = null;
    if (this.shuttingDown) return;
    const item = this.instances.getById(instanceId);
    if (
      !item ||
      item.crashWatchdogEnabled === false ||
      item.maintenanceLock ||
      this.isRunning(instanceId)
    ) {
      entry.attempts = 0;
      const rt = this.runtimes.get(instanceId);
      if (rt) this.emitRuntimeStatus(rt);
      return;
    }
    this.appendSystemLog(
      instanceId,
      `*** CRASH WATCHDOG: Starting server (attempt ${attempt}/${WATCHDOG_BACKOFF_SEC.length}) ***`,
    );
    const res = await this.start(item, { fromWatchdog: true });
    if (!res.ok) {
      this.appendSystemLog(
        instanceId,
        `*** CRASH WATCHDOG: Restart attempt ${attempt}/${WATCHDOG_BACKOFF_SEC.length} aborted (${res.error || 'start_failed'}) ***`,
      );
      entry.attempts = 0;
      const rt = this.runtimes.get(instanceId);
      if (rt) this.emitRuntimeStatus(rt);
      else this.emitIdleWatchdogStatus(instanceId);
    }
  }

  registerStopHook(fn: (instanceId: string) => void): void {
    this.stopHooks.push(fn);
  }

  setGlobalChatHooks(hooks: GlobalChatHooks): void {
    this.globalChatHooks = hooks;
  }

  getOnlinePlayersSnapshot(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const [id, rt] of this.runtimes.entries()) {
      if (!rt.proc || rt.proc.exitCode !== null) continue;
      out[id] = Object.keys(rt.onlinePlayers);
    }
    return out;
  }

  constructor(
    private readonly rcon: RconService,
    private readonly paths: PathsService,
    private readonly instances: InstancesService,
    private readonly logRotation: LogRotationService,
    private readonly config: FccConfigService,
    private readonly firewall: FirewallService,
    private readonly instanceHistory: InstanceHistoryService,
    private readonly eventsGateway: EventsGateway,
    @Inject(forwardRef(() => NotificationsService))
    private readonly notifications: NotificationsService,
  ) {
    this.playerStatsTimer = setInterval(() => {
      this.flushOnlinePlayersStats();
    }, 60000);
    this.playerStatsTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    for (const iid of this.watchdogs.keys()) {
      this.cancelWatchdog(iid, true, false);
    }
    if (this.playerStatsTimer) {
      clearInterval(this.playerStatsTimer);
      this.playerStatsTimer = null;
    }
    this.flushOnlinePlayersStats();

    const running = [...this.runtimes.values()].filter(
      (rt) => rt.proc && rt.proc.exitCode === null,
    );
    if (!running.length) return;

    this.log.log(
      `Panel shutting down — sending graceful stop to ${running.length} instance(s)...`,
    );

    // Send RCON /quit to all running instances in parallel (same as Stop button)
    await Promise.allSettled(
      running.map(async (rt) => {
        const ep = this.rconEndpoint(rt.instanceId);
        if (!ep) {
          // No RCON credentials — fall back to SIGTERM
          try {
            rt.proc?.kill('SIGTERM');
          } catch {
            /* ignore */
          }
          return;
        }
        try {
          rt.stopping = true;
          rt.inGame = false;
          await this.rcon.run(ep.host, ep.port, ep.password, '/quit', 10000);
          this.log.log(
            `[${this.instanceLabel(rt.instanceId)}] Graceful /quit sent`,
          );
        } catch {
          // RCON failed or server already closing — fall back to SIGTERM
          try {
            rt.proc?.kill('SIGTERM');
          } catch {
            /* ignore */
          }
        }
      }),
    );

    // Wait up to 35s for all processes to exit, then force-kill stragglers
    const SHUTDOWN_WAIT_MS = 35_000;
    const deadline = Date.now() + SHUTDOWN_WAIT_MS;
    const stillRunning = () =>
      running.filter((rt) => rt.proc && rt.proc.exitCode === null);

    while (Date.now() < deadline && stillRunning().length > 0) {
      await new Promise((r) => setTimeout(r, 500));
    }

    const stuck = stillRunning();
    if (stuck.length > 0) {
      const stuckNames = stuck
        .map((rt) => this.instanceLabel(rt.instanceId))
        .join(', ');
      this.log.warn(
        `${stuck.length} instance(s) [${stuckNames}] did not stop in time — force killing`,
      );
      await Promise.allSettled(stuck.map((rt) => this.forceKillProc(rt)));
    } else {
      this.log.log('All instances stopped gracefully');
    }
  }

  get(instanceId: string): InstanceRuntime | undefined {
    return this.runtimes.get(instanceId);
  }

  isRunning(instanceId: string): boolean {
    const rt = this.runtimes.get(instanceId);
    return !!(rt?.proc && rt.proc.exitCode === null);
  }

  async waitUntilStopped(
    instanceId: string,
    timeoutMs: number,
  ): Promise<boolean> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (Date.now() < deadline) {
      if (!this.isRunning(instanceId)) return true;
      await new Promise((r) => setTimeout(r, STOP_WAIT_POLL_MS));
    }
    return !this.isRunning(instanceId);
  }

  private instanceLabel(id: string, name?: string): string {
    const trimmed = (name || this.instances.getById(id)?.name || '').trim();
    if (trimmed && trimmed !== id) {
      return `"${trimmed}" (${id})`;
    }
    return id;
  }

  async start(
    item: InstanceItem,
    opts?: { fromWatchdog?: boolean },
  ): Promise<{ ok: boolean; error?: string }> {
    const iid = item.id;
    if (!opts?.fromWatchdog) {
      this.cancelWatchdog(iid, true, false);
    }
    if (this.isRunning(iid) || this.startingInstances.has(iid)) {
      return { ok: false, error: 'already_busy' };
    }
    this.startingInstances.add(iid);
    try {
      return await this.startInternal(item, opts);
    } finally {
      this.startingInstances.delete(iid);
    }
  }

  private async startInternal(
    item: InstanceItem,
    opts?: { fromWatchdog?: boolean },
  ): Promise<{ ok: boolean; error?: string }> {
    const iid = item.id;
    if (this.isRunning(iid)) return { ok: false, error: 'already_busy' };

    this.log.log(`Starting instance ${this.instanceLabel(iid, item.name)}`);

    const pm = new PathManager(item.serverPath);
    if (!existsSync(pm.serverSettings)) {
      const ensured = ensureServerSettingsFile(
        item.serverPath,
        ensureServerSettingsOptionsFromWebPanel(this.config.webPanel),
      );
      if (!ensured.ok) return { ok: false, error: 'missing_server_settings' };
    }
    if (!existsSync(pm.serverSettings))
      return { ok: false, error: 'missing_server_settings' };
    if (!existsSync(pm.savesDir)) return { ok: false, error: 'no_saves' };

    let saveName = (item.launchSave || '').trim();
    const forceLatestOnCrash =
      opts?.fromWatchdog === true && item.crashWatchdogLatestSave !== false;
    if (forceLatestOnCrash || !saveName || saveName === 'latest') {
      saveName = pm.latestSave() || saveName;
    }
    if (!saveName || saveName === 'latest')
      return { ok: false, error: 'no_saves' };
    if (/[/\\]/.test(saveName) || saveName === '.' || saveName.includes('..')) {
      return { ok: false, error: 'save_not_found' };
    }
    const savePath = safeJoin(pm.savesDir, saveName);
    if (!savePath || !existsSync(savePath))
      return { ok: false, error: 'save_not_found' };

    const exe = pm.findFactorioExe();
    if (!exe) return { ok: false, error: 'no_factorio_exe' };
    this.log.debug(
      `[${this.instanceLabel(iid, item.name)}] Selected executable: ${exe}`,
    );

    const ip = (item.ip || '0.0.0.0').trim();
    const port = String(item.port || '34197').trim();
    if (!isValidGameBindIp(ip)) return { ok: false, error: 'invalid_ip' };
    if (!isValidGamePort(port)) return { ok: false, error: 'invalid_port' };
    const pInt = parseInt(port, 10);

    let rconPassword = (item.rconPassword || '').trim();
    if (!rconPassword) rconPassword = randomBytes(12).toString('base64url');
    const rconPort = item.rconPort || 27015;

    const args = [
      '--start-server',
      savePath,
      '--server-settings',
      pm.serverSettings,
      '--server-adminlist',
      existsSync(pm.adminList) ? pm.adminList : 'server-adminlist.json',
      '--bind',
      `${ip}:${port}`,
      '--rcon-port',
      String(rconPort),
      '--rcon-password',
      rconPassword,
    ];

    const logPath = this.paths.instanceLogPath(iid);
    mkdirSync(dirname(logPath), { recursive: true });

    await this.firewall.tryApplyOnGameStart(exe, pInt);

    // Clean up any orphan Factorio process left from a previous panel crash
    await this.cleanupOrphanOnPorts(iid, pInt, rconPort);

    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(exe, args, {
        cwd: item.serverPath,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      return { ok: false, error: String(e) };
    }

    const rt: InstanceRuntime = {
      proc,
      startedAt: Date.now() / 1000,
      bind: `${ip}:${port}`,
      saveName,
      serverPath: item.serverPath,
      logRing: [],
      sessionRawLines: [],
      logSession: new FactorioLogSessionState(),
      logPath,
      stopping: false,
      inGame: false,
      wasEverInGame: false,
      onlinePlayers: {},
      playerLastTick: {},
      rconHost: '127.0.0.1',
      rconPort,
      rconPassword,
      lastExitCode: 0,
      lastStartFailed: false,
      missingStartupDependencies: [],
      missingStartupDepsSeen: new Set<string>(),
      incompatibleStartupMods: [],
      gameVersion: gameVersion(item.serverPath),
      sawShutdownMarker: false,
      sawSaveProgress100: false,
      sawRemoteQuit: false,
      killRequested: false,
      stopWatchdogActive: false,
      serverShutdownLogged: false,
      shutdownMarkerAt: 0,
      shutdownKillScheduled: false,
      instanceId: iid,
    };
    this.runtimes.set(iid, rt);

    const handleOutputLine = (line: string) => {
      if (this.parseRuntimeLine(rt, line)) return;
      if (!rt.wasEverInGame) {
        if (rt.sessionRawLines.length >= MAX_STARTUP_RAW_LINES) {
          rt.sessionRawLines.shift();
        }
        rt.sessionRawLines.push(line);
      }
      this.appendGameLogLine(rt, rt.logSession.formatLine(line));
    };
    const stdoutPump = createUtf8LinePump(handleOutputLine);
    const stderrPump = createUtf8LinePump(handleOutputLine);
    proc.stdout.on('data', stdoutPump.push);
    proc.stderr.on('data', stderrPump.push);
    proc.on('close', (code, signal) => {
      stdoutPump.flush();
      stderrPump.flush();
      this.clearWatchdogStableTimer(rt.instanceId);
      const sig =
        typeof signal === 'string' && signal.length > 0 ? signal : null;
      const graceful =
        this.shuttingDown ||
        rt.sawShutdownMarker ||
        rt.sawRemoteQuit ||
        rt.killRequested;
      const abnormalExit = !graceful && ((code ?? 0) !== 0 || sig !== null);
      rt.lastExitCode = code ?? (abnormalExit ? -1 : 0);
      rt.lastStartFailed = abnormalExit && !rt.wasEverInGame;
      const crashLogTail =
        abnormalExit && rt.wasEverInGame ? extractCrashLogTail(rt.logRing) : '';
      if (rt.lastStartFailed && !rt.missingStartupDependencies.length) {
        rt.missingStartupDependencies = parseMissingStartupDependencies(
          rt.sessionRawLines,
          hasSpaceAge(rt.serverPath),
        );
      }
      if (rt.lastStartFailed) {
        rt.incompatibleStartupMods = parseIncompatibleStartupMods(
          rt.sessionRawLines,
        );
      }
      let crashWatchdogNotif: CrashWatchdogNotifInfo | undefined;
      if (rt.lastStartFailed) {
        this.cancelWatchdog(rt.instanceId, true, false);
        try {
          this.instanceHistory.recordStartupError(rt.serverPath, {
            exit_code: rt.lastExitCode,
            missing_deps: rt.missingStartupDependencies.slice(),
          });
        } catch {
          /* ignore history failures */
        }
        // Notify: start failed
        void this.notifications.onServerStartFailed(
          rt.instanceId,
          rt.lastExitCode,
        );
      } else if (abnormalExit) {
        const currentItem = this.instances.getById(rt.instanceId);
        const watchdogEligible =
          !this.shuttingDown &&
          !!currentItem &&
          currentItem.crashWatchdogEnabled !== false &&
          !currentItem.maintenanceLock;
        if (watchdogEligible) {
          const entry = this.getOrCreateWatchdog(rt.instanceId);
          if (entry.timer) {
            clearTimeout(entry.timer);
            entry.timer = null;
          }
          if (entry.attempts < WATCHDOG_BACKOFF_SEC.length) {
            const attempt = entry.attempts + 1;
            const delaySec = WATCHDOG_BACKOFF_SEC[attempt - 1];
            const nextRestartAt = Date.now() + delaySec * 1000;
            entry.attempts = attempt;
            entry.pendingAttempt = attempt;
            entry.nextRestartAt = nextRestartAt;
            entry.timer = setTimeout(() => {
              void this.runWatchdogRestart(rt.instanceId, attempt);
            }, delaySec * 1000);
            entry.timer.unref?.();
            crashWatchdogNotif = {
              status: 'scheduled',
              attempt,
              maxAttempts: WATCHDOG_BACKOFF_SEC.length,
              delaySec,
            };
          } else {
            entry.attempts = 0;
            entry.pendingAttempt = null;
            entry.nextRestartAt = null;
            crashWatchdogNotif = {
              status: 'exhausted',
              attempt: WATCHDOG_BACKOFF_SEC.length,
              maxAttempts: WATCHDOG_BACKOFF_SEC.length,
            };
          }
        }
        // Notify: crash (died unexpectedly or killed)
        void this.notifications.onServerCrash(rt.instanceId, rt.lastExitCode, {
          signal: sig,
          logTail: crashLogTail,
          watchdog: crashWatchdogNotif,
        });
      } else {
        // Notify: server stopped normally
        void this.notifications.onServerStopped(rt.instanceId);
      }
      if (Object.keys(rt.onlinePlayers).length > 0) {
        const now = Date.now();
        rt.playerLastTick = rt.playerLastTick || {};
        for (const [name] of Object.entries(rt.onlinePlayers)) {
          const lastTick = rt.playerLastTick[name] || now;
          const elapsed = Math.max(0, Math.floor((now - lastTick) / 1000));
          recordPlayerLeave(rt.serverPath, name, elapsed);
          this.appendPlayerHistory(rt, name, 'LEAVE');
        }
        rt.onlinePlayers = {};
        rt.playerLastTick = {};
        try {
          this.eventsGateway.emitPlayersUpdate(rt.instanceId, rt.onlinePlayers);
        } catch {
          /* ignore WS errors */
        }
      }
      rt.proc = null;
      rt.inGame = false;
      rt.stopping = false;
      rt.stopWatchdogActive = false;
      // Close the persistent RCON socket for this instance
      this.rcon.close(rt.rconHost, rt.rconPort);
      try {
        this.globalChatHooks?.onInstanceClosed(rt.instanceId);
      } catch {
        /* ignore global chat cleanup errors */
      }
      this.emitServerShutdownLogOnce(rt);
      if (crashWatchdogNotif?.status === 'scheduled') {
        this.appendRuntimeEvent(
          rt,
          `*** CRASH WATCHDOG: Auto-restart attempt ${crashWatchdogNotif.attempt}/${crashWatchdogNotif.maxAttempts} in ${crashWatchdogNotif.delaySec ?? 0}s ***`,
        );
      } else if (crashWatchdogNotif?.status === 'exhausted') {
        this.appendRuntimeEvent(
          rt,
          `*** CRASH WATCHDOG: Auto-restart stopped after ${crashWatchdogNotif.maxAttempts} failed attempts ***`,
        );
      }

      if (
        !rt.lastStartFailed &&
        (graceful || (code ?? 0) === 0) &&
        rt.wasEverInGame &&
        !rt.killRequested
      ) {
        for (const hook of this.stopHooks) {
          try {
            hook(rt.instanceId);
          } catch {
            /* ignore stop hook errors */
          }
        }
      }
      // Push status change: server process exited
      this.emitRuntimeStatus(rt);
    });

    this.emitRuntimeStatus(rt);
    return { ok: true };
  }

  private rconEndpoint(instanceId: string): {
    host: string;
    port: number;
    password: string;
  } | null {
    const rt = this.runtimes.get(instanceId);
    if (rt) {
      return {
        host: rt.rconHost,
        port: rt.rconPort,
        password: rt.rconPassword,
      };
    }
    const item = this.instances.getById(instanceId);
    if (!item) return null;
    const password = String(item.rconPassword || '').trim();
    if (!password) return null;
    return {
      host:
        trimHost(item.ip, '127.0.0.1') === '0.0.0.0'
          ? '127.0.0.1'
          : trimHost(item.ip, '127.0.0.1'),
      port: item.rconPort || 27015,
      password,
    };
  }

  async stop(
    instanceId: string,
  ): Promise<{ ok: boolean; error?: string; forced_kill?: boolean }> {
    this.log.log(`Stopping instance ${this.instanceLabel(instanceId)}`);
    const cancelledWatchdog = this.cancelWatchdog(instanceId, true, true);
    const rt = this.runtimes.get(instanceId);
    if ((!rt?.proc || rt.proc.exitCode !== null) && cancelledWatchdog) {
      return { ok: true };
    }
    const ep = this.rconEndpoint(instanceId);
    if (!ep) {
      if (!rt?.proc || rt.proc.exitCode !== null)
        return { ok: false, error: 'not_running' };
      return { ok: false, error: 'rcon_password_missing' };
    }

    if (rt) {
      rt.sawSaveProgress100 = false;
      rt.sawShutdownMarker = false;
      rt.shutdownMarkerAt = 0;
      rt.shutdownKillScheduled = false;
      rt.sawRemoteQuit = false;
    }

    try {
      await this.rcon.run(ep.host, ep.port, ep.password, '/quit', 25000);
      if (rt && rt.proc && rt.proc.exitCode === null) {
        rt.stopping = true;
        rt.inGame = false;
        this.emitRuntimeStatus(rt);
        if (rt.sawShutdownMarker) {
          this.scheduleShutdownKill(rt);
        }
        this.startStopWatchdog(rt);
      }
      return { ok: true };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: `rcon_stop_failed: ${msg}` };
    }
  }

  async kill(instanceId: string): Promise<{ ok: boolean; error?: string }> {
    this.log.log(`Killing instance ${this.instanceLabel(instanceId)}`);
    const cancelledWatchdog = this.cancelWatchdog(instanceId, true, true);
    const rt = this.runtimes.get(instanceId);
    if (!rt?.proc || rt.proc.exitCode !== null) {
      return cancelledWatchdog
        ? { ok: true }
        : { ok: false, error: 'not_running' };
    }
    rt.killRequested = true;
    rt.inGame = false;
    rt.stopping = false;
    rt.stopWatchdogActive = false;
    await this.forceKillProc(rt);
    return { ok: true };
  }

  async rconExec(
    instanceId: string,
    command: string,
    forceSlashPrefix = true,
  ): Promise<{ ok: boolean; output?: string; error?: string }> {
    const ep = this.rconEndpoint(instanceId);
    if (!ep) {
      const item = this.instances.getById(instanceId);
      if (!item) return { ok: false, error: 'instance_not_found' };
      if (!this.runtimes.has(instanceId))
        return { ok: false, error: 'not_running' };
      return { ok: false, error: 'rcon_password_missing' };
    }
    try {
      const output = await this.rcon.run(
        ep.host,
        ep.port,
        ep.password,
        command,
        20000,
        forceSlashPrefix,
      );
      return { ok: true, output };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: msg };
    }
  }

  logTail(instanceId: string, tail: number): string[] {
    const rt = this.runtimes.get(instanceId);
    if (!rt) return [];
    return liveLogTail(rt.logRing, rt.logSession.anchorLine, tail);
  }

  appendConsoleLog(
    instanceId: string,
    command: string,
    result: { ok: boolean; output?: string; error?: string },
  ): void {
    const rt = this.runtimes.get(instanceId);
    if (!rt) return;
    this.appendGameLogLine(rt, `${panelLogLineTimestamp()}  > ${command}`);
    if (result.ok) {
      const out = String(result.output || '').trim();
      if (out) {
        for (const line of out.split(/\r?\n/)) {
          this.appendGameLogLine(rt, line);
        }
      }
    } else {
      const err = String(result.error || 'rcon_failed').trim();
      this.appendGameLogLine(rt, `${panelLogLineTimestamp()}  Error: ${err}`);
    }
  }

  appendSystemLog(instanceId: string, message: string): void {
    const iid = String(instanceId || '').trim();
    const text = String(message || '').trim();
    if (!iid || !text) return;
    const line = `${panelLogLineTimestamp()}  ${text}`;
    const rt = this.runtimes.get(iid);
    if (rt) {
      this.appendGameLogLine(rt, line);
      return;
    }
    if (this.logRotation.logWriteInstanceEnabled()) {
      const logPath = this.paths.instanceLogPath(iid);
      mkdirSync(dirname(logPath), { recursive: true });
      this.logRotation.appendLine(logPath, line);
    }
    try {
      this.eventsGateway.emitLogLine(iid, line);
    } catch {
      /* ignore WS errors */
    }
  }

  private startStopWatchdog(rt: InstanceRuntime): void {
    if (rt.stopWatchdogActive) return;
    if (process.platform !== 'win32') return;
    rt.stopWatchdogActive = true;
    void this.runStopWatchdog(rt);
  }

  /** Windows: Factorio often hangs after graceful shutdown — kill after log markers (original FCC). */
  private async runStopWatchdog(rt: InstanceRuntime): Promise<void> {
    const wall0 = Date.now();
    let budgetStart: number | null = null;

    try {
      while (true) {
        const proc = rt.proc;
        if (!proc || proc.exitCode !== null) {
          rt.stopping = false;
          return;
        }

        const now = Date.now();
        const wallElapsed = now - wall0;

        if (budgetStart === null) {
          if (rt.sawSaveProgress100 || wallElapsed >= STOP_SAVE_FALLBACK_MS) {
            budgetStart = now;
          }
        }

        const afterMarkerMs =
          rt.shutdownMarkerAt > 0 ? now - rt.shutdownMarkerAt : 0;
        const shutdownOk =
          rt.sawShutdownMarker && afterMarkerMs >= STOP_MARKER_KILL_DELAY_MS;

        if (shutdownOk) {
          await this.finalizeShutdownKill(rt);
          return;
        }

        if (
          budgetStart !== null &&
          now - budgetStart >= STOP_WATCHDOG_TIMEOUT_SEC * 1000
        ) {
          this.appendRuntimeEvent(rt, 'Stopping server process...');
          await this.finalizeShutdownKill(rt);
          return;
        }

        await new Promise((r) => setTimeout(r, STOP_WATCHDOG_POLL_MS).unref());
      }
    } finally {
      rt.stopWatchdogActive = false;
    }
  }

  private scheduleShutdownKill(rt: InstanceRuntime): void {
    if (
      rt.shutdownKillScheduled ||
      process.platform !== 'win32' ||
      !rt.stopping
    )
      return;
    rt.shutdownKillScheduled = true;
    setTimeout(() => {
      void this.finalizeShutdownKill(rt);
    }, STOP_MARKER_KILL_DELAY_MS).unref();
  }

  private async finalizeShutdownKill(rt: InstanceRuntime): Promise<void> {
    if (rt.killRequested) return;
    const proc = rt.proc;
    if (!proc || proc.exitCode !== null) {
      rt.stopping = false;
      rt.stopWatchdogActive = false;
      return;
    }
    this.emitServerShutdownLogOnce(rt);
    await this.forceKillProc(rt);
    rt.stopping = false;
    rt.stopWatchdogActive = false;
  }

  private async findListeningPid(port: number): Promise<number | null> {
    if (port < 1) return null;

    if (process.platform === 'win32') {
      try {
        const { stdout } = await execFileAsync('netstat', ['-ano'], {
          encoding: 'utf8',
          windowsHide: true,
        });
        const needle = `:${port}`;
        for (const line of stdout.split(/\r?\n/)) {
          if (!line.includes('LISTENING') || !line.includes(needle)) continue;
          const parts = line.trim().split(/\s+/);
          const pid = parseInt(parts[parts.length - 1] || '', 10);
          if (pid > 0) return pid;
        }
      } catch {
        /* ignore */
      }
      return null;
    }

    // Linux: try `ss` first, fall back to `netstat`
    try {
      const { stdout } = await execFileAsync(
        'ss',
        ['-Htnlp', `sport`, `= :${port}`],
        { encoding: 'utf8' },
      );
      const match = /pid=(\d+)/.exec(stdout);
      if (match) return parseInt(match[1], 10);
    } catch {
      /* ss not available */
    }
    try {
      const { stdout } = await execFileAsync('netstat', ['-tlnp'], {
        encoding: 'utf8',
      });
      const needle = `:${port}`;
      for (const line of stdout.split(/\r?\n/)) {
        if (!line.includes('LISTEN') || !line.includes(needle)) continue;
        // netstat -tlnp format: ... LISTEN <pid>/<name>
        const pidMatch = /(\d+)\//.exec(line.split(/\s+/).pop() || '');
        if (pidMatch) return parseInt(pidMatch[1], 10);
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  /**
   * Before spawning a new instance, check if its ports are already occupied
   * by an orphan Factorio process (left from a panel crash). Kill it if found.
   */
  private async cleanupOrphanOnPorts(
    instanceId: string,
    gamePort: number,
    rconPort: number,
  ): Promise<void> {
    const pids = new Set<number>();

    // RCON port (TCP) is the most reliable indicator — if it's held, Factorio is running
    const rconPid = await this.findListeningPid(rconPort);
    if (rconPid) pids.add(rconPid);

    const gamePid = await this.findListeningPid(gamePort);
    if (gamePid) pids.add(gamePid);

    if (!pids.size) return;

    this.log.warn(
      `[${this.instanceLabel(instanceId)}] Orphan process detected on ports ${gamePort}/${rconPort}` +
        ` (PID ${[...pids].join(', ')}) — cleaning up before start`,
    );

    for (const pid of pids) {
      try {
        if (process.platform === 'win32') {
          await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            windowsHide: true,
          });
        } else {
          process.kill(pid, 'SIGTERM');
        }
      } catch {
        /* ignore — process may have already exited */
      }
    }

    // Give the OS a moment to free the ports before we spawn
    await new Promise((r) => setTimeout(r, 600));
  }

  private async forceKillProc(rt: InstanceRuntime): Promise<void> {
    const proc = rt.proc;
    if (!proc || proc.exitCode !== null) return;
    rt.killRequested = true;

    const killPid = async (pid: number) => {
      if (process.platform === 'win32') {
        await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
        });
        return;
      }
      process.kill(pid, 'SIGKILL');
    };

    // Kill the known process tree immediately first without waiting for netstat
    if (proc.pid) {
      try {
        await killPid(proc.pid);
      } catch {
        /* ignore */
      }
    }
    if (proc.exitCode === null) {
      try {
        proc.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }

    const pids = new Set<number>();
    const item = this.instances.getById(rt.instanceId);
    const gamePort = parseInt(String(item?.port || ''), 10);
    if (gamePort > 0) {
      const byPort = await this.findListeningPid(gamePort);
      if (byPort && byPort !== proc.pid) pids.add(byPort);
    }
    if (item?.rconPort) {
      const byRcon = await this.findListeningPid(item.rconPort);
      if (byRcon && byRcon !== proc.pid) pids.add(byRcon);
    }

    for (const pid of pids) {
      try {
        await killPid(pid);
      } catch {
        /* try next */
      }
    }
  }

  private appendGameLogLine(rt: InstanceRuntime, line: string): void {
    rt.logRing.push(line);
    rt.logRing = trimLiveLogRing(
      rt.logRing,
      rt.logSession.anchorLine,
      LIVE_LOG_RING_MAX,
    );
    if (this.logRotation.logWriteInstanceEnabled()) {
      this.logRotation.appendLine(rt.logPath, line);
    }
    // Push log line to WebSocket subscribers
    try {
      this.eventsGateway.emitLogLine(rt.instanceId, line);
    } catch {
      /* ignore WS errors */
    }
  }

  private appendRuntimeEvent(rt: InstanceRuntime, text: string): void {
    this.appendGameLogLine(rt, `${panelLogLineTimestamp()}  ${text}`);
  }

  private emitServerShutdownLogOnce(rt: InstanceRuntime): void {
    if (rt.serverShutdownLogged) return;
    rt.serverShutdownLogged = true;
    this.appendRuntimeEvent(rt, '*** SERVER SHUTDOWN COMPLETE ***');
  }

  private parseRuntimeLine(rt: InstanceRuntime, line: string): boolean {
    if (this.globalChatHooks?.onStdoutLine(rt.instanceId, line)) {
      return true;
    }

    if (CHAT_LOG_TAG_RE.test(line)) {
      this.logRotation.appendLine(join(rt.serverPath, 'chat_log.txt'), line);
      // Push chat line to WebSocket subscribers
      try {
        this.eventsGateway.emitChatLine(rt.instanceId, line);
      } catch {
        /* ignore WS errors */
      }
      // Notify: chat relay — parse author and message from [CHAT] line
      // Format: "2025-01-01 12:00:00 [CHAT] PlayerName: message text"
      const chatMatch = /\[CHAT\]\s+([^:]+?):\s+(.+)$/i.exec(line);
      if (chatMatch?.[1] && chatMatch?.[2]) {
        void this.notifications.onChatMessage(
          rt.instanceId,
          chatMatch[1].trim(),
          chatMatch[2].trim(),
        );
      }
    }

    const commandFailedMatch = COMMAND_FAILED_RE.exec(line);
    if (commandFailedMatch?.[1] && commandFailedMatch?.[2]) {
      const actor = commandFailedMatch[1];
      const command = commandFailedMatch[2];
      if (actor !== '<system>' && actor !== 'system') {
        this.instanceHistory.recordInGameCommand(
          rt.serverPath,
          actor,
          command,
          false,
          'command_not_allowed',
        );
        // Force the client to update history panel
        try {
          this.eventsGateway.emitPlayersUpdate(rt.instanceId, rt.onlinePlayers);
        } catch {
          /* ignore WS errors */
        }
      }
    } else {
      const commandMatch = COMMAND_RE.exec(line);
      if (commandMatch?.[1] && commandMatch?.[2]) {
        const actor = commandMatch[1];
        const command = commandMatch[2];
        if (actor !== '<system>' && actor !== 'system') {
          this.instanceHistory.recordInGameCommand(
            rt.serverPath,
            actor,
            command,
            true,
          );
          // Force the client to update history panel
          try {
            this.eventsGateway.emitPlayersUpdate(
              rt.instanceId,
              rt.onlinePlayers,
            );
          } catch {
            /* ignore WS errors */
          }
        }

        // Moderation commands
        const cmdText = command.trim();
        const purgeM = /^\/purge\s+([^\s]+)/i.exec(cmdText);
        if (purgeM?.[1]) {
          void this.notifications.onModeration(
            rt.instanceId,
            'purge',
            purgeM[1],
            actor,
          );
        }
        const muteM = /^\/mute\s+([^\s]+)/i.exec(cmdText);
        if (muteM?.[1]) {
          void this.notifications.onModeration(
            rt.instanceId,
            'mute',
            muteM[1],
            actor,
          );
        }
        const unmuteM = /^\/unmute\s+([^\s]+)/i.exec(cmdText);
        if (unmuteM?.[1]) {
          void this.notifications.onModeration(
            rt.instanceId,
            'unmute',
            unmuteM[1],
            actor,
          );
        }
        const unbanM = /^\/unban\s+([^\s]+)/i.exec(cmdText);
        if (unbanM?.[1]) {
          void this.notifications.onModeration(
            rt.instanceId,
            'unban',
            unbanM[1],
            actor,
          );
        }
        const banM = /^\/ban\s+([^\s]+)(?:\s+(.*))?/i.exec(cmdText);
        if (banM?.[1]) {
          void this.notifications.onModeration(
            rt.instanceId,
            'ban',
            banM[1],
            actor,
            banM[2]?.trim(),
          );
        }
        const kickM = /^\/kick\s+([^\s]+)(?:\s+(.*))?/i.exec(cmdText);
        if (kickM?.[1]) {
          void this.notifications.onModeration(
            rt.instanceId,
            'kick',
            kickM[1],
            actor,
            kickM[2]?.trim(),
          );
        }
        const promoteCmdM = /^\/promote\s+([^\s]+)/i.exec(cmdText);
        if (promoteCmdM?.[1]) {
          void this.notifications.onModeration(
            rt.instanceId,
            'promote',
            promoteCmdM[1],
            actor,
          );
        }
        const demoteCmdM = /^\/demote\s+([^\s]+)/i.exec(cmdText);
        if (demoteCmdM?.[1]) {
          void this.notifications.onModeration(
            rt.instanceId,
            'demote',
            demoteCmdM[1],
            actor,
          );
        }
        const wlAddM = /^\/whitelist\s+add\s+([^\s]+)/i.exec(cmdText);
        if (wlAddM?.[1]) {
          void this.notifications.onModeration(
            rt.instanceId,
            'whitelist_add',
            wlAddM[1],
            actor,
          );
        }
        const wlRemoveM = /^\/whitelist\s+remove\s+([^\s]+)/i.exec(cmdText);
        if (wlRemoveM?.[1]) {
          void this.notifications.onModeration(
            rt.instanceId,
            'whitelist_remove',
            wlRemoveM[1],
            actor,
          );
        }
        const wlClearM = /^\/whitelist\s+clear\b/i.exec(cmdText);
        if (wlClearM) {
          void this.notifications.onModeration(
            rt.instanceId,
            'whitelist_clear',
            '*',
            actor,
          );
        }
      }
    }

    // Moderation log message parsing
    const kickDetail = KICK_DETAIL_RE.exec(line);
    if (kickDetail?.[1] && kickDetail?.[2]) {
      void this.notifications.onModeration(
        rt.instanceId,
        'kick',
        kickDetail[1],
        kickDetail[2],
        kickDetail[3]?.trim(),
      );
    }

    const banDetail = BAN_DETAIL_RE.exec(line);
    if (banDetail?.[1] && banDetail?.[2]) {
      void this.notifications.onModeration(
        rt.instanceId,
        'ban',
        banDetail[1],
        banDetail[2],
        banDetail[3]?.trim(),
      );
    }

    const unbanDetail = UNBAN_DETAIL_RE.exec(line);
    if (unbanDetail) {
      const target = unbanDetail[1] || unbanDetail[3];
      const actor = unbanDetail[2] || unbanDetail[4] || 'System';
      if (target) {
        void this.notifications.onModeration(
          rt.instanceId,
          'unban',
          target,
          actor,
        );
      }
    }

    const muteMsg = MUTE_MSG_RE.exec(line);
    if (muteMsg?.[1] && muteMsg?.[2]) {
      void this.notifications.onModeration(
        rt.instanceId,
        'mute',
        muteMsg[1],
        muteMsg[2],
      );
    }

    const unmuteMsg = UNMUTE_MSG_RE.exec(line);
    if (unmuteMsg?.[1] && unmuteMsg?.[2]) {
      void this.notifications.onModeration(
        rt.instanceId,
        'unmute',
        unmuteMsg[1],
        unmuteMsg[2],
      );
    }

    const promoteMsg = PROMOTE_MSG_RE.exec(line);
    if (promoteMsg?.[1] && promoteMsg?.[2]) {
      this.syncAdminOnDisk(rt, promoteMsg[1], true);
      void this.notifications.onModeration(
        rt.instanceId,
        'promote',
        promoteMsg[1],
        promoteMsg[2],
      );
    }

    const demoteMsg = DEMOTE_MSG_RE.exec(line);
    if (demoteMsg?.[1] && demoteMsg?.[2]) {
      this.syncAdminOnDisk(rt, demoteMsg[1], false);
      void this.notifications.onModeration(
        rt.instanceId,
        'demote',
        demoteMsg[1],
        demoteMsg[2],
      );
    }

    const wlAddMsg = WHITELIST_ADD_MSG_RE.exec(line);
    if (wlAddMsg?.[1] && wlAddMsg?.[2]) {
      void this.notifications.onModeration(
        rt.instanceId,
        'whitelist_add',
        wlAddMsg[1],
        wlAddMsg[2],
      );
    }

    const wlRemoveMsg = WHITELIST_REMOVE_MSG_RE.exec(line);
    if (wlRemoveMsg?.[1] && wlRemoveMsg?.[2]) {
      void this.notifications.onModeration(
        rt.instanceId,
        'whitelist_remove',
        wlRemoveMsg[1],
        wlRemoveMsg[2],
      );
    }

    const wlClearMsg = WHITELIST_CLEAR_MSG_RE.exec(line);
    if (wlClearMsg) {
      void this.notifications.onModeration(
        rt.instanceId,
        'whitelist_clear',
        '*',
        wlClearMsg[1] || 'System',
      );
    }

    const joinMatch = JOIN_RE.exec(line);
    if (joinMatch?.[1]) {
      const pName = joinMatch[1].trim();
      rt.onlinePlayers[pName] = new Date().toISOString();
      rt.playerLastTick = rt.playerLastTick || {};
      rt.playerLastTick[pName] = Date.now();
      recordPlayerJoin(rt.serverPath, pName);
      this.appendPlayerHistory(rt, pName, 'JOIN');
      // Push players update to WebSocket subscribers
      try {
        this.eventsGateway.emitPlayersUpdate(rt.instanceId, rt.onlinePlayers);
      } catch {
        /* ignore WS errors */
      }
      // Notify: player joined
      void this.notifications.onPlayerJoin(rt.instanceId, pName);
      return false;
    }

    const leaveName =
      LEAVE_RE.exec(line)?.[1] ||
      KICK_RE.exec(line)?.[1] ||
      BAN_RE.exec(line)?.[1];
    if (leaveName) {
      const pName = leaveName.trim();
      const now = Date.now();
      rt.playerLastTick = rt.playerLastTick || {};
      const lastTick = rt.playerLastTick[pName] || now;
      const elapsed = Math.max(0, Math.floor((now - lastTick) / 1000));
      recordPlayerLeave(rt.serverPath, pName, elapsed);
      delete rt.playerLastTick[pName];
      delete rt.onlinePlayers[pName];
      this.appendPlayerHistory(rt, pName, 'LEAVE');
      // Push players update to WebSocket subscribers
      try {
        this.eventsGateway.emitPlayersUpdate(rt.instanceId, rt.onlinePlayers);
      } catch {
        /* ignore WS errors */
      }
      // Notify: player left
      void this.notifications.onPlayerLeave(rt.instanceId, pName);
      return false;
    }

    if (
      line.includes('changing state from(CreatingGame) to(InGame)') ||
      line.includes('Hosting game')
    ) {
      const wasInGame = rt.inGame;
      rt.inGame = true;
      rt.wasEverInGame = true;
      rt.sessionRawLines = [];
      rt.lastStartFailed = false;
      rt.missingStartupDependencies = [];
      rt.missingStartupDepsSeen.clear();
      rt.incompatibleStartupMods = [];
      if (!wasInGame) {
        this.scheduleWatchdogStabilityReset(rt.instanceId);
        // Push status change: server is now in-game
        this.emitRuntimeStatus(rt);
        // Notify: server started
        void this.notifications.onServerStarted(rt.instanceId);
        // Handshake with FCC: Metrics mod
        void this.handshakeMetricsMod(rt.instanceId);
        // Handshake with FCC: Global Chat mod
        try {
          this.globalChatHooks?.onInstanceInGame(rt.instanceId);
        } catch {
          /* ignore global chat handshake trigger errors */
        }
      }
    }

    if (!rt.inGame) {
      recordMissingStartupDepLine(
        rt.missingStartupDependencies,
        rt.missingStartupDepsSeen,
        line,
        hasSpaceAge(rt.serverPath),
      );
    }
    const low = line.toLowerCase();
    if (low.includes('remote-quit') && low.includes('quitting')) {
      rt.sawRemoteQuit = true;
    }
    if ((rt.stopping || rt.sawRemoteQuit) && SAVE_PROGRESS_100_RE.test(line)) {
      rt.sawSaveProgress100 = true;
    }
    const isShutdownLine =
      line.includes('Deleting active scenario (global = true)') ||
      ((rt.stopping || rt.sawRemoteQuit) &&
        line.includes('changing state from(Disconnected) to(Closed)'));
    if (isShutdownLine) {
      rt.sawShutdownMarker = true;
      if (!rt.shutdownMarkerAt) rt.shutdownMarkerAt = Date.now();
      this.scheduleShutdownKill(rt);
    }
    return false;
  }

  private syncAdminOnDisk(
    rt: InstanceRuntime,
    player: string,
    isPromote: boolean,
  ): void {
    const clean = String(player || '').trim();
    if (!clean || !rt.serverPath || !existsSync(rt.serverPath)) return;
    try {
      const pm = new PathManager(rt.serverPath);
      const raw = existsSync(pm.adminList)
        ? readJsonFile<string[]>(pm.adminList, [])
        : [];
      const list = Array.isArray(raw)
        ? raw.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const lower = clean.toLowerCase();
      const exists = list.some((x) => x.toLowerCase() === lower);
      let next: string[] | null = null;
      if (isPromote && !exists) {
        next = [...list, clean];
      } else if (!isPromote && exists) {
        next = list.filter((x) => x.toLowerCase() !== lower);
      }
      if (next !== null) {
        writeJsonFile(pm.adminList, next);
        try {
          this.eventsGateway.emitPlayersUpdate(rt.instanceId, rt.onlinePlayers);
        } catch {
          /* ignore WS errors */
        }
      }
    } catch {
      /* ignore disk sync errors */
    }
  }

  private appendPlayerHistory(
    rt: InstanceRuntime,
    player: string,
    action: 'JOIN' | 'LEAVE',
  ): void {
    const path = join(rt.serverPath, 'server-history.json');
    try {
      const doc = existsSync(path)
        ? (JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>)
        : {};
      const history = Array.isArray(doc.history) ? doc.history : [];
      history.push({ player, action, date: panelTimestamp() });
      doc.history = history.slice(-2000);
      writeJsonFile(path, doc);
    } catch {
      /* ignore */
    }
  }

  /** Emit a lightweight status snapshot via WebSocket. */
  private emitRuntimeStatus(rt: InstanceRuntime): void {
    try {
      const running = !!(rt.proc && rt.proc.exitCode === null);
      const wd = !running ? this.getWatchdogStatus(rt.instanceId) : null;
      let statusKind = 'stopped';
      if (running && rt.stopping) statusKind = 'stopping';
      else if (running && rt.inGame) statusKind = 'running';
      else if (running) statusKind = 'starting';
      else if (wd) statusKind = 'auto_restarting';
      else if (rt.lastStartFailed) statusKind = 'error';

      this.eventsGateway.emitStatusUpdate(rt.instanceId, {
        server_running: running && rt.inGame,
        server_starting: running && !rt.inGame && !rt.stopping,
        server_stopping: running && rt.stopping,
        status_kind: statusKind,
        watchdog_active: !!wd,
        watchdog_attempt: wd?.attempt ?? 0,
        watchdog_max_attempts: wd?.maxAttempts ?? WATCHDOG_BACKOFF_SEC.length,
        watchdog_next_at: wd?.nextRestartAt ?? null,
        last_start_failed: rt.lastStartFailed,
        last_exit_code: rt.lastExitCode,
        game_bind: rt.bind,
        uptime_seconds:
          running && rt.inGame
            ? Math.max(0, Math.floor(Date.now() / 1000 - rt.startedAt))
            : null,
        online_players: Object.entries(rt.onlinePlayers).map(
          ([name, since]) => ({ name, since }),
        ),
        game_version: rt.gameVersion,
      });
    } catch {
      /* ignore WS errors */
    }
  }

  private flushOnlinePlayersStats(): void {
    const now = Date.now();
    for (const rt of this.runtimes.values()) {
      if (!rt.proc || rt.proc.exitCode !== null) continue;
      const names = Object.keys(rt.onlinePlayers || {});
      if (!names.length) continue;
      rt.playerLastTick = rt.playerLastTick || {};
      const deltas: Record<string, number> = {};
      for (const name of names) {
        const last = rt.playerLastTick[name] || now;
        const elapsed = Math.max(0, Math.floor((now - last) / 1000));
        if (elapsed > 0) {
          deltas[name] = elapsed;
          rt.playerLastTick[name] = now;
        }
      }
      if (Object.keys(deltas).length > 0) {
        batchAddPlayerOnlineSeconds(rt.serverPath, deltas);
      }
    }
  }

  private async handshakeMetricsMod(instanceId: string): Promise<void> {
    // Wait briefly for RCON listener socket to be ready
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const res = await this.rconExec(instanceId, '/fcc-connected', false);
      if (
        res.ok &&
        res.output &&
        (res.output.includes('fcc-metrics') ||
          res.output.includes('factorio-control-center-metrics'))
      ) {
        this.log.log(
          `[FCC: Metrics] Mod handshake confirmed for instance ${this.instanceLabel(instanceId)}`,
        );
      }
    } catch {
      /* ignore if mod not installed or RCON transient failure */
    }
  }
}
