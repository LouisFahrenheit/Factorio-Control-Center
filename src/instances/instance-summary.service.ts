import { Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { existsSync, readFileSync, statSync, statfsSync } from 'fs';
import { basename, join } from 'path';
import * as os from 'os';
import {
  getModDetailsCached,
  modPackagePathsForInternalName,
} from '../ops/mod-display-titles.util';
import { readJsonFile } from '../common/json-store';
import { InstanceItem } from '../common/types';
import { PathsService } from '../config/paths.service';
import { RuntimeService } from '../ops/runtime.service';
import { ModsJobService } from '../ops/mods/mods-job.service';
import { ModsRollbackService } from '../ops/mods/mods-rollback.service';
import {
  detectServerListModBadges,
  type ServerListModBadgeId,
} from '../shared/server-list-mod-badges';
import {
  gameVersion,
  hasSpaceAge,
  readModList,
  readServerSettingsNetworkFlags,
} from '../ops/ops-utils';
import { isBuiltinModName } from '../ops/mod-deps';
import { safeTrim } from '../common/trim.util';
import { PathManager } from '../ops/path-manager';
import { ServerBackupService } from '../server-backup/server-backup.service';
import { InstancesService } from './instances.service';
import { isWindowsHybridHeadlessInstall } from './windows-hybrid-headless.util';

export interface HostMemoryInfo {
  total: number;
  free: number;
  used: number;
}

export interface HostCpuInfo {
  percent: number;
  cores: number;
}

export interface HostDiskInfo {
  total: number;
  free: number;
  used: number;
}

export interface InstanceSummaryRow {
  id: string;
  name: string;
  serverPath: string;
  ip: string;
  port: string;
  rconPort: number;
  rconPassword: string;
  gameVersion: string;
  hasSpaceAge: boolean;
  modBadges: ServerListModBadgeId[];
  onlineCount: number;
  modsCount: number;
  uptimeSeconds: number | null;
  autostartServer: boolean;
  autoEnterPanel: boolean;
  status: string;
  visibilityLan: boolean;
  visibilityPublic: boolean;
  requireUserVerification: boolean;
  maintenanceLock: boolean;
  maintenanceManualPending: boolean;
  blockUpdates: boolean;
  isHybridHeadless: boolean;
  experimentalUpdates: boolean;
  collectGameMetrics: boolean;
  crashWatchdogEnabled: boolean;
  crashWatchdogLatestSave: boolean;
  modRollbacksEnabled: boolean;
  modRollbackCount: number;
  watchdogAttempt?: number;
  watchdogMaxAttempts?: number;
  watchdogNextAt?: number | null;
  launchSave: string;
  activeSave: string;
  modJobRunning: boolean;
  isPublic: boolean;
  publicDescription: string;
  publicConnectionAddress: string;
  publicMods: { name: string; title: string; version?: string }[];
  publicPlayers: string[];
  serverSettingsName?: string;
  serverSettingsDesc?: string;
  serverSettingsAutoPause?: boolean;
  serverSettingsMaxPlayers?: number;
  serverSettingsAfkAutokick?: number;
  hasPassword?: boolean;
}

@Injectable()
export class InstanceSummaryService implements OnModuleDestroy {
  private cpuTicker: NodeJS.Timeout | null = null;
  private lastCpuTimes = this.getCpuTimes();
  private lastCpuPercent = 0;
  private lastCpuTimestamp = Date.now();

  private readonly settingsCache = new Map<
    string,
    {
      mtime: number;
      details: {
        name: string;
        description: string;
        auto_pause: boolean;
        max_players: number;
        afk_autokick_interval: number;
        visibility_lan: boolean;
        visibility_public: boolean;
        require_user_verification: boolean;
        has_password: boolean;
      };
    }
  >();

  constructor(
    private readonly instances: InstancesService,
    private readonly runtime: RuntimeService,
    private readonly modJobs: ModsJobService,
    private readonly paths: PathsService,
    @Optional()
    private readonly serverBackups?: ServerBackupService,
    @Optional()
    private readonly modRollbacks?: ModsRollbackService,
  ) {
    this.cpuTicker = setInterval(() => {
      this.getRecentCpuPercent();
    }, 2000);
    if (typeof this.cpuTicker.unref === 'function') {
      this.cpuTicker.unref();
    }
  }

  onModuleDestroy() {
    if (this.cpuTicker) {
      clearInterval(this.cpuTicker);
      this.cpuTicker = null;
    }
  }

  private getCpuTimes(): { idle: number; total: number } {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
      for (const type of ['user', 'nice', 'sys', 'idle', 'irq'] as const) {
        total += cpu.times[type] ?? 0;
      }
      idle += cpu.times.idle;
    }
    return { idle, total };
  }

  private getRecentCpuPercent(): number {
    const now = Date.now();
    const elapsed = now - this.lastCpuTimestamp;
    if (elapsed >= 500) {
      const current = this.getCpuTimes();
      const idleDiff = current.idle - this.lastCpuTimes.idle;
      const totalDiff = current.total - this.lastCpuTimes.total;
      if (totalDiff > 0) {
        const usage = 1 - idleDiff / totalDiff;
        this.lastCpuPercent = Math.max(
          0,
          Math.min(100, Math.round(usage * 100)),
        );
      }
      this.lastCpuTimes = current;
      this.lastCpuTimestamp = now;
    }
    return this.lastCpuPercent;
  }

  private getDiskInfo(): HostDiskInfo {
    try {
      const checkPath =
        this.paths.dataDir || this.paths.rootDir || process.cwd();
      const stats = statfsSync(checkPath);
      const total = Number(stats.blocks) * Number(stats.bsize);
      const free = Number(stats.bavail) * Number(stats.bsize);
      const used = Math.max(0, total - free);
      return { total, free, used };
    } catch {
      return { total: 0, free: 0, used: 0 };
    }
  }

  list(): {
    ok: true;
    items: InstanceSummaryRow[];
    selectedId: string | null;
    hostMemory: HostMemoryInfo;
    hostCpu: HostCpuInfo;
    hostDisk: HostDiskInfo;
    hostUptime: number;
  } {
    const st = this.instances.load();
    const pending = this.pendingManualResumeIds();
    const total = os.totalmem();
    const free = os.freemem();
    let hostUptime = 0;
    try {
      hostUptime = Math.max(0, Math.floor(os.uptime()));
    } catch {
      hostUptime = 0;
    }
    return {
      ok: true,
      items: st.items.map((it) => this.summarize(it, pending)),
      selectedId: st.selectedId || null,
      hostMemory: {
        total,
        free,
        used: Math.max(0, total - free),
      },
      hostCpu: {
        percent: this.getRecentCpuPercent(),
        cores: os.cpus().length,
      },
      hostDisk: this.getDiskInfo(),
      hostUptime,
    };
  }

  private pendingManualResumeIds(): Set<string> {
    const data = readJsonFile<Record<string, unknown>>(
      this.paths.maintenancePendingPath,
      {},
    );
    const out = new Set<string>();
    for (const [id, ent] of Object.entries(data)) {
      if (typeof ent === 'string' && ent.trim()) out.add(id);
      else if (ent && typeof ent === 'object' && !Array.isArray(ent)) {
        const runId = String((ent as { run_id?: string }).run_id || '').trim();
        if (runId) out.add(id);
      }
    }
    return out;
  }

  private isValidServerPath(serverPath: string): boolean {
    return existsSync(join(serverPath, 'data', 'base', 'info.json'));
  }

  private networkFlags(serverPath: string): {
    lan: boolean;
    pub: boolean;
    ruv: boolean;
  } {
    const f = readServerSettingsNetworkFlags(serverPath);
    return {
      lan: f.visibility_lan,
      pub: f.visibility_public,
      ruv: f.require_user_verification,
    };
  }

  private enabledModNames(serverPath: string): string[] {
    const pm = new PathManager(serverPath);
    if (!existsSync(pm.modList)) return [];
    const { mods } = readModList(pm);
    const out: string[] = [];
    for (const row of mods) {
      if (row.enabled === false) continue;
      const name = safeTrim(row.name);
      if (name) out.push(name);
    }
    return out;
  }

  private countEnabledMods(enabledMods: string[]): number {
    let n = 0;
    for (const name of enabledMods) {
      if (!isBuiltinModName(name)) n++;
    }
    return n;
  }

  private publicModNames(enabledMods: string[]): string[] {
    return enabledMods.filter((name) => !isBuiltinModName(name));
  }

  private readServerSettingsCached(serverPath: string) {
    const settingsPath = join(serverPath, 'server-settings.json');
    const defaults = {
      name: '',
      description: '',
      auto_pause: true,
      max_players: 0,
      afk_autokick_interval: 0,
      visibility_lan: false,
      visibility_public: false,
      require_user_verification: false,
      has_password: false,
    };
    if (!existsSync(settingsPath)) {
      return defaults;
    }
    try {
      const stat = statSync(settingsPath);
      const mtime = stat.mtimeMs;
      const cached = this.settingsCache.get(settingsPath);
      if (cached && cached.mtime === mtime) {
        return cached.details;
      }
      const data = JSON.parse(readFileSync(settingsPath, 'utf-8')) as Record<
        string,
        unknown
      >;
      const vis = (data.visibility as Record<string, unknown>) || {};
      const details = {
        name: typeof data.name === 'string' ? data.name : '',
        description:
          typeof data.description === 'string' ? data.description : '',
        auto_pause: data.auto_pause !== false,
        max_players:
          typeof data.max_players === 'number' ? data.max_players : 0,
        afk_autokick_interval:
          typeof data.afk_autokick_interval === 'number'
            ? data.afk_autokick_interval
            : 0,
        visibility_lan: !!vis.lan,
        visibility_public: !!vis.public,
        require_user_verification: !!data.require_user_verification,
        has_password:
          typeof data.game_password === 'string' &&
          data.game_password.trim().length > 0,
      };
      this.settingsCache.set(settingsPath, { mtime, details });
      return details;
    } catch {
      return defaults;
    }
  }

  private publicModsList(
    serverPath: string,
    enabledMods: string[],
  ): { name: string; title: string; version?: string }[] {
    const names = this.publicModNames(enabledMods);
    if (!names.length) return [];
    const modsDir = join(serverPath, 'mods');
    return names.map((name) => {
      const packages = modPackagePathsForInternalName(modsDir, name);
      if (packages.length > 0) {
        const details = getModDetailsCached(packages[0], 'en');
        return {
          name,
          title: details.title,
          version: details.version,
        };
      }
      return { name, title: name };
    });
  }

  private summarize(
    item: InstanceItem,
    pending: Set<string>,
  ): InstanceSummaryRow {
    const sp = item.serverPath;
    let status = this.isValidServerPath(sp) ? 'ready' : 'missing';
    const gv = gameVersion(sp);
    const rt = this.runtime.get(item.id);
    let onlineCount = 0;
    let uptimeSeconds: number | null = null;
    let publicPlayers: string[] = [];

    if (rt?.proc && rt.proc.exitCode === null) {
      const running = true;
      const stopping = !!rt.stopping;
      const inGame = !!rt.inGame;
      if (running && stopping) status = 'stopping';
      else if (running && inGame) status = 'running';
      else status = 'starting';
      if (inGame && rt.startedAt) {
        uptimeSeconds = Math.max(
          0,
          Math.floor(Date.now() / 1000 - rt.startedAt),
        );
      }
      onlineCount = Object.keys(rt.onlinePlayers || {}).length;
      publicPlayers = Object.keys(rt.onlinePlayers || {});
    }

    const iid = item.id;
    const wd = this.runtime.getWatchdogStatus?.(iid) ?? null;
    if (this.serverBackups?.isRestoringInstance(iid)) {
      status = 'restoring';
    } else if (wd && !['running', 'starting', 'stopping'].includes(status)) {
      status = 'auto_restarting';
    } else if (
      item.maintenanceLock &&
      !['running', 'starting', 'stopping'].includes(status)
    ) {
      status = 'maintenance';
    } else if (
      pending.has(iid) &&
      !['running', 'starting', 'stopping'].includes(status)
    ) {
      status = 'maintenance_manual';
    }

    const settings = this.readServerSettingsCached(sp);
    const enabledMods = this.enabledModNames(sp);

    const isRunning = !!(rt?.proc && rt.proc.exitCode === null);
    let activeSave = '';
    if (isRunning && rt?.saveName) {
      activeSave = rt.saveName;
    } else {
      const pm = new PathManager(sp);
      const configuredSave =
        String(item.launchSave || 'latest').trim() || 'latest';
      if (configuredSave !== 'latest') {
        activeSave =
          basename(configuredSave) === configuredSave &&
          existsSync(join(pm.savesDir, configuredSave))
            ? configuredSave
            : '';
      } else {
        activeSave = pm.latestSave() || '';
      }
    }

    return {
      id: item.id,
      name: item.name,
      serverPath: sp,
      ip: String(item.ip || '0.0.0.0'),
      port: String(item.port || '34197'),
      rconPort: Number(item.rconPort) || 0,
      rconPassword: String(item.rconPassword || ''),
      gameVersion: gv,
      hasSpaceAge: hasSpaceAge(sp),
      modBadges: detectServerListModBadges(enabledMods),
      onlineCount,
      modsCount: this.countEnabledMods(enabledMods),
      uptimeSeconds,
      autostartServer: !!item.autostartServer,
      autoEnterPanel: !!item.autoEnterPanel,
      status,
      visibilityLan: settings.visibility_lan,
      visibilityPublic: settings.visibility_public,
      requireUserVerification: settings.require_user_verification,
      maintenanceLock: !!item.maintenanceLock,
      maintenanceManualPending: pending.has(iid),
      blockUpdates: !!item.blockUpdates,
      isHybridHeadless: isWindowsHybridHeadlessInstall(sp),
      experimentalUpdates: !!item.experimentalUpdates,
      collectGameMetrics: !!item.collectGameMetrics,
      crashWatchdogEnabled: item.crashWatchdogEnabled !== false,
      crashWatchdogLatestSave: item.crashWatchdogLatestSave !== false,
      modRollbacksEnabled: item.modRollbacksEnabled !== false,
      modRollbackCount: this.modRollbacks
        ? this.modRollbacks.countForInstance(iid)
        : 0,
      ...(wd
        ? {
            watchdogAttempt: wd.attempt,
            watchdogMaxAttempts: wd.maxAttempts,
            watchdogNextAt: wd.nextRestartAt,
          }
        : {}),
      launchSave: String(item.launchSave || 'latest').trim() || 'latest',
      activeSave,
      modJobRunning: this.modJobs.isRunningForInstance(iid),
      isPublic: !!item.isPublic,
      publicDescription: String(item.publicDescription || ''),
      publicConnectionAddress: String(item.publicConnectionAddress || ''),
      publicMods: this.publicModsList(sp, enabledMods),
      publicPlayers,
      serverSettingsName: settings.name,
      serverSettingsDesc: settings.description,
      serverSettingsAutoPause: settings.auto_pause,
      serverSettingsMaxPlayers: settings.max_players,
      serverSettingsAfkAutokick: settings.afk_autokick_interval,
      hasPassword: settings.has_password,
    };
  }
}
