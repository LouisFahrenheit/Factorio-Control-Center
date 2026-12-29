import { Injectable, Logger } from '@nestjs/common';
import {
  closeSync,
  copyFileSync,
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  rmdirSync,
  rmSync,
  statSync,
  renameSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { FccConfigService } from '../config/fcc-config.service';
import { FactorioUpdateService } from '../ops/factorio-update/factorio-update.service';
import { ensureServerSettingsOptionsFromWebPanel } from '../ops/ops-utils';
import {
  markFactorioUpdated,
  markServerCreated,
} from '../ops/instance-server-data';
import { initializeInstanceServerFiles } from './instance-server-init';
import { InstancesService } from './instances.service';
import { safeTrim } from '../common/trim.util';
import {
  discoverWindowsFactorioClients,
  extractTarXzArchive,
  extractWindowsBinaryFromSource,
  isWindowsHybridHeadlessInstall,
  readBaseDataVersion,
  verifyHybridServerIntegrity,
} from './windows-hybrid-headless.util';

const execFileAsync = promisify(execFile);

function compareVersionsAsc(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

interface BootstrapState {
  running: boolean;
  phase: string;
  download_cur: number;
  download_tot: number;
  target_path: string;
  error: string;
  error_args: unknown[];
  server_path: string;
  resolved_version: string;
  added_id: string;
  finished_at: number;
  stop_requested: boolean;
}

interface BootstrapAddPayload {
  name?: string;
  ip?: string;
  port?: string;
  rconPort?: number;
  rconPassword?: string;
  autostartServer?: boolean;
  autoEnterPanel?: boolean;
  blockUpdates?: boolean;
  experimentalUpdates?: boolean;
  collectGameMetrics?: boolean;
  crashWatchdogEnabled?: boolean;
  crashWatchdogLatestSave?: boolean;
  modRollbacksEnabled?: boolean;
}

@Injectable()
export class InstanceBootstrapService {
  private readonly log = new Logger(InstanceBootstrapService.name);
  private thread: Promise<void> | null = null;
  private activeAbort: AbortController | null = null;
  private state: BootstrapState = this.idleState();

  constructor(
    private readonly config: FccConfigService,
    private readonly factorioUpdate: FactorioUpdateService,
    private readonly instances: InstancesService,
  ) {}

  start(kwargs: Record<string, unknown>): Record<string, unknown> {
    const targetPath = safeTrim(kwargs.serverPath);
    if (!targetPath) return { ok: false, error: 'instance_path_required' };
    if (this.state.running)
      return { ok: false, error: 'instance_bootstrap_busy' };
    const duplicate = this.instances.findExistingByServerPath(targetPath);
    if (duplicate) {
      return {
        ok: false,
        error: 'instance_path_exists',
        errorArgs: [duplicate.name],
      };
    }

    const packageBuild = kwargs.packageBuild;
    const packageVersion = kwargs.packageVersion;
    const hybridClientPath = safeTrim(kwargs.hybridClientPath);
    const cleanupSourcePath = Boolean(kwargs.cleanupSourcePath);
    const showExperimental =
      kwargs.showExperimental === true || kwargs.showExperimental === 'true';
    const addPayload: BootstrapAddPayload = {
      name: safeTrim(kwargs.name) || undefined,
      ip: safeTrim(kwargs.ip) || undefined,
      port: safeTrim(kwargs.port) || undefined,
      rconPort: Number(kwargs.rconPort) || undefined,
      rconPassword: safeTrim(kwargs.rconPassword) || undefined,
      autostartServer: !!kwargs.autostartServer,
      autoEnterPanel: !!kwargs.autoEnterPanel,
      blockUpdates: !!kwargs.blockUpdates,
      experimentalUpdates: !!kwargs.experimentalUpdates,
      collectGameMetrics: !!kwargs.collectGameMetrics,
      crashWatchdogEnabled:
        kwargs.crashWatchdogEnabled === undefined
          ? true
          : !!kwargs.crashWatchdogEnabled,
      crashWatchdogLatestSave:
        kwargs.crashWatchdogLatestSave === undefined
          ? true
          : !!kwargs.crashWatchdogLatestSave,
      modRollbacksEnabled:
        kwargs.modRollbacksEnabled === undefined
          ? true
          : !!kwargs.modRollbacksEnabled,
    };
    this.state = {
      ...this.idleState(),
      running: true,
      phase: 'prepare',
      target_path: targetPath,
      stop_requested: false,
    };
    this.thread = this.runWorker(
      targetPath,
      packageBuild,
      packageVersion,
      showExperimental,
      addPayload,
      hybridClientPath,
      cleanupSourcePath,
    ).finally(() => {
      this.thread = null;
    });
    return { ok: true, started: true };
  }

  async discoverWindowsClients(
    kwargs: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const excludeId = safeTrim(kwargs.excludeInstanceId);
    const existing = (this.instances.load().items || []).filter(
      (it) => !excludeId || String(it.id || '') !== excludeId,
    );
    const clients = await discoverWindowsFactorioClients(existing);
    return {
      ok: true,
      clients,
      blockHybridDowngrade:
        this.config.webPanel.block_hybrid_downgrade !== false,
    };
  }

  rebuildHybrid(kwargs: Record<string, unknown>): Record<string, unknown> {
    if (process.platform !== 'win32') {
      return { ok: false, error: 'hybrid_rebuild_not_supported' };
    }
    if (this.state.running) {
      return { ok: false, error: 'instance_bootstrap_busy' };
    }
    const instanceId = safeTrim(kwargs.instanceId);
    if (!instanceId) {
      return { ok: false, error: 'api_error_unknown_instance' };
    }
    const inst = this.instances.getById(instanceId);
    if (!inst) {
      return { ok: false, error: 'api_error_unknown_instance' };
    }
    const serverPath = resolve(String(inst.serverPath || ''));
    if (!isWindowsHybridHeadlessInstall(serverPath)) {
      return { ok: false, error: 'hybrid_rebuild_not_hybrid' };
    }
    const hybridClientPath = safeTrim(kwargs.hybridClientPath);
    const cleanupSourcePath = Boolean(kwargs.cleanupSourcePath);

    this.state = {
      ...this.idleState(),
      running: true,
      phase: 'prepare',
      target_path: serverPath,
      stop_requested: false,
    };
    this.thread = this.runRebuildHybridWorker(
      instanceId,
      serverPath,
      hybridClientPath,
      cleanupSourcePath,
    ).finally(() => {
      this.thread = null;
    });
    return { ok: true, started: true };
  }

  private async runRebuildHybridWorker(
    instanceId: string,
    serverPath: string,
    hybridClientPath: string,
    cleanupSourcePath = false,
  ): Promise<void> {
    let sourcePath = safeTrim(hybridClientPath);
    const parentDir = dirname(serverPath);
    const stageId = Date.now();
    const stageRoot = join(parentDir, `.fcc_hybrid_stage_${stageId}`);
    const stageBinDir = join(tmpdir(), `fcc_hybrid_rebuild_bin_${stageId}`);
    const tmpArchive = join(tmpdir(), `fcc_hybrid_rebuild_${stageId}.tar.xz`);

    try {
      if (!sourcePath) {
        const existing = (this.instances.load().items || []).filter(
          (it) => String(it.id || '') !== instanceId,
        );
        const discovered = await discoverWindowsFactorioClients(existing);
        if (!discovered.length) {
          throw new Error('instance_hybrid_client_not_found');
        }
        sourcePath = discovered[0].path;
      }

      this.cancelCheck();
      this.set({ phase: 'prepare' });
      const extracted = await extractWindowsBinaryFromSource(
        sourcePath,
        stageBinDir,
      );

      const currentServerVer = readBaseDataVersion(serverPath);
      if (
        this.config.webPanel.block_hybrid_downgrade !== false &&
        currentServerVer &&
        compareVersionsAsc(extracted.version, currentServerVer) < 0
      ) {
        const err = new Error('hybrid_rebuild_downgrade_blocked') as Error & {
          errorArgs?: unknown[];
        };
        err.errorArgs = [currentServerVer, extracted.version];
        throw err;
      }

      this.cancelCheck();
      const url = `https://www.factorio.com/get-download/${encodeURIComponent(extracted.version)}/headless/linux64`;
      this.set({
        phase: 'download',
        resolved_version: extracted.version,
        download_cur: 0,
        download_tot: 0,
      });
      await this.downloadWithResume(url, tmpArchive, (done, total) => {
        this.set({ download_cur: done, download_tot: total });
      });

      this.cancelCheck();
      this.set({ phase: 'extract' });
      mkdirSync(stageRoot, { recursive: true });
      await extractTarXzArchive(tmpArchive, stageRoot);

      this.cancelCheck();
      let detected = this.detectServerRoot(stageRoot);
      if (!detected) throw new Error('instance_template_invalid');
      detected = this.flattenExtractedRoot(stageRoot, detected);

      const linuxBinDir = join(detected, 'bin');
      if (existsSync(linuxBinDir)) {
        rmSync(linuxBinDir, { recursive: true, force: true });
      }
      const stagedTargetBin = join(detected, 'bin', 'x64');
      mkdirSync(stagedTargetBin, { recursive: true });
      copyFileSync(
        join(stageBinDir, 'factorio.exe'),
        join(stagedTargetBin, 'factorio.exe'),
      );
      const stagedSteamDll = join(stageBinDir, 'steam_api64.dll');
      const existingSteamDll = join(
        serverPath,
        'bin',
        'x64',
        'steam_api64.dll',
      );
      if (existsSync(stagedSteamDll)) {
        copyFileSync(stagedSteamDll, join(stagedTargetBin, 'steam_api64.dll'));
      } else if (existsSync(existingSteamDll)) {
        copyFileSync(
          existingSteamDll,
          join(stagedTargetBin, 'steam_api64.dll'),
        );
      }

      this.cancelCheck();
      this.set({ phase: 'verify' });
      await verifyHybridServerIntegrity(detected);

      this.cancelCheck();
      this.set({ phase: 'apply' });
      this.swapCoreDirectories(detected, serverPath, stageId);
      markFactorioUpdated(serverPath);

      this.set({
        running: false,
        phase: 'done',
        server_path: serverPath,
        finished_at: Date.now() / 1000,
      });
    } catch (e: unknown) {
      const err = e as Error & { errorArgs?: unknown[] };
      const msg = err instanceof Error ? err.message : String(e);
      if (msg === 'cancelled') {
        this.log.warn('Hybrid core rebuild cancelled by user');
        this.set({
          running: false,
          phase: 'cancelled',
          error: '',
          error_args: [],
          finished_at: Date.now() / 1000,
        });
        return;
      }
      this.log.warn(`Hybrid core rebuild failed: ${msg}`);
      this.set({
        running: false,
        phase: 'error',
        error: msg || 'instance_template_download_failed',
        error_args: Array.isArray(err.errorArgs) ? err.errorArgs : [],
        finished_at: Date.now() / 1000,
      });
    } finally {
      const cleanupList = [tmpArchive, stageBinDir, stageRoot];
      if (cleanupSourcePath && sourcePath) {
        cleanupList.push(sourcePath);
      }
      for (const p of cleanupList) {
        try {
          rmSync(p, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }
  }

  /**
   * Swaps only core `bin` and `data` directories so saves, mods, and configs stay intact.
   * Rolls back moved directories if the replacement fails.
   */
  private swapCoreDirectories(
    sourceRoot: string,
    serverPath: string,
    stamp: number,
  ): void {
    const dirs = ['bin', 'data'] as const;
    const backups: { live: string; backup: string }[] = [];

    try {
      for (const name of dirs) {
        const src = join(sourceRoot, name);
        const live = join(serverPath, name);
        const backup = join(serverPath, `${name}.fcc_old_${stamp}`);
        if (!existsSync(src)) {
          throw new Error('instance_template_invalid');
        }
        if (existsSync(live)) {
          renameSync(live, backup);
          backups.push({ live, backup });
        }
        try {
          renameSync(src, live);
        } catch (err: unknown) {
          const code = (err as { code?: string }).code;
          if (code === 'EXDEV') {
            cpSync(src, live, { recursive: true, force: true });
          } else {
            throw err;
          }
        }
      }
    } catch (err: unknown) {
      for (const { live, backup } of backups.reverse()) {
        try {
          if (existsSync(live)) {
            rmSync(live, { recursive: true, force: true });
          }
          if (existsSync(backup)) {
            renameSync(backup, live);
          }
        } catch {
          /* best effort rollback */
        }
      }
      throw err;
    }

    for (const { backup } of backups) {
      try {
        rmSync(backup, { recursive: true, force: true });
      } catch {
        /* ignore stale backup cleanup */
      }
    }
  }

  status(): Record<string, unknown> {
    return { ok: true, ...this.state };
  }

  stop(): Record<string, unknown> {
    if (!this.state.running)
      return { ok: false, error: 'instance_bootstrap_not_running' };
    this.state.stop_requested = true;
    this.activeAbort?.abort();
    return { ok: true };
  }

  private cancelCheck(): void {
    if (this.state.stop_requested) throw new Error('cancelled');
  }

  private idleState(): BootstrapState {
    return {
      running: false,
      phase: 'idle',
      download_cur: 0,
      download_tot: 0,
      target_path: '',
      error: '',
      error_args: [],
      server_path: '',
      resolved_version: '',
      added_id: '',
      finished_at: 0,
      stop_requested: false,
    };
  }

  private set(partial: Partial<BootstrapState>): void {
    Object.assign(this.state, partial);
  }

  private async runWorker(
    targetPath: string,
    packageBuild: unknown,
    packageVersion: unknown,
    showExperimental: boolean,
    addPayload: BootstrapAddPayload,
    hybridClientPath = '',
    cleanupSourcePath = false,
  ): Promise<void> {
    try {
      await this.downloadAndExtract(
        targetPath,
        packageBuild,
        packageVersion,
        showExperimental,
        hybridClientPath,
      );
      this.initializeDownloadedServer(
        String(this.state.server_path || targetPath || '').trim(),
      );
      await this.tryAutoAddInstance(targetPath, addPayload);
      this.set({
        running: false,
        phase: 'done',
        finished_at: Date.now() / 1000,
      });
    } catch (e) {
      const err = e as Error & { errorArgs?: unknown[] };
      const msg = err instanceof Error ? err.message : String(e);
      if (msg === 'cancelled') {
        this.log.warn('Instance bootstrap cancelled by user');
        this.set({
          running: false,
          phase: 'cancelled',
          error: '',
          error_args: [],
          finished_at: Date.now() / 1000,
        });
        return;
      }
      this.log.warn(`Instance bootstrap failed: ${msg}`);
      this.set({
        running: false,
        phase: 'error',
        error: msg || 'instance_template_download_failed',
        error_args: Array.isArray(err.errorArgs) ? err.errorArgs : [],
        finished_at: Date.now() / 1000,
      });
    } finally {
      if (cleanupSourcePath && hybridClientPath) {
        try {
          rmSync(hybridClientPath, { force: true });
        } catch {
          /* ignore */
        }
      }
    }
  }

  private resolveCredentials(): { user: string; token: string } | null {
    const wp = this.config.webPanel;
    const user = String(wp.global_username || '').trim();
    const token = String(wp.global_token || '').trim();
    if (!user || !token) return null;
    return { user, token };
  }

  private normalizeBuild(raw: unknown): string {
    if (process.platform === 'linux') return 'headless';
    const val = safeTrim(raw).toLowerCase() || 'alpha';
    if (val === 'headless')
      throw new Error('instance_template_headless_windows');
    if (['alpha', 'expansion', 'demo', 'hybrid_headless'].includes(val))
      return val;
    throw new Error('instance_template_invalid_build');
  }

  private normalizeVersion(raw: unknown): string {
    const val = safeTrim(raw).toLowerCase();
    if (!val || val === 'latest') return 'latest';
    if (/^\d+(?:\.\d+){1,3}$/.test(val)) return val;
    throw new Error('instance_template_invalid_version');
  }

  private async resolveDownloadVersion(
    raw: unknown,
    showExperimental: boolean,
  ): Promise<string> {
    const val = this.normalizeVersion(raw);
    if (val !== 'latest') return val;
    if (showExperimental) return 'latest';

    const rel = await this.factorioUpdate.releases();
    const releases = rel.releases as
      | { stable?: string[]; experimental?: string[] }
      | undefined;
    const stable = Array.isArray(releases?.stable) ? releases.stable : [];
    if (stable.length) return stable[0];

    this.log.warn(
      'No stable releases found; falling back to Factorio "latest" download URL',
    );
    return 'latest';
  }

  private async downloadAndExtract(
    targetPath: string,
    packageBuild: unknown,
    packageVersion: unknown,
    showExperimental: boolean,
    hybridClientPath = '',
  ): Promise<void> {
    const build = this.normalizeBuild(packageBuild);
    if (build === 'hybrid_headless') {
      await this.downloadAndAssembleWindowsHybrid(targetPath, hybridClientPath);
      return;
    }

    const needsCreds = build !== 'headless';
    const creds = this.resolveCredentials();
    if (needsCreds && !creds)
      throw new Error('about_factorio_update_no_credentials');

    const version = await this.resolveDownloadVersion(
      packageVersion,
      showExperimental,
    );
    const distro = process.platform === 'win32' ? 'win64-manual' : 'linux64';
    const baseUrl = `https://www.factorio.com/get-download/${encodeURIComponent(version)}/${encodeURIComponent(build)}/${distro}`;
    const url =
      needsCreds && creds
        ? `${baseUrl}?${new URLSearchParams({
            username: creds.user,
            token: creds.token,
          })}`
        : baseUrl;

    const target = resolve(targetPath);
    mkdirSync(target, { recursive: true });
    if (readdirSync(target).length > 0)
      throw new Error('instance_path_not_empty');

    const tmpFile = join(tmpdir(), `fcc_bootstrap_${Date.now()}.pkg`);
    try {
      this.set({ phase: 'download', download_cur: 0, download_tot: 0 });
      await this.downloadWithResume(url, tmpFile, (done, total) => {
        this.set({ download_cur: done, download_tot: total });
      });

      this.cancelCheck();
      this.set({ phase: 'extract' });
      await this.extractArchive(tmpFile, target);

      this.cancelCheck();
      let detected = this.detectServerRoot(target);
      if (!detected) throw new Error('instance_template_invalid');
      detected = this.flattenExtractedRoot(target, detected);
      markServerCreated(detected);
      this.set({ server_path: detected });
    } finally {
      try {
        rmSync(tmpFile, { force: true });
      } catch {
        /* ignore */
      }
    }
  }

  private async downloadAndAssembleWindowsHybrid(
    targetPath: string,
    hybridClientPath: string,
  ): Promise<void> {
    const target = resolve(targetPath);
    mkdirSync(target, { recursive: true });
    if (readdirSync(target).length > 0)
      throw new Error('instance_path_not_empty');

    let sourcePath = safeTrim(hybridClientPath);
    if (!sourcePath) {
      const discovered = await discoverWindowsFactorioClients(
        this.instances.load().items || [],
      );
      if (!discovered.length) {
        throw new Error('instance_hybrid_client_not_found');
      }
      sourcePath = discovered[0].path;
    }

    const stageBinDir = join(tmpdir(), `fcc_hybrid_bin_${Date.now()}`);
    const tmpArchive = join(tmpdir(), `fcc_hybrid_${Date.now()}.tar.xz`);
    try {
      this.cancelCheck();
      this.set({ phase: 'prepare' });
      const extracted = await extractWindowsBinaryFromSource(
        sourcePath,
        stageBinDir,
      );

      this.cancelCheck();
      const url = `https://www.factorio.com/get-download/${encodeURIComponent(extracted.version)}/headless/linux64`;
      this.set({
        phase: 'download',
        resolved_version: extracted.version,
        download_cur: 0,
        download_tot: 0,
      });
      await this.downloadWithResume(url, tmpArchive, (done, total) => {
        this.set({ download_cur: done, download_tot: total });
      });

      this.cancelCheck();
      this.set({ phase: 'extract' });
      await extractTarXzArchive(tmpArchive, target);

      this.cancelCheck();
      let detected = this.detectServerRoot(target);
      if (!detected) throw new Error('instance_template_invalid');
      detected = this.flattenExtractedRoot(target, detected);

      const linuxBinDir = join(detected, 'bin');
      if (existsSync(linuxBinDir)) {
        rmSync(linuxBinDir, { recursive: true, force: true });
      }
      const destBinDir = join(detected, 'bin', 'x64');
      mkdirSync(destBinDir, { recursive: true });
      copyFileSync(
        join(stageBinDir, 'factorio.exe'),
        join(destBinDir, 'factorio.exe'),
      );
      const stagedSteamDll = join(stageBinDir, 'steam_api64.dll');
      if (existsSync(stagedSteamDll)) {
        copyFileSync(stagedSteamDll, join(destBinDir, 'steam_api64.dll'));
      }

      this.cancelCheck();
      await verifyHybridServerIntegrity(detected);
      markServerCreated(detected);
      this.set({ server_path: detected });
    } finally {
      try {
        rmSync(tmpArchive, { force: true });
      } catch {
        /* ignore */
      }
      try {
        rmSync(stageBinDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  private isZipFile(path: string): boolean {
    const fd = openSync(path, 'r');
    try {
      const buf = Buffer.alloc(4);
      readSync(fd, buf, 0, 4, 0);
      return buf[0] === 0x50 && buf[1] === 0x4b;
    } catch {
      return false;
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Do not use adm-zip for Factorio server packages (~4–5 GB): Node Buffer max is ~2 GiB.
   * Use tar (streams to disk; zip is supported on Windows 10+ and Linux).
   */
  private async extractArchive(
    archivePath: string,
    targetDir: string,
  ): Promise<void> {
    const root = resolve(targetDir);
    const isZip = this.isZipFile(archivePath);
    if (!isZip && process.platform === 'win32') {
      throw new Error('instance_template_extract_failed');
    }
    try {
      await execFileAsync('tar', ['-xf', archivePath, '-C', root], {
        timeout: 1_800_000,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (e) {
      if (isZip && process.platform === 'win32') {
        await this.extractZipPowerShell(archivePath, root);
        return;
      }
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  private async extractZipPowerShell(
    archivePath: string,
    targetDir: string,
  ): Promise<void> {
    const ap = archivePath.replace(/'/g, "''");
    const td = targetDir.replace(/'/g, "''");
    const cmd = `Expand-Archive -LiteralPath '${ap}' -DestinationPath '${td}' -Force`;
    await execFileAsync('powershell.exe', ['-NoProfile', '-Command', cmd], {
      timeout: 1_800_000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
  }

  private detectServerRoot(path: string): string | null {
    const root = resolve(path);
    if (this.isValidServerPath(root)) return root;
    let children: string[] = [];
    try {
      children = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => join(root, d.name));
    } catch {
      return null;
    }
    const matches = children.filter((c) => this.isValidServerPath(c));
    return matches.length === 1 ? resolve(matches[0]) : null;
  }

  private isValidServerPath(path: string): boolean {
    return existsSync(join(path, 'data', 'base', 'info.json'));
  }

  private flattenExtractedRoot(
    targetDir: string,
    detectedRoot: string,
  ): string {
    const target = resolve(targetDir);
    const detected = resolve(detectedRoot);
    if (detected === target) return detected;
    if (resolve(detected, '..') !== target) return detected;
    try {
      const entries = readdirSync(target);
      if (entries.length !== 1 || resolve(target, entries[0]) !== detected)
        return detected;
      for (const name of readdirSync(detected)) {
        const dst = join(target, name);
        if (existsSync(dst)) return detected;
        renameSync(join(detected, name), dst);
      }
      rmdirSync(detected);
      return target;
    } catch {
      return detected;
    }
  }

  /** One-time init after Factorio package download (always reset settings + mods). */
  private initializeDownloadedServer(serverPath: string): void {
    if (!serverPath) return;
    const init = initializeInstanceServerFiles(
      serverPath,
      ensureServerSettingsOptionsFromWebPanel(this.config.webPanel),
      'bootstrap',
    );
    if (init.serverSettings.attempted && !init.serverSettings.ok) {
      this.log.warn(
        `Post-bootstrap server settings init failed (${serverPath}): ${init.serverSettings.error || 'unknown'}`,
      );
    }
    if (init.mods.attempted && !init.mods.ok) {
      this.log.warn(
        `Post-bootstrap mods init failed (${serverPath}): ${init.mods.error || 'unknown'}`,
      );
    }
  }

  private async downloadWithResume(
    url: string,
    destFile: string,
    progress: (done: number, total: number) => void,
  ): Promise<void> {
    const ua = 'FactorioControlCenter/2.0';
    let expectedTotal = 0;
    for (let attempt = 1; attempt <= 4; attempt++) {
      const ac = new AbortController();
      this.activeAbort = ac;
      try {
        this.cancelCheck();
        let existing = 0;
        try {
          existing = existsSync(destFile) ? statSync(destFile).size : 0;
        } catch {
          existing = 0;
        }

        const headers: Record<string, string> = { 'User-Agent': ua };
        if (existing > 0) headers.Range = `bytes=${existing}-`;

        const res = await fetch(url, {
          headers,
          redirect: 'follow',
          signal: ac.signal,
        });
        const code = res.status;
        if (code === 429)
          throw new Error('instance_template_download_http_429');
        if (code >= 500) throw new Error('instance_template_download_http_5xx');
        if (!res.ok && code !== 206) {
          throw new Error(`instance_template_download_http_${code}`);
        }

        const lenHdr = res.headers.get('content-length');
        const contentLen = lenHdr ? parseInt(lenHdr, 10) : 0;
        let mode: 'append' | 'write' = 'write';
        if (existing > 0 && code === 206) {
          mode = 'append';
          if (contentLen > 0)
            expectedTotal = Math.max(expectedTotal, existing + contentLen);
        } else {
          existing = 0;
          if (contentLen > 0)
            expectedTotal = Math.max(expectedTotal, contentLen);
        }

        let done = existing;
        progress(done, expectedTotal);

        const body = res.body;
        if (!body) throw new Error('instance_template_download_failed');
        const stream = createWriteStream(destFile, {
          flags: mode === 'append' ? 'a' : 'w',
        });
        const streamState: { err: Error | null } = { err: null };
        stream.on('error', (err: Error) => {
          streamState.err = err;
        });
        const destroyStream = async (): Promise<void> => {
          if (stream.closed) return;
          await new Promise<void>((resolveClose) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              resolveClose();
            };
            stream.once('close', finish);
            stream.destroy();
            if (stream.closed) finish();
          });
        };
        const reader = body.getReader();
        try {
          while (true) {
            if (this.state.stop_requested) {
              ac.abort();
              await reader.cancel().catch(() => undefined);
              throw new Error('cancelled');
            }
            if (streamState.err) throw streamState.err;
            const { value, done: eof } = await reader.read();
            if (this.state.stop_requested) {
              ac.abort();
              await reader.cancel().catch(() => undefined);
              throw new Error('cancelled');
            }
            if (eof) break;
            if (!value?.length) continue;
            await new Promise<void>((resolveWrite, rejectWrite) => {
              if (streamState.err) {
                rejectWrite(streamState.err);
                return;
              }
              if (stream.destroyed || stream.writableEnded) {
                rejectWrite(new Error('cancelled'));
                return;
              }
              stream.write(Buffer.from(value), (writeErr) => {
                if (writeErr) rejectWrite(writeErr);
                else resolveWrite();
              });
            });
            done += value.length;
            progress(done, expectedTotal);
          }
          await new Promise<void>((resolveEnd, rejectEnd) => {
            if (streamState.err) {
              rejectEnd(streamState.err);
              return;
            }
            const onErr = (err: Error) => rejectEnd(err);
            stream.once('error', onErr);
            stream.end(() => {
              stream.off('error', onErr);
              resolveEnd();
            });
          });
        } catch (e) {
          await destroyStream();
          try {
            rmSync(destFile, { force: true });
          } catch {
            /* ignore */
          }
          if (
            this.state.stop_requested ||
            (e instanceof Error && e.message === 'cancelled')
          ) {
            throw new Error('cancelled');
          }
          throw e;
        }

        const finalSize = existsSync(destFile) ? statSync(destFile).size : 0;
        if (expectedTotal > 0 && finalSize < expectedTotal) {
          throw new Error('instance_template_download_incomplete');
        }
        progress(finalSize, expectedTotal || finalSize);
        return;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (this.state.stop_requested || msg === 'cancelled') {
          throw new Error('cancelled');
        }
        if (attempt >= 4 || !this.isTransientDownloadError(e)) throw e;
        await new Promise((r) => setTimeout(r, Math.min(6000, 1500 * attempt)));
      } finally {
        if (this.activeAbort === ac) {
          this.activeAbort = null;
        }
      }
    }
    throw new Error('instance_template_download_failed');
  }

  private isTransientDownloadError(e: unknown): boolean {
    const msg = e instanceof Error ? e.message : String(e);
    if (
      [
        'instance_template_download_incomplete',
        'instance_template_download_http_5xx',
        'instance_template_download_http_429',
      ].includes(msg)
    ) {
      return true;
    }
    const low = msg.toLowerCase();
    return (
      low.includes('timed out') ||
      low.includes('fetch failed') ||
      low.includes('econnreset') ||
      low.includes('aborted')
    );
  }

  private async tryAutoAddInstance(
    targetPath: string,
    addPayload: BootstrapAddPayload,
  ): Promise<void> {
    const serverPath = String(
      this.state.server_path || targetPath || '',
    ).trim();
    if (!serverPath) return;
    const add = await this.instances.add({
      name: addPayload.name,
      serverPath,
      ip: addPayload.ip,
      port: addPayload.port,
      rconPort: addPayload.rconPort,
      rconPassword: addPayload.rconPassword,
      autostartServer: addPayload.autostartServer,
      autoEnterPanel: addPayload.autoEnterPanel,
      blockUpdates: addPayload.blockUpdates,
      experimentalUpdates: addPayload.experimentalUpdates,
      collectGameMetrics: addPayload.collectGameMetrics,
      crashWatchdogEnabled: addPayload.crashWatchdogEnabled,
      crashWatchdogLatestSave: addPayload.crashWatchdogLatestSave,
      modRollbacksEnabled: addPayload.modRollbacksEnabled,
      autoFixPortsOnConflict: true,
    });
    if (add.ok && add.item?.id) {
      this.set({ added_id: String(add.item.id) });
      return;
    }
    if (!add.ok) {
      const args = Array.isArray(add.errorArgs) ? add.errorArgs : [];
      if (add.error === 'instance_path_exists') {
        const err = new Error('instance_path_exists') as Error & {
          errorArgs?: unknown[];
        };
        err.errorArgs = args;
        throw err;
      }
      this.log.warn(
        `Instance auto-register failed after bootstrap: ${String(add.error || 'unknown')}`,
      );
    }
  }
}
