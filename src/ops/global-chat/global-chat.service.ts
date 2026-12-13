import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomBytes } from 'crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { FccConfigService } from '../../config/fcc-config.service';
import { SystemPreference } from '../../config/system-preference.entity';
import { InstancesService } from '../../instances/instances.service';
import { AuditLogService } from '../../maintenance/audit-log.service';
import { safeTrim } from '../../common/trim.util';
import { installedModVersions, readModList, writeModList } from '../ops-utils';
import { ModPortalService } from '../mod-portal/mod-portal.service';
import { ModPlanService } from '../mods/mod-plan.service';
import { PathManager } from '../path-manager';
import { RuntimeService } from '../runtime.service';
import type {
  GlobalChatBroadcastLevel,
  GlobalChatBroadcastPreset,
  GlobalChatChannel,
  GlobalChatConfig,
  GlobalChatFeedEntry,
  GlobalChatInstallResultItem,
  GlobalChatInstanceStatus,
  GlobalChatServerMeta,
} from './global-chat.types';

const DEFAULT_CHAT_COLOR = '#FF9F43';
export const DEFAULT_BROADCAST_COLOR = '#6EC8C8';
const DEFAULT_TAG_PALETTE = [
  '#38BDF8',
  '#34D399',
  '#F472B6',
  '#FBBF24',
  '#A78BFA',
  '#2DD4BF',
  '#FB7185',
  '#60A5FA',
  '#A3E635',
  '#F59E0B',
  '#22D3EE',
  '#E879F9',
] as const;
const DEFAULT_TAG_COLOR = DEFAULT_TAG_PALETTE[0];
const DEFAULT_RATE_LIMIT_MAX = 4;
const DEFAULT_RATE_LIMIT_WINDOW_SEC = 5;
const DEFAULT_MAX_MSG_LEN = 300;
const DEDUP_WINDOW_MS = 3000;
const RATE_LIMIT_NOTICE_COOLDOWN_MS = 5000;
const HANDSHAKE_DELAY_MS = 1200;
const MAX_TAG_LEN = 8;
const MAX_CHANNELS = 30;
const MAX_BROADCASTS = 50;
const MAX_FEED_ENTRIES = 100;
const BROADCAST_TICK_MS = 30_000;
const WEB_TAG = 'FCC';
const WEB_TAG_COLOR = '#94A3B8';
const GLOBAL_CHAT_MOD_NAME = 'fcc-global-chat';
const GLOBAL_CHAT_PREF_KEY = 'global_chat.config';
const WHO_COOLDOWN_MS = 2000;
const WHO_RATE_MAP_MAX = 500;
const RESTART_STOP_WAIT_MS = 240_000;
const RESTART_KILL_WAIT_MS = 35_000;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const BASE64_RE = /^[A-Za-z0-9+/=]+$/;
const STDOUT_ENVELOPE_RE = /^\[FCC-GC:([A-Za-z0-9_-]{16,128})\]\s*(\{.*\})\s*$/;
const HANDSHAKE_OK_RE = /fcc-global-chat:ok:([0-9]+\.[0-9]+\.[0-9]+[^\s]*)/;

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      out += ' ';
    } else {
      out += input[i];
    }
  }
  return out;
}

interface ModSession {
  token: string;
  modReady: boolean;
  modVersion: string | null;
}

interface PlayerRateState {
  timestamps: number[];
  lastNoticeAt: number;
  lastHash: string;
  lastHashAt: number;
}

interface OutgoingModEvent {
  t?: unknown;
  p?: unknown;
  to?: unknown;
  m?: unknown;
}

export function sanitizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

export function sanitizePlainText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  let text = stripControlChars(raw);
  // Iteratively strip all Factorio rich-text tags [...] including nested attempts
  let prev = '';
  while (prev !== text) {
    prev = text;
    text = text.replace(/\[[^\]]*\]/g, '');
  }
  text = text.replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();
  if (maxLen > 0 && text.length > maxLen) {
    text = text.slice(0, maxLen).trim();
  }
  return text;
}

export function sanitizeMultilineText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let out = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    if (code === 0x0a) {
      out += '\n';
    } else if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      out += ' ';
    } else {
      out += normalized[i];
    }
  }
  let prev = '';
  while (prev !== out) {
    prev = out;
    out = out.replace(/\[[^\]]*\]/g, '');
  }
  out = out
    .replace(/[[\]]/g, '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .trim();
  if (maxLen > 0 && out.length > maxLen) {
    out = out.slice(0, maxLen).trim();
  }
  return out;
}

export function sanitizeServerTag(raw: unknown): string {
  return sanitizePlainText(raw, MAX_TAG_LEN);
}

export function defaultGlobalChatConfig(): GlobalChatConfig {
  return {
    enabled: false,
    allowPm: true,
    rateLimitMax: DEFAULT_RATE_LIMIT_MAX,
    rateLimitWindowSec: DEFAULT_RATE_LIMIT_WINDOW_SEC,
    maxMessageLength: DEFAULT_MAX_MSG_LEN,
    panelTag: WEB_TAG,
    channels: [],
    serverMeta: {},
    broadcasts: [],
  };
}

@Injectable()
export class GlobalChatService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(GlobalChatService.name);
  private readonly sessions = new Map<string, ModSession>();
  private readonly playerRates = new Map<string, PlayerRateState>();
  private readonly whoLastAt = new Map<string, number>();
  private readonly feed: GlobalChatFeedEntry[] = [];
  private configCache: GlobalChatConfig | null = null;
  private broadcastTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly instances: InstancesService,
    private readonly runtime: RuntimeService,
    @Optional()
    @InjectRepository(SystemPreference)
    private readonly sysPrefs?: Repository<SystemPreference>,
    @Optional() private readonly config?: FccConfigService,
    @Optional() private readonly modPortal?: ModPortalService,
    @Optional() private readonly modPlan?: ModPlanService,
    @Optional() private readonly auditLog?: AuditLogService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.loadConfigFromDb();
    this.runtime.setGlobalChatHooks({
      onStdoutLine: (instanceId, line) =>
        this.handleStdoutLine(instanceId, line),
      onInstanceInGame: (instanceId) => {
        void this.handshakeInstance(instanceId, HANDSHAKE_DELAY_MS);
      },
      onInstanceClosed: (instanceId) => {
        this.onInstanceClosed(instanceId);
      },
    });
    this.broadcastTimer = setInterval(() => {
      void this.tickScheduledBroadcasts();
    }, BROADCAST_TICK_MS);
    this.broadcastTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.broadcastTimer) {
      clearInterval(this.broadcastTimer);
      this.broadcastTimer = null;
    }
  }

  getConfig(): GlobalChatConfig {
    if (!this.configCache) {
      this.configCache = defaultGlobalChatConfig();
    }
    return this.cloneConfig(this.configCache);
  }

  async saveConfig(input: unknown): Promise<GlobalChatConfig> {
    const normalized = this.normalizeConfig(input);
    await this.persistConfig(normalized);
    this.configCache = normalized;
    void this.syncModUiState(normalized);
    return this.cloneConfig(normalized);
  }

  private async loadConfigFromDb(): Promise<void> {
    if (!this.sysPrefs) {
      this.configCache = defaultGlobalChatConfig();
      return;
    }
    try {
      const row = await this.sysPrefs.findOneBy({ key: GLOBAL_CHAT_PREF_KEY });
      if (!row?.value) {
        this.configCache = defaultGlobalChatConfig();
        return;
      }
      const parsed: unknown = JSON.parse(row.value);
      this.configCache = this.normalizeConfig(parsed);
    } catch {
      this.configCache = defaultGlobalChatConfig();
    }
  }

  private async persistConfig(cfg: GlobalChatConfig): Promise<void> {
    if (!this.sysPrefs) return;
    await this.sysPrefs.upsert(
      {
        key: GLOBAL_CHAT_PREF_KEY,
        value: JSON.stringify(cfg),
      },
      ['key'],
    );
  }

  getStatuses(): GlobalChatInstanceStatus[] {
    const allInstances = this.instances.list().items;
    return allInstances.map((inst) => {
      const running = this.runtime.isRunning(inst.id);
      const portalAuthorized = this.hasPortalAuth(inst.serverPath);
      if (running) {
        const session = this.sessions.get(inst.id);
        if (session?.modReady) {
          return {
            instanceId: inst.id,
            state: 'installed',
            modVersion: session.modVersion,
            running,
            portalAuthorized,
          };
        }
      }
      const disk = this.detectInstalledMod(inst.serverPath);
      return {
        instanceId: inst.id,
        state: disk.installed ? 'installed' : 'missing',
        modVersion: disk.version,
        running,
        portalAuthorized,
      };
    });
  }

  async installModOnInstances(
    instanceIdsRaw: unknown,
    restartRunning = false,
  ): Promise<{
    ok: boolean;
    error?: string;
    results?: GlobalChatInstallResultItem[];
    statuses?: GlobalChatInstanceStatus[];
  }> {
    const ids = Array.isArray(instanceIdsRaw)
      ? Array.from(
          new Set(
            instanceIdsRaw
              .filter((x): x is string => typeof x === 'string')
              .map((x) => x.trim())
              .filter(Boolean),
          ),
        )
      : [];
    if (ids.length === 0) {
      return { ok: false, error: 'no_instances_selected' };
    }
    if (!this.modPortal || !this.modPlan) {
      return { ok: false, error: 'portal_unavailable' };
    }

    const results: GlobalChatInstallResultItem[] = [];
    const restartTargets: Array<{
      index: number;
      instanceId: string;
    }> = [];

    for (const id of ids) {
      const inst = this.instances.getById(id);
      if (!inst) {
        results.push({
          instanceId: id,
          instanceName: id,
          ok: false,
          version: null,
          restarted: false,
          error: 'instance_not_found',
        });
        continue;
      }

      const itemResult = await this.installModOnSingleInstance(
        inst.id,
        inst.name || inst.id,
        inst.serverPath,
      );
      const idx = results.push(itemResult) - 1;
      if (itemResult.ok && restartRunning && this.runtime.isRunning(inst.id)) {
        restartTargets.push({ index: idx, instanceId: inst.id });
      }
    }

    if (restartTargets.length > 0) {
      await Promise.all(
        restartTargets.map(async ({ index, instanceId }) => {
          const outcome = await this.restartInstanceById(instanceId);
          results[index].restarted = outcome.restarted;
          if (outcome.error) {
            results[index].restartError = outcome.error;
          }
        }),
      );
    }

    return {
      ok: true,
      results,
      statuses: this.getStatuses(),
    };
  }

  private async installModOnSingleInstance(
    instanceId: string,
    instanceName: string,
    serverPath: string,
  ): Promise<GlobalChatInstallResultItem> {
    if (!this.modPortal || !this.modPlan) {
      return {
        instanceId,
        instanceName,
        ok: false,
        version: null,
        restarted: false,
        error: 'portal_unavailable',
      };
    }

    const pm = new PathManager(serverPath);
    const creds = this.modPortal.loadCredentials(
      pm,
      this.config?.webPanel?.global_username,
      this.config?.webPanel?.global_token,
    );
    if (!creds) {
      return {
        instanceId,
        instanceName,
        ok: false,
        version: null,
        restarted: false,
        error: 'mod_portal_no_credentials',
      };
    }

    try {
      mkdirSync(pm.modsDir, { recursive: true });
      const plan = await this.modPlan.planInstall(
        pm.serverPath,
        pm.modsDir,
        GLOBAL_CHAT_MOD_NAME,
      );
      for (const item of plan) {
        await this.modPortal.downloadRelease(
          item.release,
          pm.modsDir,
          creds.user,
          creds.token,
        );
        const ver = safeTrim(item.version);
        if (ver) {
          this.modPortal.pruneOldZips(item.name, ver, pm.modsDir);
        }
      }

      const modsToEnable = Array.from(
        new Set([GLOBAL_CHAT_MOD_NAME, ...plan.map((item) => item.name)]),
      );
      this.enableModEntries(pm, modsToEnable);

      const disk = this.detectInstalledMod(pm.serverPath);
      return {
        instanceId,
        instanceName,
        ok: disk.installed,
        version: disk.version,
        restarted: false,
        ...(disk.installed ? {} : { error: 'mod_install_verify_failed' }),
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        instanceId,
        instanceName,
        ok: false,
        version: null,
        restarted: false,
        error: msg || 'install_failed',
      };
    }
  }

  private enableModEntries(pm: PathManager, names: string[]): void {
    const data = readModList(pm);
    let changed = false;
    for (const rawName of names) {
      const name = safeTrim(rawName);
      if (!name) continue;
      const existing = data.mods.find(
        (m) => safeTrim(m.name).toLowerCase() === name.toLowerCase(),
      );
      if (existing) {
        if (existing.enabled === false) {
          existing.enabled = true;
          changed = true;
        }
      } else {
        data.mods.push({ name, enabled: true });
        changed = true;
      }
    }
    if (changed || !existsSync(pm.modList)) {
      writeModList(pm, data.mods);
    }
  }

  private async restartInstanceById(
    instanceId: string,
  ): Promise<{ restarted: boolean; error?: string }> {
    const inst = this.instances.getById(instanceId);
    if (!inst) return { restarted: false, error: 'instance_not_found' };

    const stopRes = await this.runtime.stop(instanceId);
    if (stopRes.ok === false && stopRes.error !== 'not_running') {
      return { restarted: false, error: stopRes.error || 'stop_failed' };
    }

    if (this.runtime.isRunning(instanceId)) {
      let stopped = await this.runtime.waitUntilStopped(
        instanceId,
        RESTART_STOP_WAIT_MS,
      );
      if (!stopped) {
        const killRes = await this.runtime.kill(instanceId);
        if (killRes.ok) {
          stopped = await this.runtime.waitUntilStopped(
            instanceId,
            RESTART_KILL_WAIT_MS,
          );
        }
      }
      if (!stopped) {
        return { restarted: false, error: 'restart_stop_timeout' };
      }
    }

    if (inst.maintenanceLock) {
      await this.instances.update(inst.id, { maintenanceLock: false });
    }
    const startRes = await this.runtime.start(inst);
    if (startRes.ok === false) {
      return { restarted: false, error: startRes.error || 'start_failed' };
    }
    return { restarted: true };
  }

  private hasPortalAuth(serverPath?: string): boolean {
    const root = safeTrim(serverPath);
    if (!root || !this.modPortal) return false;
    const pm = new PathManager(root);
    const creds = this.modPortal.loadCredentials(
      pm,
      this.config?.webPanel?.global_username,
      this.config?.webPanel?.global_token,
    );
    return Boolean(creds?.user && creds?.token);
  }

  async handshakeInstance(
    instanceId: string,
    delayMs = 0,
  ): Promise<GlobalChatInstanceStatus> {
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    const inst = this.instances.getById(instanceId);
    const running = this.runtime.isRunning(instanceId);
    const portalAuthorized = this.hasPortalAuth(inst?.serverPath);

    if (!running) {
      this.sessions.delete(instanceId);
      const disk = this.detectInstalledMod(inst?.serverPath);
      return {
        instanceId,
        state: disk.installed ? 'installed' : 'missing',
        modVersion: disk.version,
        running: false,
        portalAuthorized,
      };
    }

    const token = randomBytes(16).toString('hex');
    try {
      const res = await this.runtime.rconExec(
        instanceId,
        `/fcc-gc-init ${token}`,
        false,
      );
      const output = res.ok && res.output ? res.output : '';
      const match = HANDSHAKE_OK_RE.exec(output);
      if (match?.[1]) {
        const modVersion = match[1];
        this.sessions.set(instanceId, {
          token,
          modReady: true,
          modVersion,
        });
        this.log.log(
          `[FCC: Global Chat] Handshake confirmed for ${instanceId} (v${modVersion})`,
        );
        const cfg = this.getConfig();
        await this.deliverToInstance(instanceId, {
          k: 'state',
          chat: cfg.enabled || cfg.allowPm,
        });
        return {
          instanceId,
          state: 'installed',
          modVersion,
          running: true,
          portalAuthorized,
        };
      }
    } catch {
      /* mod not installed or RCON transient failure */
    }

    this.sessions.set(instanceId, {
      token: '',
      modReady: false,
      modVersion: null,
    });
    const disk = this.detectInstalledMod(inst?.serverPath);
    return {
      instanceId,
      state: disk.installed ? 'installed' : 'missing',
      modVersion: disk.version,
      running: true,
      portalAuthorized,
    };
  }

  private detectInstalledMod(serverPath?: string): {
    installed: boolean;
    version: string | null;
  } {
    const root = safeTrim(serverPath);
    if (!root) return { installed: false, version: null };
    const pm = new PathManager(root);
    if (!existsSync(pm.modsDir)) return { installed: false, version: null };

    if (existsSync(pm.modList)) {
      const { mods } = readModList(pm);
      const disabled = mods.some(
        (m) => safeTrim(m.name) === GLOBAL_CHAT_MOD_NAME && m.enabled === false,
      );
      if (disabled) {
        return { installed: false, version: null };
      }
    }

    const zipVersions = installedModVersions(pm.modsDir, GLOBAL_CHAT_MOD_NAME);
    if (zipVersions.length > 0) {
      return {
        installed: true,
        version: zipVersions[zipVersions.length - 1] || null,
      };
    }

    try {
      const entries = readdirSync(pm.modsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (
          entry.name !== GLOBAL_CHAT_MOD_NAME &&
          !entry.name.startsWith(`${GLOBAL_CHAT_MOD_NAME}_`)
        ) {
          continue;
        }
        const infoPath = join(pm.modsDir, entry.name, 'info.json');
        if (!existsSync(infoPath)) continue;
        try {
          const parsed: unknown = JSON.parse(readFileSync(infoPath, 'utf-8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            continue;
          }
          const info = parsed as Record<string, unknown>;
          if (safeTrim(info.name) === GLOBAL_CHAT_MOD_NAME) {
            return {
              installed: true,
              version: safeTrim(info.version) || null,
            };
          }
        } catch {
          /* ignore malformed info.json */
        }
      }
    } catch {
      /* ignore directory read errors */
    }

    return { installed: false, version: null };
  }

  async handshakeAllRunning(): Promise<GlobalChatInstanceStatus[]> {
    const all = this.instances.list().items;
    const runningIds = all
      .map((i) => i.id)
      .filter((id) => this.runtime.isRunning(id));
    await Promise.allSettled(
      runningIds.map((id) => this.handshakeInstance(id, 0)),
    );
    return this.getStatuses();
  }

  onInstanceClosed(instanceId: string): void {
    this.sessions.delete(instanceId);
  }

  getFeed(channelId?: string): GlobalChatFeedEntry[] {
    if (channelId) {
      return this.feed.filter((entry) => entry.channelId === channelId);
    }
    return [...this.feed];
  }

  clearFeed(): void {
    this.feed.length = 0;
  }

  async sendFromPanel(
    channelIdRaw: unknown,
    messageRaw: unknown,
    actorUsername: string,
  ): Promise<{ ok: boolean; error?: string; entry?: GlobalChatFeedEntry }> {
    const cfg = this.getConfig();
    if (!cfg.enabled) {
      return { ok: false, error: 'global_chat_disabled' };
    }
    const channelId =
      typeof channelIdRaw === 'string' ? channelIdRaw.trim() : '';
    const channel = cfg.channels.find(
      (ch) => ch.enabled && ch.id === channelId,
    );
    if (!channel) {
      return { ok: false, error: 'channel_not_found' };
    }

    const cleanText = sanitizePlainText(messageRaw, cfg.maxMessageLength);
    if (!cleanText) {
      return { ok: false, error: 'empty_message' };
    }

    const author = sanitizePlainText(actorUsername, 32) || 'Admin';
    const panelTag = sanitizeServerTag(cfg.panelTag) || WEB_TAG;
    const entry: GlobalChatFeedEntry = {
      id: randomBytes(6).toString('hex'),
      ts: new Date().toISOString(),
      channelId: channel.id,
      channelName: channel.name,
      chatColor: channel.chatColor,
      instanceId: '__web__',
      tag: panelTag,
      tagColor: WEB_TAG_COLOR,
      author,
      message: cleanText,
    };
    this.pushFeedEntry(entry);

    const payload = {
      k: 'g',
      tag: panelTag,
      tc: WEB_TAG_COLOR,
      p: author,
      m: cleanText,
      cc: channel.chatColor,
    };

    const targets = channel.instanceIds.filter((id) => this.isModConnected(id));
    await Promise.allSettled(
      targets.map((id) => this.deliverToInstance(id, payload)),
    );
    return { ok: true, entry };
  }

  async sendBroadcast(input: {
    title?: unknown;
    message?: unknown;
    level?: unknown;
    textColor?: unknown;
    ttlSec?: unknown;
    target?: unknown;
    showBanner?: unknown;
    sendChat?: unknown;
    skipEmptyServers?: boolean;
  }): Promise<{ ok: boolean; error?: string; deliveredCount: number }> {
    const cleanMessage = sanitizeMultilineText(input.message, 500);
    if (!cleanMessage) {
      return { ok: false, error: 'empty_message', deliveredCount: 0 };
    }
    const showBanner =
      input.showBanner === undefined ? true : Boolean(input.showBanner);
    const sendChat =
      input.sendChat === undefined ? true : Boolean(input.sendChat);
    if (!showBanner && !sendChat) {
      return { ok: false, error: 'no_delivery_mode', deliveredCount: 0 };
    }
    const cleanTitle = sanitizePlainText(input.title, 80);
    const level: GlobalChatBroadcastLevel =
      input.level === 'info' ||
      input.level === 'warn' ||
      input.level === 'critical'
        ? input.level
        : 'warn';
    const textColor = sanitizeHexColor(
      input.textColor,
      DEFAULT_BROADCAST_COLOR,
    );
    const ttl = this.clampInt(input.ttlSec, 0, 300, 20);
    const target = typeof input.target === 'string' ? input.target.trim() : '';

    const cfg = this.getConfig();
    let targets = this.resolveBroadcastTargets(target, cfg);
    if (input.skipEmptyServers) {
      const snapshot = this.runtime.getOnlinePlayersSnapshot();
      targets = targets.filter((id) => (snapshot[id]?.length ?? 0) > 0);
    }
    if (targets.length === 0) {
      return {
        ok: false,
        error: 'no_connected_targets',
        deliveredCount: 0,
      };
    }

    const payload = {
      k: 'broadcast',
      title: cleanTitle,
      m: cleanMessage,
      level,
      ttl,
      banner: showBanner,
      chat: sendChat,
      cc: textColor,
    };

    await Promise.allSettled(
      targets.map((id) => this.deliverToInstance(id, payload)),
    );
    return { ok: true, deliveredCount: targets.length };
  }

  async tickScheduledBroadcasts(): Promise<void> {
    const cfg = this.getConfig();
    if (!cfg.broadcasts.some((b) => b.autoRepeat)) return;
    const now = Date.now();
    let dirty = false;

    for (const preset of cfg.broadcasts) {
      if (!preset.autoRepeat) continue;
      if (!sanitizeMultilineText(preset.message, 500)) continue;

      if (preset.lastAutoSentAt <= 0) {
        preset.lastAutoSentAt = now;
        dirty = true;
        continue;
      }

      const intervalMs = preset.intervalMinutes * 60_000;
      if (now - preset.lastAutoSentAt < intervalMs) continue;

      const res = await this.sendBroadcast({
        title: preset.title,
        message: preset.message,
        level: preset.level,
        textColor: preset.textColor,
        ttlSec: preset.ttlSec,
        target: preset.target,
        showBanner: preset.showBanner,
        sendChat: preset.sendChat,
        skipEmptyServers: preset.skipWhenNoPlayers,
      });

      if (res.ok || res.error === 'no_connected_targets') {
        preset.lastAutoSentAt = now;
        dirty = true;
      }
      if (res.ok) {
        this.auditLog?.record({
          event_kind: 'global_chat_broadcast',
          trigger: 'scheduled',
          success: true,
          detail: {
            message: `Scheduled announcement "${preset.title || preset.id}" sent to ${res.deliveredCount} server(s)`,
            broadcast_id: preset.id,
            target: preset.target,
          },
        });
      }
    }

    if (dirty) {
      await this.persistConfig(cfg);
      this.configCache = cfg;
    }
  }

  private resolveBroadcastTargets(
    target: string,
    cfg: GlobalChatConfig,
  ): string[] {
    if (target.startsWith('channel:')) {
      const chId = target.slice('channel:'.length).trim();
      const ch = cfg.channels.find((c) => c.id === chId);
      if (!ch) return [];
      return ch.instanceIds.filter((id) => this.isModConnected(id));
    }
    if (target.startsWith('instances:')) {
      const ids = Array.from(
        new Set(
          target
            .slice('instances:'.length)
            .split(',')
            .map((id) => id.trim())
            .filter(Boolean),
        ),
      );
      return ids.filter((id) => this.isModConnected(id));
    }
    if (target.startsWith('instance:')) {
      const iid = target.slice('instance:'.length).trim();
      return iid && this.isModConnected(iid) ? [iid] : [];
    }
    return this.instances
      .list()
      .items.map((i) => i.id)
      .filter((id) => this.isModConnected(id));
  }

  private pushFeedEntry(entry: GlobalChatFeedEntry): void {
    this.feed.push(entry);
    if (this.feed.length > MAX_FEED_ENTRIES) {
      this.feed.splice(0, this.feed.length - MAX_FEED_ENTRIES);
    }
  }

  /**
   * Intercepts authenticated mod envelopes from server stdout.
   * Returns true if the line was handled as a Global Chat protocol envelope
   * so RuntimeService skips chat_log.txt and notifications.
   */
  handleStdoutLine(instanceId: string, line: string): boolean {
    if (!line.startsWith('[FCC-GC:')) return false;
    const match = STDOUT_ENVELOPE_RE.exec(line);
    if (!match?.[1] || !match[2]) return false;

    const session = this.sessions.get(instanceId);
    if (!session || !session.modReady || session.token !== match[1]) {
      return false;
    }

    let parsed: OutgoingModEvent;
    try {
      const raw: unknown = JSON.parse(match[2]);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true;
      parsed = raw;
    } catch {
      return true;
    }

    const kind = typeof parsed.t === 'string' ? parsed.t : '';
    const author = sanitizePlainText(parsed.p, 64);
    if (!author) return true;

    if (kind === 'g') {
      void this.routeGlobalMessage(instanceId, author, parsed.m);
      return true;
    }
    if (kind === 'pm') {
      const target = sanitizePlainText(parsed.to, 64);
      void this.routePrivateMessage(instanceId, author, target, parsed.m);
      return true;
    }
    if (kind === 'who') {
      void this.handleWhoRequest(instanceId, author);
      return true;
    }
    return true;
  }

  private async handleWhoRequest(
    sourceInstanceId: string,
    author: string,
  ): Promise<void> {
    if (!this.isModConnected(sourceInstanceId)) return;
    const cfg = this.getConfig();
    if (!cfg.enabled && !cfg.allowPm) return;
    if (!this.allowWhoRequest(sourceInstanceId, author)) return;

    // With PM enabled every connected server is reachable; otherwise only the requester's channel
    let visible: Set<string> | null = null;
    if (!cfg.allowPm) {
      const channel = cfg.channels.find(
        (ch) => ch.enabled && ch.instanceIds.includes(sourceInstanceId),
      );
      visible = new Set(channel ? channel.instanceIds : []);
    }

    const snapshot = this.runtime.getOnlinePlayersSnapshot();
    const servers: Array<{ tag: string; tc: string; players: string[] }> = [];

    for (const [instanceId, players] of Object.entries(snapshot)) {
      if (!this.isModConnected(instanceId) || players.length === 0) continue;
      if (visible && !visible.has(instanceId)) continue;
      const meta = this.resolveServerMeta(instanceId, cfg);
      servers.push({
        tag: meta.tag,
        tc: meta.color,
        players: players.slice(0, 60),
      });
      if (servers.length >= 20) break;
    }

    await this.deliverToInstance(sourceInstanceId, {
      k: 'who',
      to: author,
      servers,
    });
  }

  private async routeGlobalMessage(
    sourceInstanceId: string,
    author: string,
    rawText: unknown,
  ): Promise<void> {
    const cfg = this.getConfig();
    if (!cfg.enabled) {
      await this.sendSystemNotice(sourceInstanceId, author, 'disabled');
      return;
    }

    const channel = cfg.channels.find(
      (ch) => ch.enabled && ch.instanceIds.includes(sourceInstanceId),
    );
    if (!channel) {
      await this.sendSystemNotice(sourceInstanceId, author, 'not_in_channel');
      return;
    }

    const cleanText = sanitizePlainText(rawText, cfg.maxMessageLength);
    if (!cleanText) {
      await this.sendSystemNotice(sourceInstanceId, author, 'empty');
      return;
    }

    const gate = this.checkRateAndDedup(author, `g:${cleanText}`, cfg);
    if (gate === 'rate_limited') {
      await this.sendSystemNotice(sourceInstanceId, author, 'rate_limited');
      return;
    }
    if (gate === 'duplicate') {
      return;
    }

    const meta = this.resolveServerMeta(sourceInstanceId, cfg);
    const payload = {
      k: 'g',
      tag: meta.tag,
      tc: meta.color,
      p: author,
      m: cleanText,
      cc: channel.chatColor,
    };

    this.pushFeedEntry({
      id: randomBytes(6).toString('hex'),
      ts: new Date().toISOString(),
      channelId: channel.id,
      channelName: channel.name,
      chatColor: channel.chatColor,
      instanceId: sourceInstanceId,
      tag: meta.tag,
      tagColor: meta.color,
      author,
      message: cleanText,
    });

    const targets = channel.instanceIds.filter((id) => this.isModConnected(id));
    await Promise.allSettled(
      targets.map((id) => this.deliverToInstance(id, payload)),
    );
  }

  private async syncModUiState(cfg: GlobalChatConfig): Promise<void> {
    const payload = {
      k: 'state',
      chat: cfg.enabled || cfg.allowPm,
    };
    const targets = this.instances
      .list()
      .items.map((inst) => inst.id)
      .filter((id) => this.isModConnected(id));
    if (targets.length === 0) return;
    await Promise.allSettled(
      targets.map((id) => this.deliverToInstance(id, payload)),
    );
  }

  private async routePrivateMessage(
    sourceInstanceId: string,
    author: string,
    targetName: string,
    rawText: unknown,
  ): Promise<void> {
    const cfg = this.getConfig();
    if (!cfg.allowPm) {
      await this.sendSystemNotice(sourceInstanceId, author, 'pm_disabled');
      return;
    }

    const cleanText = sanitizePlainText(rawText, cfg.maxMessageLength);
    if (!targetName || !cleanText) {
      await this.sendSystemNotice(sourceInstanceId, author, 'empty');
      return;
    }

    const gate = this.checkRateAndDedup(
      author,
      `pm:${targetName.toLowerCase()}:${cleanText}`,
      cfg,
    );
    if (gate === 'rate_limited') {
      await this.sendSystemNotice(sourceInstanceId, author, 'rate_limited');
      return;
    }
    if (gate === 'duplicate') {
      return;
    }

    // Search recipient across all running instances with connected mod
    const match = this.findOnlineRecipient(targetName);
    if (!match) {
      await this.sendSystemNotice(
        sourceInstanceId,
        author,
        'player_not_found',
        targetName,
      );
      return;
    }

    const senderMeta = this.resolveServerMeta(sourceInstanceId, cfg);
    const targetMeta = this.resolveServerMeta(match.instanceId, cfg);

    const incomingPayload = {
      k: 'pm_in',
      tag: senderMeta.tag,
      tc: senderMeta.color,
      p: author,
      to: match.playerName,
      m: cleanText,
    };

    const outgoingPayload = {
      k: 'pm_out',
      tag: targetMeta.tag,
      tc: targetMeta.color,
      p: author,
      to: match.playerName,
      m: cleanText,
    };

    await Promise.allSettled([
      this.deliverToInstance(match.instanceId, incomingPayload),
      this.deliverToInstance(sourceInstanceId, outgoingPayload),
    ]);
  }

  private findOnlineRecipient(
    targetName: string,
  ): { instanceId: string; playerName: string } | null {
    const needle = targetName.toLowerCase();
    const snapshot = this.runtime.getOnlinePlayersSnapshot();
    for (const [instanceId, players] of Object.entries(snapshot)) {
      if (!this.isModConnected(instanceId)) continue;
      for (const name of players) {
        if (name.toLowerCase() === needle) {
          return { instanceId, playerName: name };
        }
      }
    }
    return null;
  }

  private checkRateAndDedup(
    author: string,
    messageKey: string,
    cfg: GlobalChatConfig,
  ): 'ok' | 'rate_limited' | 'duplicate' {
    const now = Date.now();
    const key = author.toLowerCase();
    const windowMs = cfg.rateLimitWindowSec * 1000;
    let state = this.playerRates.get(key);
    if (!state) {
      state = {
        timestamps: [],
        lastNoticeAt: 0,
        lastHash: '',
        lastHashAt: 0,
      };
      this.playerRates.set(key, state);
    }

    if (
      state.lastHash === messageKey &&
      now - state.lastHashAt < DEDUP_WINDOW_MS
    ) {
      return 'duplicate';
    }

    state.timestamps = state.timestamps.filter((ts) => now - ts < windowMs);
    if (state.timestamps.length >= cfg.rateLimitMax) {
      if (now - state.lastNoticeAt >= RATE_LIMIT_NOTICE_COOLDOWN_MS) {
        state.lastNoticeAt = now;
        return 'rate_limited';
      }
      return 'duplicate';
    }

    state.timestamps.push(now);
    state.lastHash = messageKey;
    state.lastHashAt = now;
    return 'ok';
  }

  private allowWhoRequest(instanceId: string, author: string): boolean {
    const now = Date.now();
    const key = `${instanceId}:${author.toLowerCase()}`;
    const last = this.whoLastAt.get(key) ?? 0;
    if (now - last < WHO_COOLDOWN_MS) return false;
    if (this.whoLastAt.size >= WHO_RATE_MAP_MAX) {
      for (const [k, ts] of this.whoLastAt) {
        if (now - ts >= WHO_COOLDOWN_MS) this.whoLastAt.delete(k);
      }
    }
    this.whoLastAt.set(key, now);
    return true;
  }

  private isModConnected(instanceId: string): boolean {
    if (!this.runtime.isRunning(instanceId)) return false;
    return Boolean(this.sessions.get(instanceId)?.modReady);
  }

  private defaultTagColorForInstance(instanceId: string): string {
    const items = this.instances.list().items;
    const idx = items.findIndex((x) => x.id === instanceId);
    if (idx >= 0) {
      return DEFAULT_TAG_PALETTE[idx % DEFAULT_TAG_PALETTE.length];
    }
    let hash = 0;
    for (let i = 0; i < instanceId.length; i += 1) {
      hash = (hash * 31 + instanceId.charCodeAt(i)) >>> 0;
    }
    return DEFAULT_TAG_PALETTE[hash % DEFAULT_TAG_PALETTE.length];
  }

  private resolveServerMeta(
    instanceId: string,
    cfg: GlobalChatConfig,
  ): GlobalChatServerMeta {
    const stored = cfg.serverMeta[instanceId];
    if (stored && stored.tag) {
      return stored;
    }
    const inst = this.instances.getById(instanceId);
    const fallbackName = inst?.name || instanceId;
    const tag = sanitizeServerTag(fallbackName).slice(0, MAX_TAG_LEN) || 'SRV';
    return {
      tag,
      color: stored?.color || this.defaultTagColorForInstance(instanceId),
    };
  }

  private async sendSystemNotice(
    instanceId: string,
    playerName: string,
    code: string,
    arg?: string,
  ): Promise<void> {
    if (!this.isModConnected(instanceId)) return;
    await this.deliverToInstance(instanceId, {
      k: 'sys',
      to: playerName,
      code,
      ...(arg ? { arg } : {}),
    });
  }

  private async deliverToInstance(
    instanceId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const b64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString(
      'base64',
    );
    if (!BASE64_RE.test(b64)) return;
    try {
      await this.runtime.rconExec(instanceId, `/fcc-gc-deliver ${b64}`, false);
    } catch {
      /* ignore transient delivery errors */
    }
  }

  private normalizeConfig(raw: unknown): GlobalChatConfig {
    const defaults = defaultGlobalChatConfig();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return defaults;
    }
    const obj = raw as Record<string, unknown>;

    const enabled = Boolean(obj.enabled);
    const allowPm = obj.allowPm === undefined ? true : Boolean(obj.allowPm);
    const rateLimitMax = this.clampInt(
      obj.rateLimitMax,
      1,
      30,
      DEFAULT_RATE_LIMIT_MAX,
    );
    const rateLimitWindowSec = this.clampInt(
      obj.rateLimitWindowSec,
      1,
      60,
      DEFAULT_RATE_LIMIT_WINDOW_SEC,
    );
    const maxMessageLength = this.clampInt(
      obj.maxMessageLength,
      50,
      350,
      DEFAULT_MAX_MSG_LEN,
    );
    const panelTag = sanitizeServerTag(obj.panelTag) || WEB_TAG;

    // Enforce 1 server <= 1 channel across the entire configuration
    const assignedInstances = new Set<string>();
    const channels: GlobalChatChannel[] = [];
    const seenChannelIds = new Set<string>();
    const rawChannels = Array.isArray(obj.channels) ? obj.channels : [];

    for (const item of rawChannels) {
      if (channels.length >= MAX_CHANNELS) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      let id =
        typeof rec.id === 'string' &&
        /^[A-Za-z0-9_-]{1,64}$/.test(rec.id.trim())
          ? rec.id.trim()
          : `ch_${randomBytes(4).toString('hex')}`;
      while (seenChannelIds.has(id)) {
        id = `ch_${randomBytes(4).toString('hex')}`;
      }
      seenChannelIds.add(id);

      const name = sanitizePlainText(rec.name, 48) || 'Channel';
      const chEnabled = rec.enabled === undefined ? true : Boolean(rec.enabled);
      const chatColor = sanitizeHexColor(rec.chatColor, DEFAULT_CHAT_COLOR);
      const rawIds = Array.isArray(rec.instanceIds) ? rec.instanceIds : [];
      const instanceIds: string[] = [];
      for (const rawId of rawIds) {
        if (typeof rawId !== 'string') continue;
        const iid = rawId.trim();
        if (!iid || assignedInstances.has(iid)) continue;
        assignedInstances.add(iid);
        instanceIds.push(iid);
      }

      channels.push({
        id,
        name,
        enabled: chEnabled,
        chatColor,
        instanceIds,
      });
    }

    const serverMeta: Record<string, GlobalChatServerMeta> = {};
    if (
      obj.serverMeta &&
      typeof obj.serverMeta === 'object' &&
      !Array.isArray(obj.serverMeta)
    ) {
      for (const [iid, val] of Object.entries(
        obj.serverMeta as Record<string, unknown>,
      )) {
        if (!iid || !val || typeof val !== 'object' || Array.isArray(val)) {
          continue;
        }
        const rec = val as Record<string, unknown>;
        serverMeta[iid] = {
          tag: sanitizeServerTag(rec.tag),
          color: sanitizeHexColor(rec.color, DEFAULT_TAG_COLOR),
        };
      }
    }

    const broadcasts: GlobalChatBroadcastPreset[] = [];
    const seenBroadcastIds = new Set<string>();
    const rawBroadcasts = Array.isArray(obj.broadcasts) ? obj.broadcasts : [];
    for (const item of rawBroadcasts) {
      if (broadcasts.length >= MAX_BROADCASTS) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      let id =
        typeof rec.id === 'string' &&
        /^[A-Za-z0-9_-]{1,64}$/.test(rec.id.trim())
          ? rec.id.trim()
          : `bc_${randomBytes(4).toString('hex')}`;
      while (seenBroadcastIds.has(id)) {
        id = `bc_${randomBytes(4).toString('hex')}`;
      }
      seenBroadcastIds.add(id);

      const level: GlobalChatBroadcastLevel =
        rec.level === 'info' || rec.level === 'warn' || rec.level === 'critical'
          ? rec.level
          : 'warn';

      const targetRaw = typeof rec.target === 'string' ? rec.target.trim() : '';
      let target = 'all';
      if (
        targetRaw.startsWith('channel:') ||
        targetRaw.startsWith('instance:')
      ) {
        target = targetRaw;
      } else if (targetRaw.startsWith('instances:')) {
        const ids = Array.from(
          new Set(
            targetRaw
              .slice('instances:'.length)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        );
        target =
          ids.length === 1
            ? `instance:${ids[0]}`
            : ids.length > 1
              ? `instances:${ids.join(',')}`
              : 'all';
      }

      let showBanner =
        rec.showBanner === undefined ? true : Boolean(rec.showBanner);
      const sendChat =
        rec.sendChat === undefined ? true : Boolean(rec.sendChat);
      if (!showBanner && !sendChat) {
        showBanner = true;
      }

      broadcasts.push({
        id,
        title: sanitizePlainText(rec.title, 80),
        message: sanitizeMultilineText(rec.message, 500),
        level,
        textColor: sanitizeHexColor(rec.textColor, DEFAULT_BROADCAST_COLOR),
        ttlSec: this.clampInt(rec.ttlSec, 0, 300, 20),
        target,
        showBanner,
        sendChat,
        autoRepeat: Boolean(rec.autoRepeat),
        intervalMinutes: this.clampInt(rec.intervalMinutes, 1, 1440, 60),
        skipWhenNoPlayers:
          rec.skipWhenNoPlayers === undefined
            ? true
            : Boolean(rec.skipWhenNoPlayers),
        lastAutoSentAt:
          typeof rec.lastAutoSentAt === 'number' &&
          Number.isFinite(rec.lastAutoSentAt) &&
          rec.lastAutoSentAt >= 0
            ? rec.lastAutoSentAt
            : 0,
      });
    }

    return {
      enabled,
      allowPm,
      rateLimitMax,
      rateLimitWindowSec,
      maxMessageLength,
      panelTag,
      channels,
      serverMeta,
      broadcasts,
    };
  }

  private clampInt(
    raw: unknown,
    min: number,
    max: number,
    fallback: number,
  ): number {
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  private cloneConfig(cfg: GlobalChatConfig): GlobalChatConfig {
    return {
      ...cfg,
      channels: cfg.channels.map((c) => ({
        ...c,
        instanceIds: [...c.instanceIds],
      })),
      serverMeta: Object.fromEntries(
        Object.entries(cfg.serverMeta).map(([k, v]) => [k, { ...v }]),
      ),
      broadcasts: cfg.broadcasts.map((b) => ({ ...b })),
    };
  }
}
