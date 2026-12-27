import { Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { APP_VERSION } from '../../constants/fcc.constants';
import { isDockerContainer } from '../../common/docker.util';
import { PathsService } from '../../config/paths.service';
import { WebPanelLogService } from '../../logging/web-panel-log.service';

export type PanelUpdateState =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'applying'
  | 'error';

export type PanelUpdateIneligibleReason =
  | 'docker'
  | 'source_checkout'
  | 'missing_script'
  | 'unsupported_os'
  | null;

export interface PanelUpdateStatus {
  ok: true;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string;
  canSelfUpdate: boolean;
  ineligibleReason: PanelUpdateIneligibleReason;
  state: PanelUpdateState;
  progressText: string;
  lastError: string;
  checkedAt: number;
}

interface ReleaseCacheEntry {
  latestVersion: string;
  releaseUrl: string;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string;
  checkedAt: number;
}

interface GithubReleaseResponse {
  tag_name?: unknown;
  html_url?: unknown;
  name?: unknown;
  body?: unknown;
  published_at?: unknown;
}

const DEFAULT_REPO = 'LouisFahrenheit/Factorio-Control-Center';
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_RELEASE_NOTES_CHARS = 16_000;

export function comparePanelVersions(latest: string, current: string): number {
  const parseParts = (v: string): number[] =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((p) => {
        const n = Number.parseInt(p, 10);
        return Number.isFinite(n) ? n : 0;
      });

  const a = parseParts(latest);
  const b = parseParts(current);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

@Injectable()
export class PanelUpdateService {
  private readonly log = new Logger(PanelUpdateService.name);
  private cache: ReleaseCacheEntry | null = null;
  private state: PanelUpdateState = 'idle';
  private progressText = '';
  private lastError = '';

  constructor(
    private readonly paths: PathsService,
    private readonly webLog: WebPanelLogService,
  ) {}

  private evaluateEligibility(): {
    canSelfUpdate: boolean;
    ineligibleReason: PanelUpdateIneligibleReason;
    assetName: string;
    updaterScript: string;
    verifyScript: string;
  } {
    const verifyScript = join(
      this.paths.rootDir,
      'scripts',
      'verify-release-archive.mjs',
    );
    const isWin = process.platform === 'win32';
    const isLinux = process.platform === 'linux';
    const assetName = isWin
      ? 'factorio-control-center-win.zip'
      : 'factorio-control-center-linux.tar.gz';
    const updaterScript = join(
      this.paths.rootDir,
      'scripts',
      isWin ? 'update-panel.bat' : 'update-panel.sh',
    );

    if (isDockerContainer()) {
      return {
        canSelfUpdate: false,
        ineligibleReason: 'docker',
        assetName,
        updaterScript,
        verifyScript,
      };
    }

    if (!isWin && !isLinux) {
      return {
        canSelfUpdate: false,
        ineligibleReason: 'unsupported_os',
        assetName,
        updaterScript,
        verifyScript,
      };
    }

    const hasClientPkg = existsSync(
      join(this.paths.rootDir, 'client', 'package.json'),
    );
    const hasDistMain = existsSync(join(this.paths.rootDir, 'dist', 'main.js'));
    if (hasClientPkg || !hasDistMain) {
      return {
        canSelfUpdate: false,
        ineligibleReason: 'source_checkout',
        assetName,
        updaterScript,
        verifyScript,
      };
    }

    if (!existsSync(updaterScript) || !existsSync(verifyScript)) {
      return {
        canSelfUpdate: false,
        ineligibleReason: 'missing_script',
        assetName,
        updaterScript,
        verifyScript,
      };
    }

    return {
      canSelfUpdate: true,
      ineligibleReason: null,
      assetName,
      updaterScript,
      verifyScript,
    };
  }

  private async fetchLatestRelease(force = false): Promise<ReleaseCacheEntry> {
    if (
      !force &&
      this.cache &&
      Date.now() - this.cache.checkedAt < CACHE_TTL_MS
    ) {
      return this.cache;
    }

    const repo = (process.env.FCC_GITHUB_REPO || DEFAULT_REPO).trim();
    const res = await fetch(
      `https://api.github.com/repos/${repo}/releases/latest`,
      {
        headers: { 'User-Agent': 'Factorio-Control-Center-Update-Check' },
        signal: AbortSignal.timeout(8_000),
      },
    );

    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }

    const data = (await res.json()) as GithubReleaseResponse;
    const rawTag =
      typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
    const latestVersion = rawTag.replace(/^v/i, '');
    const releaseUrl =
      typeof data.html_url === 'string' && data.html_url.trim()
        ? data.html_url.trim()
        : `https://github.com/${repo}/releases/latest`;
    const releaseName =
      typeof data.name === 'string' && data.name.trim()
        ? data.name.trim()
        : rawTag;
    const rawBody = typeof data.body === 'string' ? data.body.trim() : '';
    const releaseNotes =
      rawBody.length > MAX_RELEASE_NOTES_CHARS
        ? `${rawBody.slice(0, MAX_RELEASE_NOTES_CHARS).trimEnd()}…`
        : rawBody;
    const publishedAt =
      typeof data.published_at === 'string' ? data.published_at.trim() : '';

    this.cache = {
      latestVersion,
      releaseUrl,
      releaseName,
      releaseNotes,
      publishedAt,
      checkedAt: Date.now(),
    };
    return this.cache;
  }

  async getStatus(forceCheck = false): Promise<PanelUpdateStatus> {
    const elig = this.evaluateEligibility();
    let release = this.cache;

    try {
      release = await this.fetchLatestRelease(forceCheck);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.warn(`Panel update check failed: ${msg}`);
    }

    const latestVersion = release?.latestVersion || '';
    const updateAvailable = Boolean(
      latestVersion && comparePanelVersions(latestVersion, APP_VERSION) > 0,
    );

    return {
      ok: true,
      currentVersion: APP_VERSION,
      latestVersion,
      updateAvailable,
      releaseUrl:
        release?.releaseUrl ||
        `https://github.com/${DEFAULT_REPO}/releases/latest`,
      releaseName: release?.releaseName || '',
      releaseNotes: release?.releaseNotes || '',
      publishedAt: release?.publishedAt || '',
      canSelfUpdate: elig.canSelfUpdate,
      ineligibleReason: elig.ineligibleReason,
      state: this.state,
      progressText: this.progressText,
      lastError: this.lastError,
      checkedAt: release?.checkedAt || 0,
    };
  }

  startSelfUpdate(actor: string): {
    ok: boolean;
    started?: boolean;
    error?: string;
  } {
    const elig = this.evaluateEligibility();
    if (!elig.canSelfUpdate) {
      return {
        ok: false,
        error: `panel_update_not_supported_${elig.ineligibleReason ?? 'unknown'}`,
      };
    }

    if (
      this.state === 'downloading' ||
      this.state === 'verifying' ||
      this.state === 'applying'
    ) {
      return { ok: false, error: 'panel_update_already_running' };
    }

    this.state = 'downloading';
    this.progressText = 'Downloading release archive...';
    this.lastError = '';
    this.webLog.logEvent(
      'panel_update',
      `Panel self-update triggered by ${actor || 'admin'}`,
    );

    void this.runDownloadAndApply(
      elig.assetName,
      elig.verifyScript,
      elig.updaterScript,
    );

    return { ok: true, started: true };
  }

  private async runDownloadAndApply(
    assetName: string,
    verifyScript: string,
    updaterScript: string,
  ): Promise<void> {
    const ext = assetName.endsWith('.zip') ? '.zip' : '.tar.gz';
    const tmpArchive = join(tmpdir(), `fcc-web-update-${Date.now()}${ext}`);

    try {
      await this.runVerifyDownload(verifyScript, assetName, tmpArchive);

      this.state = 'applying';
      this.progressText = 'Applying update and restarting panel...';
      this.webLog.logEvent(
        'panel_update',
        'Verified release archive SHA-256; launching detached updater script',
      );

      this.spawnDetachedUpdater(updaterScript, tmpArchive);
    } catch (err: unknown) {
      try {
        rmSync(tmpArchive, { force: true });
      } catch {
        /* ignore cleanup failure */
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.state = 'error';
      this.lastError = msg;
      this.progressText = '';
      this.log.error(`Panel self-update failed: ${msg}`);
      this.webLog.logEvent('panel_update', `Panel self-update failed: ${msg}`);
    }
  }

  private runVerifyDownload(
    verifyScript: string,
    assetName: string,
    destPath: string,
  ): Promise<void> {
    return new Promise<void>((resolvePromise, rejectPromise) => {
      const child = spawn(
        process.execPath,
        [verifyScript, '--download', assetName, destPath],
        {
          cwd: this.paths.rootDir,
          env: process.env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );

      let stderrBuf = '';
      child.stdout.on('data', (chunk: Buffer) => {
        const lines = chunk
          .toString('utf8')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (const line of lines) {
          if (/verifying sha-256/i.test(line)) {
            this.state = 'verifying';
          }
          this.progressText = line;
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
      });

      child.on('error', (err) => rejectPromise(err));
      child.on('close', (code) => {
        if (code === 0 && existsSync(destPath)) {
          resolvePromise();
          return;
        }
        const detail =
          stderrBuf.trim() ||
          `verify-release-archive exited with code ${code ?? -1}`;
        rejectPromise(new Error(detail));
      });
    });
  }

  private spawnDetachedUpdater(
    updaterScript: string,
    archivePath: string,
  ): void {
    if (process.platform === 'win32') {
      const cmdLine = `timeout /t 2 /nobreak >nul & call "${updaterScript}" --yes --quiet --archive "${archivePath}" --delete-archive --restart-standalone`;
      const child = spawn('cmd.exe', ['/d', '/c', cmdLine], {
        cwd: this.paths.rootDir,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      return;
    }

    const shellCmd = `sleep 2 && bash "${updaterScript}" --yes --quiet --archive "${archivePath}" --delete-archive --restart-standalone`;
    const child = spawn('bash', ['-c', shellCmd], {
      cwd: this.paths.rootDir,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  }
}
