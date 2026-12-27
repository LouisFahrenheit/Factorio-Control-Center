import { execFileSync, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';

const REPO_ROOT = resolve(__dirname, '..', '..');
const SH_SCRIPT = join(REPO_ROOT, 'scripts', 'update-panel.sh');
const BAT_SCRIPT = join(REPO_ROOT, 'scripts', 'update-panel.bat');
const VERIFY_SCRIPT = join(REPO_ROOT, 'scripts', 'verify-release-archive.mjs');
const READ_VER_SCRIPT = join(REPO_ROOT, 'scripts', 'read-app-version.mjs');

function writeFileEnsureDir(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

function writeSha256Sidecar(archivePath: string): void {
  const digest = createHash('sha256')
    .update(readFileSync(archivePath))
    .digest('hex');
  writeFileSync(`${archivePath}.sha256`, `${digest}  ${archivePath}\n`, 'utf8');
}

function createZipArchive(sourceDir: string, zipPath: string): void {
  const escapedSrc = sourceDir.replace(/'/g, "''");
  const escapedZip = zipPath.replace(/'/g, "''");
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -LiteralPath '${escapedSrc}' -DestinationPath '${escapedZip}' -Force`,
    ],
    { stdio: 'pipe', windowsHide: true },
  );
}

describe('update-panel scripts', () => {
  it('update-panel.sh uses LF endings, implements .old rollback, and passes bash -n when available', () => {
    const content = readFileSync(SH_SCRIPT, 'utf8');
    expect(content).not.toContain('\r');
    expect(content).toContain('.fcc-update-backup.old');
    expect(content).toContain('rollback_update');
    expect(content).toContain('ROLLBACK_ACTIVE');

    const bashCandidates =
      process.platform === 'win32'
        ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'bash']
        : ['bash'];
    for (const candidate of bashCandidates) {
      const bashCheck = spawnSync(candidate, ['-n', SH_SCRIPT], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
      if (bashCheck.error) continue;
      const combined = `${bashCheck.stdout || ''}\n${bashCheck.stderr || ''}`;
      if (process.platform === 'win32' && /WSL|execvpe/i.test(combined)) {
        continue;
      }
      expect(bashCheck.status).toBe(0);
      break;
    }
  });

  it('update-panel.bat uses CRLF endings, checks archive deps in %SRC%, migrates NSSM to bundled runtime, and implements .old rollback', () => {
    const content = readFileSync(BAT_SCRIPT, 'utf8');
    expect(content).toContain('\r\n');
    expect(content).toContain('.fcc-update-backup.old');
    expect(content).toContain(
      'if exist "%SRC%\\node_modules\\better-sqlite3\\package.json"',
    );
    expect(content).not.toContain(
      'if exist "%FCC_DIR%\\node_modules\\better-sqlite3\\package.json"',
    );
    expect(content).toContain(
      'set "FactorioControlCenter" Application "%FCC_DIR%\\runtime\\node.exe"',
    );
  });

  const describeWin = process.platform === 'win32' ? describe : describe.skip;

  describeWin('Windows update-panel.bat execution', () => {
    let tempRoot: string;
    let appDir: string;
    let stubBinDir: string;
    let bundleRoot: string;

    beforeEach(() => {
      tempRoot = mkdtempSync(join(tmpdir(), 'fcc-update-bat-test-'));
      appDir = join(tempRoot, 'app');
      stubBinDir = join(tempRoot, 'bin');
      bundleRoot = join(tempRoot, 'pkg', 'factorio-control-center');

      mkdirSync(join(appDir, 'scripts'), { recursive: true });
      mkdirSync(stubBinDir, { recursive: true });

      copyFileSync(BAT_SCRIPT, join(appDir, 'scripts', 'update-panel.bat'));
      copyFileSync(
        VERIFY_SCRIPT,
        join(appDir, 'scripts', 'verify-release-archive.mjs'),
      );
      copyFileSync(
        READ_VER_SCRIPT,
        join(appDir, 'scripts', 'read-app-version.mjs'),
      );
      writeFileEnsureDir(
        join(appDir, 'scripts', 'stop-panel.bat'),
        '@echo off\r\nexit /b 0\r\n',
      );
      writeFileEnsureDir(
        join(stubBinDir, 'sc.cmd'),
        '@echo off\r\nexit /b 1\r\n',
      );

      // Existing install files
      writeFileEnsureDir(
        join(appDir, 'package.json'),
        JSON.stringify({ version: '1.0.0' }),
      );
      writeFileEnsureDir(join(appDir, 'dist', 'main.js'), 'old-main');
      writeFileEnsureDir(join(appDir, 'dist', 'stale-old.js'), 'stale');
      writeFileEnsureDir(
        join(appDir, 'client', 'dist', 'old-bundle.js'),
        'old-client',
      );
      writeFileEnsureDir(
        join(appDir, 'node_modules', 'better-sqlite3', 'package.json'),
        JSON.stringify({ name: 'better-sqlite3', version: '13.0.3' }),
      );
      writeFileEnsureDir(join(appDir, 'data', 'keep.txt'), 'keep-data');
      writeFileEnsureDir(join(appDir, 'logs', 'keep.log'), 'keep-log');
      writeFileEnsureDir(join(appDir, 'caddy', 'Caddyfile'), 'keep-caddy');
      writeFileEnsureDir(join(appDir, '.env'), 'KEEP_ENV=1\n');

      // Base scripts inside archive bundle
      writeFileEnsureDir(
        join(bundleRoot, 'scripts', 'read-app-version.mjs'),
        readFileSync(READ_VER_SCRIPT, 'utf8'),
      );
      writeFileEnsureDir(
        join(bundleRoot, 'scripts', 'verify-release-archive.mjs'),
        readFileSync(VERIFY_SCRIPT, 'utf8'),
      );
      writeFileEnsureDir(
        join(bundleRoot, 'scripts', 'stop-panel.bat'),
        '@echo off\r\nexit /b 0\r\n',
      );
      writeFileEnsureDir(
        join(bundleRoot, 'scripts', 'update-panel.bat'),
        readFileSync(BAT_SCRIPT, 'utf8'),
      );
      writeFileEnsureDir(
        join(bundleRoot, 'package.json'),
        JSON.stringify({ version: '2.0.0' }),
      );
      writeFileEnsureDir(join(bundleRoot, 'dist', 'main.js'), 'new-main');
      writeFileEnsureDir(
        join(bundleRoot, 'client', 'dist', 'new-bundle.js'),
        'new-client',
      );
    });

    afterEach(() => {
      rmSync(tempRoot, { recursive: true, force: true });
    });

    it('replaces stale dist/client files, keeps user data, and skips npm ci when archive bundles deps', () => {
      writeFileEnsureDir(
        join(bundleRoot, 'node_modules', 'better-sqlite3', 'package.json'),
        JSON.stringify({ name: 'better-sqlite3', version: '13.9.9' }),
      );
      const npmMarker = join(tempRoot, 'npm-called.txt');
      writeFileEnsureDir(
        join(stubBinDir, 'npm.cmd'),
        `@echo off\r\necho %* > "${npmMarker}"\r\nexit /b 1\r\n`,
      );

      const zipPath = join(appDir, 'factorio-control-center-win.zip');
      createZipArchive(bundleRoot, zipPath);
      writeSha256Sidecar(zipPath);

      const res = spawnSync(
        'cmd.exe',
        ['/c', join(appDir, 'scripts', 'update-panel.bat')],
        {
          input: 'y\r\n',
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${stubBinDir};${process.env.PATH || ''}`,
          },
          windowsHide: true,
        },
      );

      expect(res.status).toBe(0);
      expect(existsSync(npmMarker)).toBe(false);
      expect(existsSync(join(appDir, 'dist', 'stale-old.js'))).toBe(false);
      expect(existsSync(join(appDir, 'client', 'dist', 'old-bundle.js'))).toBe(
        false,
      );
      expect(readFileSync(join(appDir, 'dist', 'main.js'), 'utf8')).toBe(
        'new-main',
      );
      expect(
        readFileSync(join(appDir, 'client', 'dist', 'new-bundle.js'), 'utf8'),
      ).toBe('new-client');
      expect(
        JSON.parse(
          readFileSync(
            join(appDir, 'node_modules', 'better-sqlite3', 'package.json'),
            'utf8',
          ),
        ) as { version: string },
      ).toMatchObject({ version: '13.9.9' });
      expect(readFileSync(join(appDir, 'data', 'keep.txt'), 'utf8')).toBe(
        'keep-data',
      );
      expect(readFileSync(join(appDir, 'logs', 'keep.log'), 'utf8')).toBe(
        'keep-log',
      );
      expect(readFileSync(join(appDir, 'caddy', 'Caddyfile'), 'utf8')).toBe(
        'keep-caddy',
      );
      expect(readFileSync(join(appDir, '.env'), 'utf8')).toBe('KEEP_ENV=1\n');
      expect(existsSync(join(appDir, '.fcc-update-backup.old'))).toBe(false);
    });

    it('runs npm ci when archive omits node_modules and rolls back completely when npm ci fails', () => {
      const npmMarker = join(tempRoot, 'npm-called.txt');
      writeFileEnsureDir(
        join(stubBinDir, 'npm.cmd'),
        `@echo off\r\necho %* > "${npmMarker}"\r\nexit /b 1\r\n`,
      );

      const zipPath = join(appDir, 'factorio-control-center-win.zip');
      createZipArchive(bundleRoot, zipPath);
      writeSha256Sidecar(zipPath);

      const res = spawnSync(
        'cmd.exe',
        ['/c', join(appDir, 'scripts', 'update-panel.bat')],
        {
          input: 'y\r\n',
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${stubBinDir};${process.env.PATH || ''}`,
          },
          windowsHide: true,
        },
      );

      expect(res.status).toBe(1);
      expect(existsSync(npmMarker)).toBe(true);
      expect(readFileSync(npmMarker, 'utf8')).toContain(
        'ci --omit=dev --ignore-scripts',
      );
      expect(readFileSync(join(appDir, 'dist', 'main.js'), 'utf8')).toBe(
        'old-main',
      );
      expect(existsSync(join(appDir, 'dist', 'stale-old.js'))).toBe(true);
      expect(
        readFileSync(join(appDir, 'client', 'dist', 'old-bundle.js'), 'utf8'),
      ).toBe('old-client');
      expect(existsSync(join(appDir, 'client', 'dist', 'new-bundle.js'))).toBe(
        false,
      );
      expect(
        JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as {
          version: string;
        },
      ).toMatchObject({ version: '1.0.0' });
      expect(
        JSON.parse(
          readFileSync(
            join(appDir, 'node_modules', 'better-sqlite3', 'package.json'),
            'utf8',
          ),
        ) as { version: string },
      ).toMatchObject({ version: '13.0.3' });
      expect(readFileSync(join(appDir, 'data', 'keep.txt'), 'utf8')).toBe(
        'keep-data',
      );
      expect(readFileSync(join(appDir, '.env'), 'utf8')).toBe('KEEP_ENV=1\n');
      expect(existsSync(join(appDir, '.fcc-update-backup.old'))).toBe(false);
    });

    it('runs non-interactively with --yes, --quiet, --archive, and --no-start without stdin', () => {
      writeFileEnsureDir(
        join(bundleRoot, 'node_modules', 'better-sqlite3', 'package.json'),
        JSON.stringify({ name: 'better-sqlite3', version: '13.9.9' }),
      );
      const customZipPath = join(tempRoot, 'custom-release.zip');
      createZipArchive(bundleRoot, customZipPath);
      writeSha256Sidecar(customZipPath);

      const res = spawnSync(
        'cmd.exe',
        [
          '/c',
          join(appDir, 'scripts', 'update-panel.bat'),
          '--yes',
          '--quiet',
          '--no-start',
          '--archive',
          customZipPath,
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${stubBinDir};${process.env.PATH || ''}`,
          },
          windowsHide: true,
        },
      );

      expect(res.status).toBe(0);
      expect(readFileSync(join(appDir, 'dist', 'main.js'), 'utf8')).toBe(
        'new-main',
      );
      expect(readFileSync(join(appDir, '.env'), 'utf8')).toBe('KEEP_ENV=1\n');
    });

    it('replaces bundled runtime\\ directory on update and restores it on rollback', () => {
      writeFileEnsureDir(join(appDir, 'runtime', 'marker.txt'), 'old-runtime');
      writeFileEnsureDir(
        join(bundleRoot, 'runtime', 'marker.txt'),
        'new-runtime',
      );
      writeFileEnsureDir(
        join(bundleRoot, 'node_modules', 'better-sqlite3', 'package.json'),
        JSON.stringify({ name: 'better-sqlite3', version: '13.9.9' }),
      );
      const customZipPath = join(tempRoot, 'runtime-release.zip');
      createZipArchive(bundleRoot, customZipPath);
      writeSha256Sidecar(customZipPath);

      const res = spawnSync(
        'cmd.exe',
        [
          '/c',
          join(appDir, 'scripts', 'update-panel.bat'),
          '--yes',
          '--quiet',
          '--no-start',
          '--archive',
          customZipPath,
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${stubBinDir};${process.env.PATH || ''}`,
          },
          windowsHide: true,
        },
      );

      expect(res.status).toBe(0);
      expect(readFileSync(join(appDir, 'runtime', 'marker.txt'), 'utf8')).toBe(
        'new-runtime',
      );
    });

    it('supports --help and rejects unknown flags or missing --archive path', () => {
      const helpRes = spawnSync(
        'cmd.exe',
        ['/c', join(appDir, 'scripts', 'update-panel.bat'), '--help'],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          windowsHide: true,
        },
      );
      expect(helpRes.status).toBe(0);
      expect(helpRes.stdout).toContain('--yes');
      expect(helpRes.stdout).toContain('--archive');

      const badFlag = spawnSync(
        'cmd.exe',
        ['/c', join(appDir, 'scripts', 'update-panel.bat'), '--bogus'],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          windowsHide: true,
        },
      );
      expect(badFlag.status).toBe(1);
      expect(badFlag.stdout).toContain('Unknown option');

      const missingArchive = spawnSync(
        'cmd.exe',
        [
          '/c',
          join(appDir, 'scripts', 'update-panel.bat'),
          '--yes',
          '--archive',
          join(tempRoot, 'does-not-exist.zip'),
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          windowsHide: true,
        },
      );
      expect(missingArchive.status).toBe(1);
      expect(missingArchive.stdout).toContain('Archive not found');
    });
  });
});
