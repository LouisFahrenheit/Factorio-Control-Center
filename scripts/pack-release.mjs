#!/usr/bin/env node
/**
 * Build production bundle and platform release archives.
 * Run from project:  npm run pack:release
 * Output:
 *   release/factorio-control-center-win.zip
 *   release/factorio-control-center-linux.tar.gz
 */
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { createHash } from 'crypto';
import { basename, dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync, execSync } from 'child_process';

const nestRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clientRoot = join(nestRoot, 'client');
const stagingRoot = join(nestRoot, '.release-staging');

function readVersion() {
  const pkg = JSON.parse(readFileSync(join(nestRoot, 'package.json'), 'utf8'));
  return String(pkg.version || '0.0.0');
}

function formatReleaseBuildId(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  return `local · ${y}.${m}.${d} ${hh}:${mm}`;
}

function stampCompiledReleaseConstants(
  distConstantsPath,
  buildNumber,
  buildId,
) {
  if (!existsSync(distConstantsPath)) {
    throw new Error(`Compiled constants file not found: ${distConstantsPath}`);
  }
  const src = readFileSync(distConstantsPath, 'utf8');
  let next = src.replace(
    /exports\.APP_BUILD_NUMBER\s*=\s*\d+\s*;/,
    `exports.APP_BUILD_NUMBER = ${buildNumber};`,
  );
  next = next.replace(
    /exports\.APP_BUILD\s*=\s*['"][^'"]*['"]\s*;/,
    `exports.APP_BUILD = '${buildId}';`,
  );
  if (next === src) {
    throw new Error(
      'Could not stamp release constants in compiled dist/constants/fcc.constants.js',
    );
  }
  writeFileSync(distConstantsPath, next, 'utf8');
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isBusyError(error) {
  const parts = [
    error?.message,
    error?.stderr,
    error?.stdout,
    ...(Array.isArray(error?.output) ? error.output : []),
    typeof error === 'string' ? error : '',
  ];
  const msg = parts.filter(Boolean).join('\n').toLowerCase();
  return (
    msg.includes('ebusy') ||
    msg.includes('eperm') ||
    msg.includes('resource busy') ||
    msg.includes('locked') ||
    msg.includes('operation not permitted') ||
    msg.includes('errno -4082')
  );
}

function tryClearNodeModules(cwd) {
  const nodeModules = join(cwd, 'node_modules');
  if (!existsSync(nodeModules)) return;
  try {
    rmSync(nodeModules, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 500,
    });
  } catch {
    // Best effort — npm ci will surface any remaining lock.
  }
}

function run(cmd, cwd, opts = {}) {
  const retries = Number(opts.retries || 0);
  const retryBusy = opts.retryBusy === true;
  let attempt = 0;
  let delayMs = 800;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    attempt += 1;
    console.log(`> ${cmd}`);
    try {
      const stderr = execSync(cmd, {
        cwd,
        stdio: ['inherit', 'inherit', 'pipe'],
        encoding: 'utf8',
        env: process.env,
      });
      if (stderr) process.stderr.write(stderr);
      return;
    } catch (error) {
      if (error?.stderr) process.stderr.write(error.stderr);
      if (attempt > retries || !retryBusy || !isBusyError(error)) throw error;
      console.warn(
        `Busy/locked files detected (${attempt}/${retries}) while running "${cmd}". Retrying in ${delayMs}ms…`,
      );
      if (/^npm\s+ci\b/.test(cmd) && process.platform === 'win32') {
        tryClearNodeModules(cwd);
      }
      sleep(delayMs);
      delayMs = Math.min(delayMs * 2, 5000);
    }
  }
}

/** npm ci in a dev tree; on Windows fall back to npm install when node_modules is locked. */
function ensureDependencies(cwd, label) {
  try {
    run('npm ci', cwd, { retries: 6, retryBusy: true });
  } catch (error) {
    if (process.platform !== 'win32' || !isBusyError(error)) throw error;
    console.warn(
      `\n${label}: npm ci could not replace node_modules (files locked). Falling back to npm install…\n`,
    );
    run('npm install', cwd, { retries: 4, retryBusy: true });
  }
}

function copyIfExists(src, dest) {
  if (!existsSync(src)) return false;
  cpSync(src, dest, { recursive: true });
  return true;
}

/** Zip via system tar (-a) on Linux/macOS, or PowerShell Compress-Archive on Windows. */
function zipDir(sourceDir, zipPath) {
  rmSync(zipPath, { force: true });
  if (process.platform === 'win32') {
    // tar on Windows misinterprets drive letters (D:) as hostnames; use PowerShell instead.
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Compress-Archive -LiteralPath '${sourceDir.replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`,
      ],
      { stdio: 'inherit', windowsHide: true },
    );
  } else {
    const parent = dirname(sourceDir);
    const base = basename(sourceDir);
    execFileSync('tar', ['-a', '-cf', zipPath, '-C', parent, base], {
      stdio: 'inherit',
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
  }
}

/** gzip tar for Linux releases (unpack: tar -xzf …). */
function tarGzDir(sourceDir, tarPath) {
  const parent = dirname(sourceDir);
  const base = basename(sourceDir);
  rmSync(tarPath, { force: true });
  execFileSync('tar', ['-czf', tarPath, '-C', parent, base], {
    stdio: 'inherit',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function writeSha256File(archivePath) {
  const digest = createHash('sha256')
    .update(readFileSync(archivePath))
    .digest('hex');
  const shaPath = `${archivePath}.sha256`;
  writeFileSync(shaPath, `${digest}  ${basename(archivePath)}\n`, 'utf8');
  return shaPath;
}

function assertReleaseArtifacts() {
  const required = [
    [join(nestRoot, 'dist/main.js'), 'dist/main.js'],
    [join(clientRoot, 'dist/index.html'), 'client/dist/index.html'],
  ];
  const missing = required
    .filter(([path]) => !existsSync(path))
    .map(([, label]) => label);
  if (missing.length) {
    throw new Error(
      `Release build incomplete after build:all: ${missing.join(', ')} missing`,
    );
  }
}

function copyNssmForWindows(destNest) {
  const src = join(nestRoot, 'scripts', 'nssm', 'nssm.exe');
  const dest = join(destNest, 'scripts', 'nssm', 'nssm.exe');
  if (!existsSync(src)) {
    throw new Error(
      'scripts/nssm/nssm.exe missing (required for Windows release)',
    );
  }
  mkdirSync(join(destNest, 'scripts', 'nssm'), { recursive: true });
  cpSync(src, dest);
}

function copyPortableNodeForWindows(destNest) {
  const overridePath = (process.env.FCC_BUNDLE_NODE_EXE || '').trim();
  const src =
    overridePath || (process.platform === 'win32' ? process.execPath : '');
  if (!src) {
    console.warn(
      'Skipping portable runtime/node.exe on non-Windows host (set FCC_BUNDLE_NODE_EXE to include it).',
    );
    return;
  }
  if (!existsSync(src)) {
    throw new Error(
      `Portable Node.js binary not found at "${src}" (required for Windows release)`,
    );
  }
  const runtimeDir = join(destNest, 'runtime');
  const dest = join(runtimeDir, 'node.exe');
  mkdirSync(runtimeDir, { recursive: true });
  cpSync(src, dest);
  const sizeMb = (statSync(dest).size / (1024 * 1024)).toFixed(1);
  console.log(
    `  Bundled portable Node.js ${process.version} -> runtime/node.exe (${sizeMb} MB)`,
  );
}

function stageAppTree(destNest) {
  mkdirSync(destNest, { recursive: true });
  for (const dir of ['dist', 'public', 'locale']) {
    copyIfExists(join(nestRoot, dir), join(destNest, dir));
  }
  mkdirSync(join(destNest, 'client'), { recursive: true });
  copyIfExists(join(clientRoot, 'dist'), join(destNest, 'client/dist'));
  mkdirSync(join(destNest, 'scripts'), { recursive: true });
  for (const file of [
    'check-node.bat',
    'set-env.mjs',
    'load-bind-port.bat',
    'read-bind-port.mjs',
    'healthcheck.mjs',
    'read-app-version.mjs',
    'read-panel-log.mjs',
    'fcc-backup.mjs',
    'check-update.mjs',
    'verify-release-archive.mjs',
    'run-prod-service.bat',
    'run-prod-service.sh',
    'install-service.bat',
    'install-service.sh',
    'linux-systemd.sh',
    'manage-caddy.ps1',
    'manage-caddy.sh',
    'stop-panel.bat',
    'stop-panel.sh',
    'update-panel.bat',
    'update-panel.sh',
    'show-logs.bat',
    'show-logs.sh',
    'panel-status.bat',
    'panel-status.sh',
  ]) {
    copyIfExists(
      join(nestRoot, 'scripts', file),
      join(destNest, 'scripts', file),
    );
  }
  for (const file of [
    'package.json',
    'package-lock.json',
    'LICENSE',
    'THIRD_PARTY_NOTICES.txt',
    'README.md',
    'README.ru.md',
    '.env.example',
  ]) {
    copyIfExists(join(nestRoot, file), join(destNest, file));
  }
}

const version = readVersion();
const releaseBuildId = process.env.FCC_BUILD_ID || formatReleaseBuildId();
const buildNumber = process.env.FCC_BUILD_NUMBER
  ? parseInt(process.env.FCC_BUILD_NUMBER, 10)
  : 0;
const bundleName = 'factorio-control-center';
const sharedNest = join(stagingRoot, '_shared', 'factorio-control-center');
const winBundleDir = join(stagingRoot, 'win', bundleName);
const linuxBundleDir = join(stagingRoot, 'linux', bundleName);

const buildLabel =
  buildNumber > 0 ? `#${buildNumber} · ${releaseBuildId}` : releaseBuildId;
console.log(
  `\nFactorio Control Center release pack v${version} (${buildLabel})\n`,
);

if (
  !existsSync(join(nestRoot, 'node_modules')) ||
  !existsSync(join(clientRoot, 'node_modules')) ||
  process.env.FCC_ENSURE_DEPS === '1'
) {
  ensureDependencies(nestRoot, 'Server');
  ensureDependencies(clientRoot, 'Client');
}

rmSync(join(nestRoot, 'dist'), { recursive: true, force: true });
rmSync(join(clientRoot, 'dist'), { recursive: true, force: true });
run('npm run build:all', nestRoot);
assertReleaseArtifacts();

const distConstantsPath = join(nestRoot, 'dist/constants/fcc.constants.js');
stampCompiledReleaseConstants(distConstantsPath, buildNumber, releaseBuildId);

rmSync(stagingRoot, { recursive: true, force: true });
if (
  !existsSync(join(nestRoot, 'THIRD_PARTY_NOTICES.txt')) ||
  process.env.FCC_GENERATE_NOTICES === '1'
) {
  run('npm run notices', nestRoot);
}
stageAppTree(sharedNest);

console.log('\nInstalling production dependencies into staging…');
run('npm ci --omit=dev', sharedNest);

function copyBundle(targetDir, launcher, { omitNodeModules = false } = {}) {
  rmSync(targetDir, { recursive: true, force: true });
  // Dereference symlinks (npm .bin on Linux) so Windows archives do not contain
  // absolute paths like /home/runner/work/... that extractors reject.
  cpSync(sharedNest, targetDir, { recursive: true, dereference: true });
  if (omitNodeModules) {
    rmSync(join(targetDir, 'node_modules'), { recursive: true, force: true });
  }
  const launcherSrc = join(nestRoot, launcher);
  if (!copyIfExists(launcherSrc, join(targetDir, launcher))) {
    throw new Error(`Launcher not found: ${launcherSrc}`);
  }
}

const isWin = process.platform === 'win32';

// On Windows: only build the Windows archive.
// On Linux/macOS: only build the Linux archive.
// When run locally without a platform split, build both.
const buildWin = isWin || process.env.FCC_BUILD_ALL === '1';
const buildLinux = !isWin || process.env.FCC_BUILD_ALL === '1';

if (buildWin) {
  copyBundle(winBundleDir, 'Start.bat', { omitNodeModules: false });
  copyNssmForWindows(winBundleDir);
  copyPortableNodeForWindows(winBundleDir);
}

if (buildLinux) {
  copyBundle(linuxBundleDir, 'Start.sh', { omitNodeModules: false });
  for (const rel of [
    'Start.sh',
    'scripts/run-prod-service.sh',
    'scripts/install-service.sh',
    'scripts/manage-caddy.sh',
    'scripts/stop-panel.sh',
    'scripts/update-panel.sh',
    'scripts/show-logs.sh',
    'scripts/panel-status.sh',
  ]) {
    const p = join(linuxBundleDir, rel);
    if (existsSync(p)) chmodSync(p, 0o755);
  }
}

const releaseDir = join(nestRoot, 'release');
mkdirSync(releaseDir, { recursive: true });

if (buildWin) {
  const zipPath = join(releaseDir, 'factorio-control-center-win.zip');
  console.log(`\nCreating ${zipPath} …`);
  zipDir(winBundleDir, zipPath);
  const zipShaPath = writeSha256File(zipPath);
  console.log(`  Windows: ${zipPath}`);
  console.log(`  SHA256:  ${zipShaPath}`);
}

if (buildLinux) {
  const tarPath = join(releaseDir, 'factorio-control-center-linux.tar.gz');
  console.log(`\nCreating ${tarPath} …`);
  tarGzDir(linuxBundleDir, tarPath);
  const tarShaPath = writeSha256File(tarPath);
  console.log(`  Linux:   ${tarPath}`);
  console.log(`  SHA256:  ${tarShaPath}`);
}

rmSync(stagingRoot, { recursive: true, force: true });

console.log(
  '\nEach archive: factorio-control-center/ with Start.bat / Start.sh, dist, client/dist, public, locale (+ runtime/node.exe on Windows)',
);
console.log(
  'Not included: data/, .env, src/, dev node_modules — created on first run.\n',
);
