import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  createWriteStream,
  readFileSync,
} from 'fs';
import { join, basename, dirname } from 'path';
import { createHash } from 'crypto';
import { PathsService } from '../config/paths.service';
import { isDockerContainer } from '../common/docker.util';
import { safeJoin } from '../ops/ops-utils';
import { APP_VERSION } from '../constants/fcc.constants';
import StreamZip from 'node-stream-zip';

import type { BackupCloudReplicaSummaryDto } from '../cloud-backup/cloud-backup.types';
import { createZipArchive } from '../common/zip-archiver.util';

export interface BackupOptions {
  includeMetrics?: boolean;
  includeLogs?: boolean;
  type?: 'manual' | 'auto' | 'uploaded';
  skipPruneHook?: boolean;
  storageTargetIds?: string[];
}

export interface BackupEntry {
  id: string;
  filename: string;
  createdAt: string;
  sizeBytes: number;
  sections: string[];
  fccVersion: string;
  type: 'manual' | 'auto' | 'uploaded';
  pinned?: boolean;
  pinNote?: string;
  hasLocalFiles?: boolean;
  cloudReplicas?: BackupCloudReplicaSummaryDto[];
}

interface PinnedPanelEntry {
  note: string;
  pinnedAt: string;
}

export interface BackupManifest {
  fccVersion: string;
  createdAt: string;
  type?: 'manual' | 'auto' | 'uploaded';
  sections: string[];
  sha256: Record<string, string>;
}

export interface RestoreOptions {
  mode?: 'all' | 'db_only' | 'files_only';
  /** Overwrite the panel `.env` (API_TOKEN, APP_SECRET). Off unless explicitly requested. */
  restoreEnv?: boolean;
}

function extractDotenvKey(content: string, key: string): string {
  const match = new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, 'm').exec(content);
  if (!match) return '';
  return match[1]
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim();
}

@Injectable()
export class BackupService {
  private readonly log = new Logger(BackupService.name);
  private creating = false;
  private pruneHook: (() => Promise<void>) | null = null;

  constructor(
    private readonly paths: PathsService,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
    @Optional()
    @InjectDataSource('metricsConnection')
    private readonly metricsDataSource?: DataSource,
  ) {}

  get isCreating(): boolean {
    return this.creating;
  }

  registerPruneHook(fn: () => Promise<void>): void {
    this.pruneHook = fn;
  }

  private resolveCommandsDir(): string {
    if (this.paths.commandsDir) return this.paths.commandsDir;
    if (this.paths.storageDir) return join(this.paths.storageDir, 'commands');
    return '';
  }

  private resolveSecurityDir(): string {
    if (this.paths.securityDir) return this.paths.securityDir;
    if (this.paths.tlsDir) return dirname(this.paths.tlsDir);
    return '';
  }

  private syncRestoredSecretsToVolume(envContent: string): void {
    const securityDir = this.resolveSecurityDir();
    if (!securityDir) return;
    const secretsPath = join(securityDir, 'panel-secrets.json');
    if (!existsSync(secretsPath) && !isDockerContainer()) return;

    const apiToken = extractDotenvKey(envContent, 'API_TOKEN');
    const appSecret = extractDotenvKey(envContent, 'APP_SECRET');
    const payload: Record<string, string> = {};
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
      /* best-effort volume sync */
    }
  }

  private pinnedFilePath(): string {
    return join(this.paths.backupsDir, 'pinned.json');
  }

  private readPinnedMap(): Record<string, PinnedPanelEntry> {
    const p = this.pinnedFilePath();
    if (!existsSync(p)) return {};
    try {
      const raw = JSON.parse(readFileSync(p, 'utf-8')) as unknown;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const out: Record<string, PinnedPanelEntry> = {};
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (v && typeof v === 'object') {
          const rec = v as Record<string, unknown>;
          out[k] = {
            note: typeof rec.note === 'string' ? rec.note : '',
            pinnedAt: typeof rec.pinnedAt === 'string' ? rec.pinnedAt : '',
          };
        } else if (v === true) {
          out[k] = { note: '', pinnedAt: '' };
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private writePinnedMap(map: Record<string, PinnedPanelEntry>): void {
    const dir = this.paths.backupsDir;
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const p = this.pinnedFilePath();
    const tmp = `${p}.tmp`;
    writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n', 'utf-8');
    renameSync(tmp, p);
  }

  setPin(
    id: string,
    pinned: boolean,
    pinNote?: string,
  ): { pinned: boolean; pinNote: string } {
    this.getBackupPath(id);
    const map = this.readPinnedMap();
    const cleanNote = pinned ? (pinNote ?? '').trim().slice(0, 200) : '';
    if (pinned) {
      map[id] = {
        note: cleanNote,
        pinnedAt: map[id]?.pinnedAt || new Date().toISOString(),
      };
    } else {
      delete map[id];
    }
    this.writePinnedMap(map);
    return { pinned, pinNote: cleanNote };
  }

  async createBackup(opts: BackupOptions = {}): Promise<BackupEntry> {
    if (this.creating) throw new BadRequestException('backup_already_running');
    this.creating = true;

    if (this.dataSource?.isInitialized) {
      try {
        await this.dataSource.query('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {
        /* ignore checkpoint error */
      }
    }
    if (opts.includeMetrics && this.metricsDataSource?.isInitialized) {
      try {
        await this.metricsDataSource.query('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {
        /* ignore checkpoint error */
      }
    }

    const backupType: 'manual' | 'auto' =
      opts.type === 'auto' ? 'auto' : 'manual';
    const ts =
      new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + 'Z';
    const filename = `fcc-backup-${backupType}-${ts}.zip`;
    const destPath = join(this.paths.backupsDir, filename);
    const tmpPath = destPath + '.tmp';
    const sections: string[] = [];
    const sha256: Record<string, string> = {};
    const commandsDir = this.resolveCommandsDir();

    try {
      await new Promise<void>((resolve, reject) => {
        const output = createWriteStream(tmpPath);
        const archive = createZipArchive({ zlib: { level: 6 } });

        output.on('close', resolve);
        output.on('error', reject);
        archive.on('error', reject);
        archive.pipe(output);

        // .env
        const envPath = this.paths.envFilePath;
        if (existsSync(envPath)) {
          archive.file(envPath, { name: 'env/.env' });
          sections.push('env');
          sha256['env/.env'] = this.hashFile(envPath);
        }

        // Main DB
        const dbPath = this.paths.databasePath;
        if (existsSync(dbPath)) {
          archive.file(dbPath, { name: 'database/fcc_database.sqlite' });
          sections.push('database');
          sha256['database/fcc_database.sqlite'] = this.hashFile(dbPath);
        }

        // Metrics DB (optional)
        if (opts.includeMetrics) {
          const metPath = this.paths.metricsDatabasePath;
          if (existsSync(metPath)) {
            archive.file(metPath, { name: 'database/fcc_metrics.sqlite' });
            if (!sections.includes('metrics')) sections.push('metrics');
            sha256['database/fcc_metrics.sqlite'] = this.hashFile(metPath);
          }
        }

        const hasFiles = (dirPath: string): boolean => {
          if (!dirPath || !existsSync(dirPath)) return false;
          try {
            return readdirSync(dirPath).length > 0;
          } catch {
            return false;
          }
        };

        // Security / TLS (only if not empty)
        if (hasFiles(this.paths.tlsDir)) {
          archive.directory(this.paths.tlsDir, 'security/tls');
          sections.push('tls');
        }

        // Storage: Map presets (only if not empty)
        if (hasFiles(this.paths.mapPresetsDir)) {
          archive.directory(this.paths.mapPresetsDir, 'storage/map_presets');
          sections.push('map_presets');
        }

        // Storage: Custom RCON commands catalog (only if not empty)
        if (hasFiles(commandsDir)) {
          archive.directory(commandsDir, 'storage/commands');
          sections.push('commands');
        }

        // Logs: Instance logs (optional, only if not empty)
        if (opts.includeLogs && hasFiles(this.paths.instanceLogsDir)) {
          archive.directory(this.paths.instanceLogsDir, 'logs/instances');
          sections.push('instance_logs');
        }

        // Manifest
        const manifest: BackupManifest = {
          fccVersion: APP_VERSION,
          createdAt: new Date().toISOString(),
          type: backupType,
          sections,
          sha256,
        };
        archive.append(JSON.stringify(manifest, null, 2), {
          name: 'manifest.json',
        });

        void archive.finalize();
      });

      renameSync(tmpPath, destPath);
      const stat = statSync(destPath);
      const manifest = await this.readManifest(destPath);
      this.log.log(
        `Backup created: ${filename} (${stat.size} bytes, type=${backupType})`,
      );

      const entry: BackupEntry = {
        id: filename,
        filename,
        createdAt: manifest?.createdAt ?? new Date().toISOString(),
        sizeBytes: stat.size,
        sections: manifest?.sections ?? sections,
        fccVersion: manifest?.fccVersion ?? APP_VERSION,
        type: manifest?.type ?? backupType,
      };
      this.creating = false;
      if (this.pruneHook && !opts.skipPruneHook) {
        await this.pruneHook().catch(() => undefined);
      }
      return entry;
    } catch (err: unknown) {
      if (existsSync(tmpPath)) {
        try {
          unlinkSync(tmpPath);
        } catch {
          /* */
        }
      }
      this.log.error('Backup creation failed', err);
      throw err;
    } finally {
      this.creating = false;
    }
  }

  async listBackups(): Promise<BackupEntry[]> {
    const dir = this.paths.backupsDir;
    if (!existsSync(dir)) return [];
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.zip') && f.startsWith('fcc-backup-'))
      .sort()
      .reverse();
    const pinnedMap = this.readPinnedMap();

    const entries: BackupEntry[] = [];
    for (const filename of files) {
      const fullPath = join(dir, filename);
      let sizeBytes = 0;
      let createdAt = '';
      try {
        const s = statSync(fullPath);
        sizeBytes = s.size;
        createdAt = s.mtime.toISOString();
      } catch {
        /* */
      }

      let sections: string[] = [];
      let fccVersion = '';
      let manifest: BackupManifest | null = null;
      let actualFiles: string[] = [];

      // Inspect manifest and archive entries in a single StreamZip open
      try {
        const zip = new StreamZip.async({ file: fullPath });
        try {
          const allEntries = await zip.entries();
          actualFiles = Object.values(allEntries)
            .filter((f) => !f.isDirectory)
            .map((f) => String(f.name).replace(/\\/g, '/'));

          const manifestEntry = allEntries['manifest.json'];
          if (manifestEntry) {
            const buf = await zip.entryData(manifestEntry);
            manifest = JSON.parse(buf.toString('utf-8')) as BackupManifest;
          }
        } finally {
          await zip.close().catch(() => undefined);
        }

        if (manifest) {
          if (Array.isArray(manifest.sections)) {
            sections = [...manifest.sections];
          }
          fccVersion = manifest.fccVersion || '';
          if (manifest.createdAt) createdAt = manifest.createdAt;
        }

        if (!sections.length) {
          if (
            actualFiles.some((p: string) => p.includes('fcc_database.sqlite'))
          )
            sections.push('database');
          if (actualFiles.some((p: string) => p.includes('fcc_metrics.sqlite')))
            sections.push('metrics');
          if (
            actualFiles.some(
              (p: string) =>
                p.startsWith('logs/instances') || p.startsWith('instance_logs'),
            )
          )
            sections.push('instance_logs');
          if (actualFiles.some((p: string) => p.includes('map_presets/')))
            sections.push('map_presets');
          if (
            actualFiles.some(
              (p: string) =>
                p.startsWith('storage/commands/') || p.startsWith('commands/'),
            )
          )
            sections.push('commands');
          if (actualFiles.some((p: string) => p.includes('.env')))
            sections.push('env');
        }

        const hasTlsFiles = actualFiles.some(
          (p: string) => p.startsWith('security/tls/') || p.startsWith('tls/'),
        );
        if (!hasTlsFiles) {
          sections = sections.filter((s) => s !== 'tls');
        } else if (!sections.includes('tls')) {
          sections.push('tls');
        }
      } catch {
        /* */
      }

      let type: 'manual' | 'auto' | 'uploaded' = 'manual';
      if (filename.includes('-uploaded-')) {
        type = 'uploaded';
      } else if (filename.includes('-auto-')) {
        type = 'auto';
      } else if (filename.includes('-manual-')) {
        type = 'manual';
      } else if (manifest?.type) {
        type = manifest.type;
      }

      const pinMeta = pinnedMap[filename];
      entries.push({
        id: filename,
        filename,
        createdAt,
        sizeBytes,
        sections,
        fccVersion,
        type,
        pinned: Boolean(pinMeta),
        pinNote: pinMeta?.note ?? '',
      });
    }

    // Sort strictly by createdAt date (newest first)
    entries.sort((a, b) => {
      const timeA = new Date(a.createdAt).getTime() || 0;
      const timeB = new Date(b.createdAt).getTime() || 0;
      return timeB - timeA;
    });

    return entries;
  }

  async saveUploadedBackup(file: {
    originalname: string;
    path: string;
  }): Promise<BackupEntry> {
    if (
      !file?.path ||
      !existsSync(file.path) ||
      statSync(file.path).size === 0
    ) {
      throw new BadRequestException('backup_upload_empty');
    }

    const dir = this.paths.backupsDir;
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

    // Validate ZIP and manifest without loading the archive into memory
    let manifest: BackupManifest | null = null;
    let sections: string[] = [];
    const zip = new StreamZip.async({ file: file.path });
    try {
      const manifestEntry = await zip.entry('manifest.json');
      if (!manifestEntry) {
        throw new BadRequestException('backup_invalid_manifest');
      }
      const rawText = (await zip.entryData(manifestEntry)).toString('utf-8');
      manifest = JSON.parse(rawText) as BackupManifest;
      if (manifest && Array.isArray(manifest.sections)) {
        sections = [...manifest.sections];
      }
    } catch (e: unknown) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException('backup_invalid_zip');
    } finally {
      await zip.close().catch(() => undefined);
    }

    // Determine target filename with uploaded prefix
    const cleanOrig = basename(file.originalname).replace(
      /[^a-zA-Z0-9_.-]/g,
      '',
    );
    let ts = '';
    const match = cleanOrig.match(/\d{4}-\d{2}-\d{2}T[\d-]+Z?/i);
    if (match) {
      ts = match[0];
    } else if (manifest?.createdAt) {
      ts =
        new Date(manifest.createdAt)
          .toISOString()
          .replace(/[:.]/g, '-')
          .slice(0, 19) + 'Z';
    } else {
      ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + 'Z';
    }

    let filename = `fcc-backup-uploaded-${ts}.zip`;
    if (existsSync(join(dir, filename))) {
      const nowTs =
        new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + 'Z';
      filename = `fcc-backup-uploaded-${nowTs}.zip`;
    }

    const destPath = join(dir, filename);
    copyFileSync(file.path, destPath);
    const stat = statSync(destPath);
    this.log.log(`Uploaded backup saved: ${filename} (${stat.size} bytes)`);

    const entry: BackupEntry = {
      id: filename,
      filename,
      createdAt: manifest?.createdAt ?? new Date().toISOString(),
      sizeBytes: stat.size,
      sections,
      fccVersion: manifest?.fccVersion ?? APP_VERSION,
      type: 'uploaded',
    };
    if (this.pruneHook) {
      await this.pruneHook().catch(() => undefined);
    }
    return entry;
  }

  hasLocalBackup(id: string): boolean {
    this.validateId(id);
    return existsSync(join(this.paths.backupsDir, id));
  }

  getBackupPath(id: string): string {
    this.validateId(id);
    const p = join(this.paths.backupsDir, id);
    if (!existsSync(p)) throw new NotFoundException('backup_not_found');
    return p;
  }

  deleteBackup(id: string): void {
    const p = this.getBackupPath(id);
    unlinkSync(p);
    const map = this.readPinnedMap();
    if (id in map) {
      delete map[id];
      this.writePinnedMap(map);
    }
    this.log.log(`Backup deleted: ${id}`);
  }

  async pruneOldBackups(maxCount: number): Promise<void> {
    if (maxCount <= 0) return;
    const dir = this.paths.backupsDir;
    if (!existsSync(dir)) return;

    // Prune unpinned backups; pinned backups are preserved indefinitely
    const allBackups = await this.listBackups();
    const candidates = allBackups
      .filter((b) => !b.pinned)
      .sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      ); // oldest first

    while (candidates.length > maxCount) {
      const old = candidates.shift()!;
      try {
        unlinkSync(join(dir, old.filename));
        this.log.log(`Pruned old auto-backup: ${old.filename}`);
      } catch {
        /* */
      }
    }
  }

  async restoreBackup(id: string, opts: RestoreOptions = {}): Promise<void> {
    const zipPath = this.getBackupPath(id);
    const mode = opts.mode ?? 'all';
    const commandsDir = this.resolveCommandsDir();
    this.log.warn(`Starting restore from ${id}, mode=${mode}`);

    const zip = new StreamZip.async({ file: zipPath });
    try {
      const manifestEntry = await zip.entry('manifest.json');
      if (!manifestEntry) {
        throw new BadRequestException('backup_invalid_manifest');
      }

      const manifestRaw = (await zip.entryData(manifestEntry)).toString(
        'utf-8',
      );
      const manifest = JSON.parse(manifestRaw) as Partial<BackupManifest>;
      const entries = await zip.entries();

      // Verify SHA-256 checksums recorded in manifest before overwriting files
      if (manifest.sha256 && typeof manifest.sha256 === 'object') {
        for (const [entryName, expectedHex] of Object.entries(
          manifest.sha256,
        )) {
          if (typeof expectedHex !== 'string' || !expectedHex) continue;
          if (!entries[entryName]) continue;
          const data = await zip.entryData(entryName);
          const actualHex = createHash('sha256').update(data).digest('hex');
          if (actualHex !== expectedHex) {
            throw new BadRequestException('backup_checksum_mismatch');
          }
        }
      }

      for (const file of Object.values(entries)) {
        if (file.name === 'manifest.json') continue;
        if (file.isDirectory) continue;

        const pathStr = file.name.replace(/\\/g, '/');
        const topSection = pathStr.split('/')[0];
        const isDb = topSection === 'database';

        if (mode === 'db_only' && !isDb) continue;
        if (mode === 'files_only' && isDb) continue;

        if (pathStr === 'env/.env' || pathStr === '.env') {
          if (!opts.restoreEnv) continue;
          const envText = (await zip.entryData(file)).toString('utf-8');
          this.syncRestoredSecretsToVolume(envText);
          try {
            const envDir = dirname(this.paths.envFilePath);
            if (!existsSync(envDir)) mkdirSync(envDir, { recursive: true });
            writeFileSync(this.paths.envFilePath, envText, {
              encoding: 'utf-8',
              mode: 0o600,
            });
          } catch (err: unknown) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code !== 'EACCES' && code !== 'EROFS') throw err;
            this.log.warn(
              'Root .env is read-only; synced restored tokens to data/security/panel-secrets.json.',
            );
          }
          continue;
        }

        let destPath: string;
        if (isDb) {
          const dbName = basename(pathStr);
          if (
            dbName !== 'fcc_database.sqlite' &&
            dbName !== 'fcc_metrics.sqlite'
          ) {
            continue;
          }
          destPath = join(this.paths.dbDir, dbName + '.restore');
        } else if (
          pathStr.startsWith('security/tls/') ||
          pathStr.startsWith('tls/')
        ) {
          const safe = safeJoin(
            this.paths.tlsDir,
            pathStr.replace(/^(security\/tls|tls)\//, ''),
          );
          if (!safe) throw new BadRequestException('backup_unsafe_entry');
          destPath = safe;
        } else if (
          pathStr.startsWith('storage/map_presets/') ||
          pathStr.startsWith('map_presets/')
        ) {
          const safe = safeJoin(
            this.paths.mapPresetsDir,
            pathStr.replace(/^(storage\/map_presets|map_presets)\//, ''),
          );
          if (!safe) throw new BadRequestException('backup_unsafe_entry');
          destPath = safe;
        } else if (
          commandsDir &&
          (pathStr.startsWith('storage/commands/') ||
            pathStr.startsWith('commands/'))
        ) {
          const safe = safeJoin(
            commandsDir,
            pathStr.replace(/^(storage\/commands|commands)\//, ''),
          );
          if (!safe) throw new BadRequestException('backup_unsafe_entry');
          destPath = safe;
        } else if (
          pathStr.startsWith('logs/instances/') ||
          pathStr.startsWith('instance_logs/')
        ) {
          const safe = safeJoin(
            this.paths.instanceLogsDir,
            pathStr.replace(/^(logs\/instances|instance_logs)\//, ''),
          );
          if (!safe) throw new BadRequestException('backup_unsafe_entry');
          destPath = safe;
        } else {
          continue;
        }

        const dir = dirname(destPath);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        await zip.extract(file.name, destPath);
      }
    } finally {
      await zip.close().catch(() => undefined);
    }
    this.log.warn(`Restore complete from ${id}. Panel will exit to restart.`);
  }

  private hashFile(filePath: string): string {
    try {
      const hash = createHash('sha256');
      hash.update(readFileSync(filePath));
      return hash.digest('hex');
    } catch {
      return '';
    }
  }

  private async readManifest(zipPath: string): Promise<BackupManifest | null> {
    const zip = new StreamZip.async({ file: zipPath });
    try {
      const entry = await zip.entry('manifest.json');
      if (!entry) return null;
      const buf = await zip.entryData(entry);
      return JSON.parse(buf.toString('utf-8')) as BackupManifest;
    } catch {
      return null;
    } finally {
      await zip.close().catch(() => undefined);
    }
  }

  private validateId(id: string): void {
    if (!/^fcc-backup-[\w\-.]+\.zip$/.test(id))
      throw new BadRequestException('backup_invalid_id');
  }
}
