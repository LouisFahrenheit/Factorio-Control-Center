import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { cpSync, existsSync, rmSync } from 'fs';
import { join, dirname, basename, resolve } from 'path';
import { randomBytes } from 'crypto';
import { readJsonFile, writeJsonFile } from '../common/json-store';
import { InstanceItem, InstancesState } from '../common/types';
import { PathsService } from '../config/paths.service';
import { FccConfigService } from '../config/fcc-config.service';
import {
  decryptInstanceNotifOverrideJson,
  encryptInstanceNotifOverrideJson,
} from '../notifications/notifications-config';
import { AuditLogService } from '../maintenance/audit-log.service';
import { INSTANCE_ALL } from '../maintenance/maintenance-time.util';
import {
  ensureServerSettingsOptionsFromWebPanel,
  nowStamp,
} from '../ops/ops-utils';
import { hasFactorioExecutable } from '../ops/path-manager';
import { FirewallService } from '../ops/firewall/firewall.service';
import { initializeInstanceServerFiles } from './instance-server-init';
import type { OpResult } from '../ops/ops-utils';
import { GameInstance } from './game-instance.entity';
import { MaintenanceSchedule } from '../maintenance/maintenance-schedule.entity';
import { SystemPreference } from '../config/system-preference.entity';

export interface InstanceRemoveOptions {
  deleteFromDisk?: boolean;
  deleteData?: boolean;
  deleteBackups?: boolean;
}

export type InstanceOpResult = OpResult & {
  ok: boolean;
  item?: InstanceItem;
  error?: string;
  errorArgs?: (string | number)[];
  changes?: string[];
};

@Injectable()
export class InstancesService implements OnModuleInit {
  private readonly log = new Logger(InstancesService.name);
  private readonly instanceContext = new AsyncLocalStorage<string>();

  // In-memory cache for synchronous reads (getById, getSelectedId)
  // to avoid refactoring 30+ files to async. Writes will be async.
  private cache: GameInstance[] = [];
  private selectedId = '';
  private readonly removeHooks: ((
    instanceId: string,
    deleteBackups: boolean,
  ) => Promise<void>)[] = [];

  registerRemoveHook(
    fn: (instanceId: string, deleteBackups: boolean) => Promise<void>,
  ): void {
    this.removeHooks.push(fn);
  }

  constructor(
    @InjectRepository(GameInstance)
    private readonly repo: Repository<GameInstance>,
    @InjectRepository(SystemPreference)
    private readonly prefs: Repository<SystemPreference>,
    @InjectRepository(MaintenanceSchedule)
    private readonly maintenanceRepo: Repository<MaintenanceSchedule>,
    private readonly paths: PathsService,
    private readonly config: FccConfigService,
    private readonly auditLog: AuditLogService,
    @Optional() private readonly firewall?: FirewallService,
  ) {}

  private parseValidGamePort(raw: unknown): number | null {
    const str =
      typeof raw === 'number'
        ? String(raw)
        : typeof raw === 'string'
          ? raw.trim()
          : '';
    const n = parseInt(str, 10);
    return Number.isFinite(n) && n >= 1 && n <= 65535 ? n : null;
  }

  private isGamePortInUse(items: InstanceItem[], port: number): boolean {
    return items.some((it) => this.parseValidGamePort(it.port) === port);
  }

  private resolveAppSecret(): string {
    return (this.config.appSecret || process.env.APP_SECRET || '').trim();
  }

  private decryptCachedInstances(rows: GameInstance[]): GameInstance[] {
    const appSecret = this.resolveAppSecret();
    return rows.map((row) => ({
      ...row,
      notifOverride: decryptInstanceNotifOverrideJson(
        row.notifOverride,
        appSecret,
      ),
    }));
  }

  async onModuleInit() {
    this.cache = this.decryptCachedInstances(await this.repo.find());
    const pref = await this.prefs.findOneBy({ key: 'instances.selected_id' });
    if (pref) {
      this.selectedId = pref.value || '';
    }
  }

  async reloadCache(): Promise<void> {
    this.cache = this.decryptCachedInstances(await this.repo.find());
    const pref = await this.prefs.findOneBy({ key: 'instances.selected_id' });
    if (pref) {
      this.selectedId = pref.value || '';
    }
  }

  load(): InstancesState {
    return { version: 2, items: this.cache, selectedId: this.selectedId };
  }

  async save(state: InstancesState): Promise<void> {
    // Used mainly internally, now persists to DB.
    const appSecret = this.resolveAppSecret();
    this.cache = (state.items as GameInstance[]).map((row) => ({
      ...row,
      notifOverride: decryptInstanceNotifOverrideJson(
        row.notifOverride,
        appSecret,
      ),
    }));
    this.selectedId = state.selectedId;

    const toPersist = this.cache.map((row) => ({
      ...row,
      notifOverride: encryptInstanceNotifOverrideJson(
        row.notifOverride,
        appSecret,
      ),
    }));
    await this.repo.save(toPersist);
    let pref = await this.prefs.findOneBy({ key: 'instances.selected_id' });
    if (!pref) {
      pref = this.prefs.create({
        key: 'instances.selected_id',
        value: this.selectedId,
      });
    } else {
      pref.value = this.selectedId;
    }
    await this.prefs.save(pref);
  }

  getSelectedId(): string {
    const ctx = this.instanceContext.getStore();
    if (ctx) return ctx;
    return this.selectedId;
  }

  getSelected(): InstanceItem | undefined {
    const id = this.getSelectedId();
    if (!id) return undefined;
    return this.getById(id);
  }

  getById(id: string): InstanceItem | undefined {
    return this.cache.find((i) => i.id === id);
  }

  list(): InstancesState & { ok: true } {
    const st = this.load();
    return { ok: true, ...st };
  }

  async select(id: string): Promise<{ ok: boolean; error?: string }> {
    const st = this.load();
    if (!st.items.some((i) => i.id === id))
      return { ok: false, error: 'not_found' };
    st.selectedId = id;
    await this.save(st);
    return { ok: true };
  }

  findExistingByServerPath(
    serverPath: string,
    excludeId?: string,
  ): InstanceItem | undefined {
    const key = this.serverPathKey(serverPath);
    if (!key) return undefined;
    const skipId = String(excludeId || '').trim();
    return this.cache.find((it) => {
      if (skipId && it.id === skipId) return false;
      return this.serverPathKey(it.serverPath) === key;
    });
  }

  private serverPathKey(serverPath: string): string {
    const raw = String(serverPath || '').trim();
    if (!raw) return '';
    const resolved = resolve(raw);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  async add(
    body: Partial<InstanceItem> & { autoFixPortsOnConflict?: boolean },
  ): Promise<InstanceOpResult> {
    const st = this.load();
    const serverPathRaw = String(body.serverPath || '').trim();
    const serverPath = serverPathRaw ? resolve(serverPathRaw) : '';
    const autoFixPortsOnConflict = body.autoFixPortsOnConflict === true;
    if (!serverPath || !existsSync(serverPath))
      return { ok: false, error: 'invalid_server_path' };
    if (!hasFactorioExecutable(serverPath))
      return { ok: false, error: 'instance_executable_missing' };
    const existing = this.findExistingByServerPath(serverPath);
    if (existing) {
      return {
        ok: false,
        error: 'instance_path_exists',
        errorArgs: [existing.name],
      };
    }
    const id = randomBytes(8).toString('hex');
    const item = this.repo.create({
      id,
      name: String(body.name || `Server ${st.items.length + 1}`).trim(),
      serverPath,
      ip: String(body.ip || '0.0.0.0'),
      port: String(body.port || '34197'),
      rconPort: Number(body.rconPort) || 27015,
      rconPassword: String(
        body.rconPassword || randomBytes(12).toString('base64url'),
      ),
      autostartServer: !!body.autostartServer,
      autoEnterPanel: !!body.autoEnterPanel,
      launchSave: String(body.launchSave || 'latest'),
      maintenanceLock: false,
      blockUpdates: !!body.blockUpdates,
      experimentalUpdates: !!body.experimentalUpdates,
      collectGameMetrics: !!body.collectGameMetrics,
      crashWatchdogEnabled:
        body.crashWatchdogEnabled === undefined
          ? true
          : !!body.crashWatchdogEnabled,
      crashWatchdogLatestSave:
        body.crashWatchdogLatestSave === undefined
          ? true
          : !!body.crashWatchdogLatestSave,
      modRollbacksEnabled:
        body.modRollbacksEnabled === undefined
          ? true
          : !!body.modRollbacksEnabled,
    });

    if (this.config.webPanel.require_unique_instance_game_ports) {
      const port = item.port;
      if (st.items.some((x) => x.port === port)) {
        if (!autoFixPortsOnConflict) return { ok: false, error: 'port_in_use' };
        const used = this.collectUsedInstancePorts(st.items);
        const requestedGame =
          parseInt(String(item.port || '34197').trim(), 10) || 34197;
        const requestedRcon = Number(item.rconPort) || 27015;
        item.port = String(this.pickFreePort(requestedGame + 1, used.game));
        item.rconPort = this.pickFreePort(requestedRcon + 1, used.rcon);
      }
    }
    this.initializeServerFilesIfNeeded(serverPath, item.name);
    st.items.push(item);
    if (!st.selectedId) st.selectedId = id;
    await this.save(st);
    return { ok: true, item };
  }

  private initializeServerFilesIfNeeded(
    serverPath: string,
    name?: string,
  ): void {
    const init = initializeInstanceServerFiles(
      serverPath,
      ensureServerSettingsOptionsFromWebPanel(this.config.webPanel),
      'if_needed',
    );
    const label = name ? `"${name}" (${serverPath})` : `(${serverPath})`;
    if (init.serverSettings.attempted && !init.serverSettings.ok) {
      this.log.warn(
        `Instance server settings init failed ${label}: ${init.serverSettings.error || 'unknown'}`,
      );
    }
    if (init.mods.attempted && !init.mods.ok) {
      this.log.warn(
        `Instance mods init failed ${label}: ${init.mods.error || 'unknown'}`,
      );
    }
  }

  async update(
    id: string,
    patch: Partial<InstanceItem>,
  ): Promise<InstanceOpResult> {
    const st = this.load();
    const item = st.items.find((i) => i.id === id);
    if (!item) return { ok: false, error: 'not_found' };
    if (patch.serverPath !== undefined) {
      const serverPathRaw = String(patch.serverPath || '').trim();
      const serverPath = serverPathRaw ? resolve(serverPathRaw) : '';
      if (!serverPath || !existsSync(serverPath))
        return { ok: false, error: 'invalid_server_path' };
      const existing = this.findExistingByServerPath(serverPath, id);
      if (existing) {
        return {
          ok: false,
          error: 'instance_path_exists',
          errorArgs: [existing.name],
        };
      }
      patch = { ...patch, serverPath };
    }
    const changes: string[] = [];
    for (const key of Object.keys(patch)) {
      if (
        key === 'id' ||
        key === 'web_actor' ||
        key === 'actor' ||
        key.startsWith('_')
      )
        continue;
      const oldVal = (item as unknown as Record<string, unknown>)[key];
      const newVal = (patch as Record<string, unknown>)[key];
      if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
        if (key.toLowerCase().includes('password')) {
          changes.push(`${key}=(changed)`);
        } else {
          changes.push(`${key}=${String(newVal)}`);
        }
      }
    }

    const previousPort = this.parseValidGamePort(item.port);

    Object.assign(item, patch, { id });
    await this.save(st);

    const nextPort = this.parseValidGamePort(item.port);
    if (
      previousPort !== null &&
      nextPort !== previousPort &&
      !this.isGamePortInUse(st.items, previousPort)
    ) {
      await this.firewall?.tryRemoveUnusedGamePort(previousPort);
    }

    return { ok: true, changes };
  }

  async remove(
    id: string,
    opts: boolean | InstanceRemoveOptions = false,
  ): Promise<{ ok: boolean; error?: string; name?: string }> {
    const options: InstanceRemoveOptions =
      typeof opts === 'boolean' ? { deleteFromDisk: opts } : opts || {};
    const deleteFromDisk = !!options.deleteFromDisk;
    const deleteData = !!options.deleteData;
    const deleteBackups = !!options.deleteBackups;

    const st = this.load();
    const item = st.items.find((i) => i.id === id);
    if (!item) return { ok: false, error: 'not_found' };

    const removedPort = this.parseValidGamePort(item.port);

    st.items = st.items.filter((i) => i.id !== id);
    if (st.selectedId === id) st.selectedId = st.items[0]?.id || '';

    // Remove from DB and update cache
    await this.repo.delete(id);
    this.cache = st.items as GameInstance[];
    this.selectedId = st.selectedId;

    // Update only the selected_id preference (no need to re-save all items)
    let pref = await this.prefs.findOneBy({ key: 'instances.selected_id' });
    if (!pref) {
      pref = this.prefs.create({
        key: 'instances.selected_id',
        value: this.selectedId,
      });
    } else {
      pref.value = this.selectedId;
    }
    await this.prefs.save(pref);

    if (deleteData) {
      try {
        await this.purgeInstanceData(id);
      } catch {
        return { ok: false, error: 'delete_failed', name: item.name };
      }
    }
    if (deleteFromDisk && existsSync(item.serverPath)) {
      try {
        rmSync(item.serverPath, { recursive: true, force: true });
      } catch {
        return { ok: false, error: 'delete_failed', name: item.name };
      }
    }
    for (const hook of this.removeHooks) {
      try {
        await hook(id, deleteBackups);
      } catch {
        /* ignore backup cleanup hook failure */
      }
    }
    if (removedPort !== null && !this.isGamePortInUse(st.items, removedPort)) {
      await this.firewall?.tryRemoveUnusedGamePort(removedPort);
    }
    return { ok: true, name: item.name };
  }

  private async purgeInstanceData(instanceId: string): Promise<void> {
    const iid = String(instanceId || '').trim();
    if (!iid) return;

    this.auditLog.purgeInstance(iid);

    const logDir = dirname(this.paths.instanceLogPath(iid));
    if (existsSync(logDir)) rmSync(logDir, { recursive: true, force: true });

    if (this.paths.modRollbacksDir) {
      const rbDir = join(this.paths.modRollbacksDir, iid);
      if (existsSync(rbDir)) rmSync(rbDir, { recursive: true, force: true });
    }

    const pending = readJsonFile<Record<string, unknown>>(
      this.paths.maintenancePendingPath,
      {},
    );
    if (pending[iid]) {
      delete pending[iid];
      writeJsonFile(this.paths.maintenancePendingPath, pending);
    }

    await this.stripInstanceFromMaintenanceTasks(iid);
  }

  private async stripInstanceFromMaintenanceTasks(
    instanceId: string,
  ): Promise<void> {
    const tasks = await this.maintenanceRepo.find();
    let changed = false;
    for (const td of tasks) {
      if (!Array.isArray(td.instanceIds)) continue;
      const targets = td.instanceIds;
      if (!targets.length || targets[0] === INSTANCE_ALL) continue;
      if (!targets.includes(instanceId)) continue;
      const filtered = targets.filter((x: string) => x !== instanceId);
      td.active = false;
      td.instanceIds = filtered;
      changed = true;
    }
    if (changed) {
      await this.maintenanceRepo.save(tasks);
    }
  }

  private pickFreePort(preferred: number, used: Set<number>): number {
    let p = Number(preferred);
    if (!Number.isInteger(p) || p < 1 || p > 65535) p = 1;
    for (let cur = p; cur <= 65535; cur += 1) {
      if (!used.has(cur)) return cur;
    }
    for (let cur = 1024; cur < p; cur += 1) {
      if (!used.has(cur)) return cur;
    }
    return p;
  }

  private collectUsedInstancePorts(items: InstanceItem[]): {
    game: Set<number>;
    rcon: Set<number>;
  } {
    const game = new Set<number>();
    const rcon = new Set<number>();
    for (const it of items) {
      const gp = parseInt(String(it.port || '').trim(), 10);
      if (Number.isFinite(gp) && gp >= 1 && gp <= 65535) game.add(gp);
      const rp = Number(it.rconPort);
      if (Number.isFinite(rp) && rp >= 1 && rp <= 65535) rcon.add(rp);
    }
    return { game, rcon };
  }

  private resolveClonePorts(src: InstanceItem): {
    port: string;
    rconPort: number;
  } {
    const srcGame = parseInt(String(src.port || '34197').trim(), 10);
    const srcRcon = Number(src.rconPort) || 27015;
    const baseGame = Number.isFinite(srcGame) ? srcGame : 34197;

    if (!this.config.webPanel.require_unique_instance_game_ports) {
      return { port: String(baseGame), rconPort: srcRcon };
    }

    const { game: usedGame, rcon: usedRcon } = this.collectUsedInstancePorts(
      this.load().items,
    );
    return {
      port: String(this.pickFreePort(baseGame + 1, usedGame)),
      rconPort: this.pickFreePort(srcRcon + 1, usedRcon),
    };
  }

  async clone(
    id: string,
    name?: string,
  ): Promise<{ ok: boolean; item?: InstanceItem; error?: string }> {
    const src = this.getById(id);
    if (!src) return { ok: false, error: 'not_found' };
    const srcFolder =
      basename(src.serverPath).replace(/[.\s]+$/g, '') || 'server';
    const destPath = join(
      dirname(src.serverPath),
      `${srcFolder}-clone-${nowStamp()}`,
    );
    try {
      cpSync(src.serverPath, destPath, { recursive: true });
    } catch {
      return { ok: false, error: 'clone_failed' };
    }
    const ports = this.resolveClonePorts(src);
    return this.add({
      name: name || `${src.name} clone`,
      serverPath: destPath,
      ip: src.ip,
      port: ports.port,
      rconPort: ports.rconPort,
      rconPassword: randomBytes(12).toString('base64url'),
      launchSave: src.launchSave,
      experimentalUpdates: !!src.experimentalUpdates,
      collectGameMetrics: !!src.collectGameMetrics,
      crashWatchdogEnabled: src.crashWatchdogEnabled !== false,
      crashWatchdogLatestSave: src.crashWatchdogLatestSave !== false,
      modRollbacksEnabled: src.modRollbacksEnabled !== false,
    });
  }

  async withInstance<T>(
    instanceId: string | undefined,
    fn: () => Promise<T> | T,
  ): Promise<T> {
    const iid = String(instanceId || '').trim();
    if (iid && !this.getById(iid)) throw new Error('instance_select_failed');
    if (!iid) return fn();
    return this.instanceContext.run(iid, () => fn());
  }
}
