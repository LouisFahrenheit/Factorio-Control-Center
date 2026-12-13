import { createHash, randomBytes } from 'crypto';
import {
  createWriteStream,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createZipArchive } from '../../common/zip-archiver.util';

export interface ModsArchiveFile {
  /** Absolute path of the file on disk. */
  abs: string;
  /** Entry name inside the archive. */
  name: string;
}

interface CacheEntry {
  signature: string;
  path: string;
  lastUsed: number;
}

const MAX_CACHED_ARCHIVES = 8;

/**
 * Keeps one ready-to-download mods archive per (instance, options) key and
 * rebuilds it only when the included files change (name, size, mtime).
 * Archives are streamed to disk without recompression (mod zips are already
 * compressed) so the event loop is not blocked, and concurrent requests for the
 * same key share a single build.
 */
export class ModsArchiveCache {
  private readonly dir = join(tmpdir(), 'fcc-mods-archives');
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<string>>();

  constructor() {
    // Archives from a previous process are untracked; start from a clean dir.
    try {
      for (const f of readdirSync(this.dir)) {
        rmSync(join(this.dir, f), { force: true });
      }
    } catch {
      /* directory does not exist yet */
    }
  }

  /** Returns the path of an up-to-date archive for `files`, building it if needed. */
  async get(key: string, files: ModsArchiveFile[]): Promise<string> {
    const signature = this.signature(files);
    const cached = this.entries.get(key);
    if (cached && cached.signature === signature) {
      cached.lastUsed = Date.now();
      return cached.path;
    }

    const pendingKey = `${key}|${signature}`;
    const pending = this.inflight.get(pendingKey);
    if (pending) return pending;

    const build = this.build(key, signature, files).finally(() => {
      this.inflight.delete(pendingKey);
    });
    this.inflight.set(pendingKey, build);
    return build;
  }

  private signature(files: ModsArchiveFile[]): string {
    const hash = createHash('sha1');
    for (const f of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
      const st = statSync(f.abs);
      hash.update(`${f.name}|${st.size}|${st.mtimeMs}\n`);
    }
    return hash.digest('hex');
  }

  private async build(
    key: string,
    signature: string,
    files: ModsArchiveFile[],
  ): Promise<string> {
    mkdirSync(this.dir, { recursive: true });
    const id = randomBytes(8).toString('hex');
    const finalPath = join(this.dir, `${id}.zip`);
    const partPath = `${finalPath}.part`;
    try {
      await this.writeZip(partPath, files);
      renameSync(partPath, finalPath);
    } catch (e) {
      rmSync(partPath, { force: true });
      throw e;
    }

    const previous = this.entries.get(key);
    this.entries.set(key, { signature, path: finalPath, lastUsed: Date.now() });
    // A download of the previous file may still be running; on platforms that
    // refuse to delete open files the unlink is simply skipped.
    if (previous) this.remove(previous.path);
    this.evictOverflow();
    return finalPath;
  }

  private writeZip(target: string, files: ModsArchiveFile[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const output = createWriteStream(target);
      const archive = createZipArchive({ store: true });
      output.on('close', () => resolve());
      output.on('error', (err) => reject(err));
      archive.on('error', (err) =>
        reject(err instanceof Error ? err : new Error(String(err))),
      );
      archive.pipe(output);
      for (const f of files) archive.file(f.abs, { name: f.name });
      void Promise.resolve(archive.finalize()).catch(reject);
    });
  }

  private evictOverflow(): void {
    if (this.entries.size <= MAX_CACHED_ARCHIVES) return;
    const oldest = [...this.entries.entries()].sort(
      (a, b) => a[1].lastUsed - b[1].lastUsed,
    )[0];
    if (!oldest) return;
    this.entries.delete(oldest[0]);
    this.remove(oldest[1].path);
  }

  private remove(path: string): void {
    try {
      rmSync(path, { force: true });
    } catch {
      /* file still in use */
    }
  }
}
