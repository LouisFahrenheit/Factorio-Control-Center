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
import { safeJoin } from '../ops/ops-utils';
import { APP_VERSION } from '../constants/fcc.constants';
import StreamZip from 'node-stream-zip';

import * as _archiver from 'archiver';

interface ArchiverInstance {
  on(event: string, listener: (...args: unknown[]) => void): this;
  pipe(destination: NodeJS.WritableStream): this;
  file(source: string, data: { name: string }): this;
  directory(dirPath: string, destPath: string): this;
  append(source: string | Buffer, data: { name: string }): this;
  finalize(): Promise<void> | void;
}

type ArchiverFactoryFn = (
  format: string,
  options?: Record<string, unknown>,
) => ArchiverInstance;

type ArchiverZipCtor = new (
  options?: Record<string, unknown>,
) => ArchiverInstance;

interface ArchiverModuleShape {
  ZipArchive?: ArchiverZipCtor;
  create?: ArchiverFactoryFn;
  default?: ArchiverFactoryFn;
}

const archiver: unknown = _archiver;

function createZipArchive(
  options: Record<string, unknown> = {},
): ArchiverInstance {
  if (typeof archiver === 'function') {
    return (archiver as ArchiverFactoryFn)('zip', options);
  }
  const mod = archiver as ArchiverModuleShape;
  if (mod && mod.ZipArchive) {
    return new mod.ZipArchive(options);
  }
  if (mod && typeof mod.create === 'function') {
    return mod.create('zip', options);
  }
  if (mod && typeof mod.default === 'function') {
    return mod.default('zip', options);
  }
  throw new Error('Failed to instantiate archiver');
}

export interface BackupOptions {
  includeMetrics?: boolean;
  includeLogs?: boolean;
  type?: 'manual' | 'auto' | 'uploaded';
  skipPruneHook?: boolean;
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

    try {
      await new Promise<void>((resolve, reject) => {
        const output = createWriteStream(tmpPath);
        const archive = createZipArchive({ zlib: { level: 6 } });

        output.on('close', resolve);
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
          }
        }

        const hasFiles = (dirPath: string): boolean => {
          if (!existsSync(dirPath)) return false;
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
    } catch (err) {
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

      const manifest = await this.readManifest(fullPath);
      if (manifest) {
        if (Array.isArray(manifest.sections)) sections = [...manifest.sections];
        fccVersion = manifest.fccVersion || '';
        if (manifest.createdAt) createdAt = manifest.createdAt;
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

      // If sections is missing/empty or we need to verify actual files
      try {
        const zip = new StreamZip.async({ file: fullPath });
        let actualFiles: string[] = [];
        try {
          const entries = await zip.entries();
          actualFiles = Object.values(entries)
            .filter((f) => !f.isDirectory)
            .map((f) => String(f.name).replace(/\\/g, '/'));
        } finally {
          await zip.close().catch(() => undefined);
        }

        // If manifest didn't have sections, build them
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
          if (actualFiles.some((p: string) => p.includes('.env')))
            sections.push('env');
        }

        // Only keep 'tls' if there are actual non-directory files inside tls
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
    } catch (e) {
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
    this.log.warn(`Starting restore from ${id}, mode=${mode}`);

    const zip = new StreamZip.async({ file: zipPath });
    try {
      const manifestEntry = await zip.entry('manifest.json');
      if (!manifestEntry)
        throw new BadRequestException('backup_invalid_manifest');

      const entries = await zip.entries();
      for (const file of Object.values(entries)) {
        if (file.name === 'manifest.json') continue;
        if (file.isDirectory) continue;

        const pathStr = file.name.replace(/\\/g, '/');
        const topSection = pathStr.split('/')[0];
        const isDb = topSection === 'database';

        if (mode === 'db_only' && !isDb) continue;
        if (mode === 'files_only' && isDb) continue;

        let destPath: string;
        if (pathStr.startsWith('env/')) {
          if (!opts.restoreEnv) continue;
          destPath = this.paths.envFilePath;
        } else if (isDb) {
          destPath = join(this.paths.dbDir, basename(pathStr) + '.restore');
        } else if (
          pathStr.startsWith('security/tls/') ||
          pathStr.startsWith('tls/')
        ) {
          const safe = safeJoin(
            this.paths.tlsDir,
            pathStr.replace(/^(security\/tls|tls)\//, ''),
          );
          if (!safe) {
            this.log.warn(`Skipped unsafe backup entry: ${pathStr}`);
            continue;
          }
          destPath = safe;
        } else if (
          pathStr.startsWith('storage/map_presets/') ||
          pathStr.startsWith('map_presets/')
        ) {
          const safe = safeJoin(
            this.paths.mapPresetsDir,
            pathStr.replace(/^(storage\/map_presets|map_presets)\//, ''),
          );
          if (!safe) {
            this.log.warn(`Skipped unsafe backup entry: ${pathStr}`);
            continue;
          }
          destPath = safe;
        } else if (
          pathStr.startsWith('logs/instances/') ||
          pathStr.startsWith('instance_logs/')
        ) {
          const safe = safeJoin(
            this.paths.instanceLogsDir,
            pathStr.replace(/^(logs\/instances|instance_logs)\//, ''),
          );
          if (!safe) {
            this.log.warn(`Skipped unsafe backup entry: ${pathStr}`);
            continue;
          }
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
