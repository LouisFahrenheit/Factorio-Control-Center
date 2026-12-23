#!/usr/bin/env node
/**
 * Factorio Control Center — Cross-platform Panel Backup & Restore CLI.
 * Uses the exact same archive layout (manifest.json, env/.env, database/*,
 * security/tls/*, storage/map_presets/*, logs/instances/*) as BackupService.
 *
 * Interactive menu:
 *   node scripts/fcc-backup.mjs
 *
 * Non-interactive CLI:
 *   node scripts/fcc-backup.mjs list
 *   node scripts/fcc-backup.mjs create [--metrics] [--logs]
 *   node scripts/fcc-backup.mjs restore <index|filename|path> [--mode=all|db_only|files_only] [--restore-env] [-y]
 *   node scripts/fcc-backup.mjs delete <index|filename> [-y]
 */
import { createHash } from 'crypto';
import {
  chmodSync,
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'path';
import { createInterface } from 'readline/promises';
import { fileURLToPath } from 'url';

import * as archiverMod from 'archiver';
import StreamZip from 'node-stream-zip';

const require = createRequire(import.meta.url);

function createZipArchive(options = {}) {
  if (typeof archiverMod === 'function') return archiverMod('zip', options);
  if (archiverMod?.ZipArchive) return new archiverMod.ZipArchive(options);
  if (typeof archiverMod?.create === 'function') {
    return archiverMod.create('zip', options);
  }
  if (typeof archiverMod?.default === 'function') {
    return archiverMod.default('zip', options);
  }
  if (archiverMod?.default?.ZipArchive) {
    return new archiverMod.default.ZipArchive(options);
  }
  throw new Error('Failed to instantiate archiver');
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(
  process.env.FCC_ROOT_DIR?.trim() || join(scriptDir, '..'),
);
const dataDir = resolve(
  process.env.FCC_DATA_DIR?.trim() || join(rootDir, 'data'),
);
const dbDir = join(dataDir, 'db');
const backupsDir = join(dataDir, 'backups');
const securityDir = join(dataDir, 'security');
const tlsDir = join(securityDir, 'tls');
const mapPresetsDir = join(dataDir, 'storage', 'map_presets');
const commandsDir = join(dataDir, 'storage', 'commands');
const instanceLogsDir = join(dataDir, 'logs', 'instances');
const envFilePath = join(rootDir, '.env');
const mainDbPath = join(dbDir, 'fcc_database.sqlite');
const metricsDbPath = join(dbDir, 'fcc_metrics.sqlite');
const pinnedFilePath = join(backupsDir, 'pinned.json');

function readAppVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
    return String(pkg.version || 'unknown');
  } catch {
    return 'unknown';
  }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function hashFile(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

function hasFiles(dirPath) {
  if (!existsSync(dirPath)) return false;
  try {
    return readdirSync(dirPath).length > 0;
  } catch {
    return false;
  }
}

function extractDotenvValue(content, key) {
  const match = new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, 'm').exec(content);
  if (!match) return '';
  return match[1]
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim();
}

function syncRestoredSecretsFile(envText) {
  const secretsPath = join(securityDir, 'panel-secrets.json');
  const inDocker =
    existsSync('/.dockerenv') || existsSync('/run/.containerenv');
  if (!existsSync(secretsPath) && !inDocker) return;

  const apiToken = extractDotenvValue(envText, 'API_TOKEN');
  const appSecret = extractDotenvValue(envText, 'APP_SECRET');
  const payload = {};
  if (apiToken) payload.apiToken = apiToken;
  if (appSecret) payload.appSecret = appSecret;
  if (!payload.apiToken && !payload.appSecret) return;

  try {
    mkdirSync(securityDir, { recursive: true, mode: 0o700 });
    writeFileSync(secretsPath, JSON.stringify(payload, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    if (process.platform !== 'win32') {
      chmodSync(secretsPath, 0o600);
    }
  } catch {
    // best-effort volume sync
  }
}

function safeJoin(baseDir, relPath) {
  const baseResolved = resolve(baseDir);
  const candidate = resolve(baseResolved, relPath);
  if (candidate !== baseResolved && !candidate.startsWith(baseResolved + sep)) {
    return null;
  }
  return candidate;
}

function readPinnedMap() {
  if (!existsSync(pinnedFilePath)) return {};
  try {
    const raw = JSON.parse(readFileSync(pinnedFilePath, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return raw;
  } catch {
    return {};
  }
}

function writePinnedMap(map) {
  if (!existsSync(backupsDir)) mkdirSync(backupsDir, { recursive: true });
  const tmp = `${pinnedFilePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n', 'utf8');
  renameSync(tmp, pinnedFilePath);
}

async function readManifest(zipPath) {
  const zip = new StreamZip.async({ file: zipPath });
  try {
    const entry = await zip.entry('manifest.json');
    if (!entry) return null;
    const buf = await zip.entryData(entry);
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  } finally {
    await zip.close().catch(() => undefined);
  }
}

async function listBackups() {
  if (!existsSync(backupsDir)) return [];
  const files = readdirSync(backupsDir)
    .filter((f) => f.endsWith('.zip') && f.startsWith('fcc-backup-'))
    .sort()
    .reverse();
  const pinnedMap = readPinnedMap();
  const items = [];

  for (const filename of files) {
    const fullPath = join(backupsDir, filename);
    let sizeBytes = 0;
    let createdAt = '';
    try {
      const s = statSync(fullPath);
      sizeBytes = s.size;
      createdAt = s.mtime.toISOString();
    } catch {
      continue;
    }

    const manifest = await readManifest(fullPath);
    let type = 'manual';
    if (filename.includes('-auto-')) type = 'auto';
    else if (filename.includes('-uploaded-')) type = 'uploaded';
    if (manifest?.type) type = manifest.type;

    const pinInfo = pinnedMap[filename];
    items.push({
      filename,
      fullPath,
      sizeBytes,
      createdAt: manifest?.createdAt || createdAt,
      fccVersion: manifest?.fccVersion || '',
      sections: Array.isArray(manifest?.sections) ? manifest.sections : [],
      type,
      pinned: Boolean(pinInfo),
      pinNote: typeof pinInfo?.note === 'string' ? pinInfo.note : '',
    });
  }
  return items;
}

async function printList() {
  const items = await listBackups();
  console.log(`\nPanel backups in ${backupsDir}:`);
  if (items.length === 0) {
    console.log('  (no backups found)');
    return items;
  }
  items.forEach((b, idx) => {
    const pin = b.pinned ? ' [PIN]' : '';
    const ver = b.fccVersion ? ` v${b.fccVersion}` : '';
    const secs = b.sections.length ? ` (${b.sections.join(', ')})` : '';
    const dt = b.createdAt.replace('T', ' ').slice(0, 19);
    console.log(
      `  ${String(idx + 1).padStart(2, ' ')}. ${b.filename} | ${b.type}${ver}${pin} | ${dt} | ${formatBytes(b.sizeBytes)}${secs}`,
    );
  });
  return items;
}

async function snapshotSqliteDb(srcDbPath, destDbPath) {
  try {
    const Database = require('better-sqlite3');
    const db = new Database(srcDbPath, { readonly: true, fileMustExist: true });
    try {
      await db.backup(destDbPath);
      return;
    } finally {
      db.close();
    }
  } catch {
    copyFileSync(srcDbPath, destDbPath);
  }
}

async function createBackup({
  includeMetrics = false,
  includeLogs = false,
} = {}) {
  mkdirSync(backupsDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + 'Z';
  const filename = `fcc-backup-manual-${ts}.zip`;
  const destPath = join(backupsDir, filename);
  const tmpZipPath = `${destPath}.tmp`;
  const stagingDir = mkdtempSync(join(tmpdir(), 'fcc-cli-backup-'));

  const sections = [];
  const sha256 = {};

  try {
    let stagedMainDb = null;
    let stagedMetricsDb = null;

    if (existsSync(mainDbPath)) {
      stagedMainDb = join(stagingDir, 'fcc_database.sqlite');
      await snapshotSqliteDb(mainDbPath, stagedMainDb);
    }
    if (includeMetrics && existsSync(metricsDbPath)) {
      stagedMetricsDb = join(stagingDir, 'fcc_metrics.sqlite');
      await snapshotSqliteDb(metricsDbPath, stagedMetricsDb);
    }

    await new Promise((resolvePromise, rejectPromise) => {
      const output = createWriteStream(tmpZipPath);
      const archive = createZipArchive({ zlib: { level: 6 } });

      output.on('close', resolvePromise);
      output.on('error', rejectPromise);
      archive.on('error', rejectPromise);
      archive.pipe(output);

      if (existsSync(envFilePath)) {
        archive.file(envFilePath, { name: 'env/.env' });
        sections.push('env');
        sha256['env/.env'] = hashFile(envFilePath);
      }

      if (stagedMainDb && existsSync(stagedMainDb)) {
        archive.file(stagedMainDb, { name: 'database/fcc_database.sqlite' });
        sections.push('database');
        sha256['database/fcc_database.sqlite'] = hashFile(stagedMainDb);
      }

      if (stagedMetricsDb && existsSync(stagedMetricsDb)) {
        archive.file(stagedMetricsDb, { name: 'database/fcc_metrics.sqlite' });
        sections.push('metrics');
        sha256['database/fcc_metrics.sqlite'] = hashFile(stagedMetricsDb);
      }

      if (hasFiles(tlsDir)) {
        archive.directory(tlsDir, 'security/tls');
        sections.push('tls');
      }

      if (hasFiles(mapPresetsDir)) {
        archive.directory(mapPresetsDir, 'storage/map_presets');
        sections.push('map_presets');
      }

      if (hasFiles(commandsDir)) {
        archive.directory(commandsDir, 'storage/commands');
        sections.push('commands');
      }

      if (includeLogs && hasFiles(instanceLogsDir)) {
        archive.directory(instanceLogsDir, 'logs/instances');
        sections.push('instance_logs');
      }

      const manifest = {
        fccVersion: readAppVersion(),
        createdAt: new Date().toISOString(),
        type: 'manual',
        sections,
        sha256,
      };
      archive.append(JSON.stringify(manifest, null, 2), {
        name: 'manifest.json',
      });

      void archive.finalize();
    });

    renameSync(tmpZipPath, destPath);
    const stat = statSync(destPath);
    console.log(`\nBackup created: ${destPath} (${formatBytes(stat.size)})`);
    console.log(`Sections: ${sections.join(', ') || 'none'}`);
    return destPath;
  } catch (err) {
    if (existsSync(tmpZipPath)) {
      try {
        unlinkSync(tmpZipPath);
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

async function resolveBackupTarget(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  if (/^\d+$/.test(raw)) {
    const idx = parseInt(raw, 10) - 1;
    const items = await listBackups();
    if (idx >= 0 && idx < items.length) {
      return items[idx].fullPath;
    }
    throw new Error(
      `Backup index ${raw} is out of range (1..${items.length}).`,
    );
  }

  if (isAbsolute(raw) && existsSync(raw)) {
    return raw;
  }
  const relFromCwd = resolve(process.cwd(), raw);
  if (existsSync(relFromCwd)) {
    return relFromCwd;
  }
  const inBackups = join(backupsDir, raw);
  if (existsSync(inBackups)) {
    return inBackups;
  }
  if (!raw.endsWith('.zip')) {
    const inBackupsZip = join(backupsDir, `${raw}.zip`);
    if (existsSync(inBackupsZip)) {
      return inBackupsZip;
    }
  }
  throw new Error(`Backup archive not found: ${raw}`);
}

function installRestoredDbFile(extractedTempPath, targetDbPath) {
  mkdirSync(dirname(targetDbPath), { recursive: true });

  if (
    existsSync(targetDbPath) &&
    basename(targetDbPath) === 'fcc_database.sqlite'
  ) {
    const snapDir = join(dbDir, 'snapshots');
    mkdirSync(snapDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    try {
      copyFileSync(
        targetDbPath,
        join(snapDir, `fcc_database_pre_cli_restore_${ts}.sqlite`),
      );
    } catch {
      // non-fatal snapshot error
    }
  }

  try {
    for (const ext of ['-wal', '-shm']) {
      const aux = `${targetDbPath}${ext}`;
      if (existsSync(aux)) unlinkSync(aux);
    }
    if (existsSync(targetDbPath)) unlinkSync(targetDbPath);
    renameSync(extractedTempPath, targetDbPath);
    const stalePending = `${targetDbPath}.restore`;
    if (existsSync(stalePending)) {
      try {
        unlinkSync(stalePending);
      } catch {
        // ignore
      }
    }
    return { staged: false, path: targetDbPath };
  } catch {
    // Target SQLite file is locked by a running panel process: stage .restore for main.ts startup
    const pendingPath = `${targetDbPath}.restore`;
    copyFileSync(extractedTempPath, pendingPath);
    try {
      unlinkSync(extractedTempPath);
    } catch {
      // ignore
    }
    return { staged: true, path: pendingPath };
  }
}

async function restoreBackup(
  zipPath,
  { mode = 'all', restoreEnv = false } = {},
) {
  if (!['all', 'db_only', 'files_only'].includes(mode)) {
    throw new Error(
      `Invalid restore mode '${mode}'. Expected: all, db_only, files_only.`,
    );
  }

  const zip = new StreamZip.async({ file: zipPath });
  let anyStagedDb = false;
  const restoredItems = [];

  try {
    const manifestEntry = await zip.entry('manifest.json');
    if (!manifestEntry) {
      throw new Error(
        'Invalid panel backup archive: manifest.json is missing.',
      );
    }
    const manifestBuf = await zip.entryData(manifestEntry);
    const manifest = JSON.parse(manifestBuf.toString('utf8'));
    const expectedHashes =
      manifest && typeof manifest.sha256 === 'object' && manifest.sha256
        ? manifest.sha256
        : {};

    const entries = await zip.entries();

    // Verify SHA-256 checksums recorded in manifest before overwriting local files
    for (const [entryName, expectedHex] of Object.entries(expectedHashes)) {
      if (typeof expectedHex !== 'string' || !expectedHex) continue;
      if (!entries[entryName]) continue;
      const data = await zip.entryData(entryName);
      const actualHex = createHash('sha256').update(data).digest('hex');
      if (actualHex !== expectedHex) {
        throw new Error(
          `Checksum mismatch for '${entryName}' (expected ${expectedHex}, got ${actualHex}).`,
        );
      }
    }

    for (const file of Object.values(entries)) {
      if (file.name === 'manifest.json' || file.isDirectory) continue;

      const pathStr = file.name.replace(/\\/g, '/');
      const topSection = pathStr.split('/')[0];
      const isDb = topSection === 'database';

      if (mode === 'db_only' && !isDb) continue;
      if (mode === 'files_only' && isDb) continue;

      if (pathStr === 'env/.env' || pathStr === '.env') {
        if (!restoreEnv) continue;
        const envText = (await zip.entryData(file)).toString('utf8');
        syncRestoredSecretsFile(envText);
        try {
          mkdirSync(dirname(envFilePath), { recursive: true });
          writeFileSync(envFilePath, envText, {
            encoding: 'utf8',
            mode: 0o600,
          });
          restoredItems.push('.env');
        } catch (err) {
          if (err?.code !== 'EACCES' && err?.code !== 'EROFS') throw err;
          restoredItems.push('panel-secrets.json (read-only .env)');
        }
        continue;
      }

      if (isDb) {
        const dbName = basename(pathStr);
        if (
          dbName !== 'fcc_database.sqlite' &&
          dbName !== 'fcc_metrics.sqlite'
        ) {
          continue;
        }
        mkdirSync(dbDir, { recursive: true });
        const tmpDb = join(dbDir, `${dbName}.cli-tmp-${process.pid}`);
        await zip.extract(file.name, tmpDb);
        const res = installRestoredDbFile(tmpDb, join(dbDir, dbName));
        if (res.staged) anyStagedDb = true;
        restoredItems.push(res.staged ? `${dbName} (staged .restore)` : dbName);
        continue;
      }

      let destPath = null;
      if (pathStr.startsWith('security/tls/') || pathStr.startsWith('tls/')) {
        destPath = safeJoin(
          tlsDir,
          pathStr.replace(/^(security\/tls|tls)\//, ''),
        );
      } else if (
        pathStr.startsWith('storage/map_presets/') ||
        pathStr.startsWith('map_presets/')
      ) {
        destPath = safeJoin(
          mapPresetsDir,
          pathStr.replace(/^(storage\/map_presets|map_presets)\//, ''),
        );
      } else if (
        pathStr.startsWith('storage/commands/') ||
        pathStr.startsWith('commands/')
      ) {
        destPath = safeJoin(
          commandsDir,
          pathStr.replace(/^(storage\/commands|commands)\//, ''),
        );
      } else if (
        pathStr.startsWith('logs/instances/') ||
        pathStr.startsWith('instance_logs/')
      ) {
        destPath = safeJoin(
          instanceLogsDir,
          pathStr.replace(/^(logs\/instances|instance_logs)\//, ''),
        );
      }

      if (!destPath) continue;
      mkdirSync(dirname(destPath), { recursive: true });
      await zip.extract(file.name, destPath);
      restoredItems.push(pathStr);
    }
  } finally {
    await zip.close().catch(() => undefined);
  }

  console.log(`\nRestored from ${basename(zipPath)} (mode=${mode}):`);
  if (restoredItems.length === 0) {
    console.log('  (no matching sections to restore)');
  } else {
    console.log(
      `  ${restoredItems.length} item(s): ${restoredItems.slice(0, 8).join(', ')}${restoredItems.length > 8 ? '…' : ''}`,
    );
  }
  if (anyStagedDb) {
    console.log(
      '\nNOTE: Database files are currently in use by a running panel and were staged as *.restore.',
    );
    console.log(
      'Restart the FCC panel/service now to apply the restored database.',
    );
  } else {
    console.log(
      '\nIf the FCC panel is running, restart it so in-memory caches reload the restored data.',
    );
  }
}

async function deleteBackup(zipPath) {
  const filename = basename(zipPath);
  unlinkSync(zipPath);
  const map = readPinnedMap();
  if (filename in map) {
    delete map[filename];
    writePinnedMap(map);
  }
  console.log(`Deleted backup: ${filename}`);
}

function parseFlags(args) {
  const positional = [];
  const flags = {
    metrics: false,
    logs: false,
    restoreEnv: false,
    yes: false,
    mode: 'all',
  };
  for (const arg of args) {
    if (arg === '--metrics') flags.metrics = true;
    else if (arg === '--logs') flags.logs = true;
    else if (arg === '--restore-env') flags.restoreEnv = true;
    else if (arg === '-y' || arg === '--yes') flags.yes = true;
    else if (arg.startsWith('--mode='))
      flags.mode = arg.slice('--mode='.length).trim();
    else positional.push(arg);
  }
  return { positional, flags };
}

async function runInteractiveMenu() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      console.log('\n================================================');
      console.log('  Factorio Control Center - Panel Backup CLI');
      console.log(`  Data: ${dataDir}`);
      console.log('================================================');
      console.log('  1. List panel backups');
      console.log('  2. Create panel backup');
      console.log('  3. Restore from panel backup');
      console.log('  4. Delete panel backup');
      console.log('  0. Back / Exit\n');

      const choice = (await rl.question('Choose [0-4]: ')).trim();
      if (choice === '0' || choice.toLowerCase() === 'q') break;

      if (choice === '1') {
        await printList();
      } else if (choice === '2') {
        const incMet = (
          await rl.question(
            'Include metrics database (fcc_metrics.sqlite)? [y/N]: ',
          )
        )
          .trim()
          .toLowerCase();
        const incLogs = (
          await rl.question(
            'Include server console logs (data/logs/instances)? [y/N]: ',
          )
        )
          .trim()
          .toLowerCase();
        await createBackup({
          includeMetrics: incMet === 'y' || incMet === 'yes',
          includeLogs: incLogs === 'y' || incLogs === 'yes',
        });
      } else if (choice === '3') {
        await printList();
        const target = (
          await rl.question(
            '\nEnter backup number, filename, or path to .zip (empty to cancel): ',
          )
        ).trim();
        if (!target) continue;

        let zipPath;
        try {
          zipPath = await resolveBackupTarget(target);
        } catch (err) {
          console.error(
            `ERROR: ${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }

        console.log('\nRestore mode:');
        console.log('  1. All (database + files)');
        console.log('  2. Database only');
        console.log('  3. Files only');
        const mChoice = (await rl.question('Mode [1-3] (default 1): ')).trim();
        const mode =
          mChoice === '2' ? 'db_only' : mChoice === '3' ? 'files_only' : 'all';

        let restoreEnv = false;
        if (mode !== 'db_only') {
          const envAns = (
            await rl.question('Overwrite .env (API_TOKEN, APP_SECRET)? [y/N]: ')
          )
            .trim()
            .toLowerCase();
          restoreEnv = envAns === 'y' || envAns === 'yes';
        }

        const confirm = (
          await rl.question(
            `Type YES to restore '${basename(zipPath)}' (mode=${mode}, restoreEnv=${restoreEnv}): `,
          )
        ).trim();
        if (confirm !== 'YES') {
          console.log('Restore cancelled.');
          continue;
        }

        await restoreBackup(zipPath, { mode, restoreEnv });
      } else if (choice === '4') {
        const items = await printList();
        if (items.length === 0) continue;
        const target = (
          await rl.question(
            '\nEnter backup number or filename to delete (empty to cancel): ',
          )
        ).trim();
        if (!target) continue;

        let zipPath;
        try {
          zipPath = await resolveBackupTarget(target);
        } catch (err) {
          console.error(
            `ERROR: ${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }

        const pinnedMap = readPinnedMap();
        const bname = basename(zipPath);
        if (pinnedMap[bname]) {
          console.log(
            `WARNING: '${bname}' is PINNED (${pinnedMap[bname].note || 'no note'}).`,
          );
        }
        const ans = (await rl.question(`Delete '${bname}'? [y/N]: `))
          .trim()
          .toLowerCase();
        if (ans === 'y' || ans === 'yes') {
          await deleteBackup(zipPath);
        } else {
          console.log('Cancelled.');
        }
      }
    }
  } finally {
    rl.close();
  }
}

function printUsage() {
  console.log(`Usage:
  node scripts/fcc-backup.mjs                                   Interactive menu
  node scripts/fcc-backup.mjs list                              List backups in data/backups
  node scripts/fcc-backup.mjs create [--metrics] [--logs]       Create panel backup
  node scripts/fcc-backup.mjs restore <id|file|path> [options]  Restore panel backup
      --mode=all|db_only|files_only   Sections to restore (default: all)
      --restore-env                   Also overwrite .env (default: off)
      -y, --yes                       Skip confirmation prompt
  node scripts/fcc-backup.mjs delete <id|file> [-y]             Delete panel backup`);
}

async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0) {
    await runInteractiveMenu();
    return;
  }

  const cmd = rawArgs[0];
  const { positional, flags } = parseFlags(rawArgs.slice(1));

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printUsage();
    return;
  }

  if (cmd === 'list') {
    await printList();
    return;
  }

  if (cmd === 'create') {
    await createBackup({
      includeMetrics: flags.metrics,
      includeLogs: flags.logs,
    });
    return;
  }

  if (cmd === 'restore') {
    const target = positional[0];
    if (!target) {
      console.error('ERROR: Missing backup index, filename, or path.');
      printUsage();
      process.exit(1);
    }
    const zipPath = await resolveBackupTarget(target);
    if (!flags.yes) {
      const rl = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        const confirm = (
          await rl.question(
            `Type YES to restore '${basename(zipPath)}' (mode=${flags.mode}, restoreEnv=${flags.restoreEnv}): `,
          )
        ).trim();
        if (confirm !== 'YES') {
          console.log('Restore cancelled.');
          return;
        }
      } finally {
        rl.close();
      }
    }
    await restoreBackup(zipPath, {
      mode: flags.mode,
      restoreEnv: flags.restoreEnv,
    });
    return;
  }

  if (cmd === 'delete') {
    const target = positional[0];
    if (!target) {
      console.error('ERROR: Missing backup index or filename.');
      printUsage();
      process.exit(1);
    }
    const zipPath = await resolveBackupTarget(target);
    if (!flags.yes) {
      const rl = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        const ans = (
          await rl.question(`Delete '${basename(zipPath)}'? [y/N]: `)
        )
          .trim()
          .toLowerCase();
        if (ans !== 'y' && ans !== 'yes') {
          console.log('Cancelled.');
          return;
        }
      } finally {
        rl.close();
      }
    }
    await deleteBackup(zipPath);
    return;
  }

  console.error(`ERROR: Unknown command '${cmd}'.`);
  printUsage();
  process.exit(1);
}

main().catch((err) => {
  console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
