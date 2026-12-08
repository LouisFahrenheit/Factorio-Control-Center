import AdmZip from 'adm-zip';
import StreamZip from 'node-stream-zip';
import { createHash } from 'crypto';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'fs';
import { dirname, join, resolve, sep } from 'path';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { crc32 } from 'zlib';
import { safeStr, safeTrim } from '../common/trim.util';
import { isValidModSettingsBuffer } from '../ops/factorio-data-codec';
import {
  compareVersions,
  installedModVersions,
  latestVersion,
  readModList,
} from '../ops/ops-utils';
import { PathManager } from '../ops/path-manager';
import type {
  ModVersionLockEntry,
  ServerBackupSection,
} from './server-backup.types';

const BUILTIN_MOD_NAMES = new Set([
  'base',
  'core',
  'elevated-rails',
  'quality',
  'recycler',
  'space-age',
]);

const IDENTITY_SETTINGS_KEYS = [
  'name',
  'description',
  'visibility',
  'username',
  'password',
  'token',
  'service-username',
  'service-token',
  'game_password',
  'admin_password',
] as const;

export interface ArchiveEntryBuffer {
  archivePath: string;
  content: Buffer;
}

export interface CollectedConfigBundle {
  entries: ArchiveEntryBuffer[];
  sectionsPresent: ServerBackupSection[];
  sha256: string | null;
  modLocks: ModVersionLockEntry[];
}

export interface ParsedConfigsArchive {
  files: Map<string, Buffer>;
  fileList: string[];
  modLocks: ModVersionLockEntry[];
}

export interface PruneCandidateInput {
  id: string;
  pinned: boolean;
  sections: ServerBackupSection[];
  totalSizeBytes: number;
  createdAtMs: number;
}

export interface PruneLimits {
  maxCountPerServer: number;
  maxAgeDays: number | null;
  maxTotalSizeMbPerServer: number | null;
  nowMs?: number;
}

export interface RetentionPolicyInput {
  maxCountPerServer: number;
  maxAgeDays: number | null;
  maxTotalSizeMbPerServer: number | null;
}

export function resolveSoftestRetentionLimits(
  policies: readonly RetentionPolicyInput[],
): PruneLimits {
  const hasUnlimitedCount = policies.some((p) => p.maxCountPerServer === 0);
  const maxCountPerServer = hasUnlimitedCount
    ? 0
    : Math.max(...policies.map((p) => Number(p.maxCountPerServer ?? 15)));

  const ageCandidates = policies
    .map((p) => p.maxAgeDays)
    .filter((v): v is number => v !== null && v > 0);
  const maxAgeDays =
    ageCandidates.length === policies.length && ageCandidates.length > 0
      ? Math.max(...ageCandidates)
      : ageCandidates.length > 0 && policies.length === 1
        ? ageCandidates[0]
        : null;

  const sizeCandidates = policies
    .map((p) => p.maxTotalSizeMbPerServer)
    .filter((v): v is number => v !== null && v > 0);
  const maxTotalSizeMbPerServer =
    sizeCandidates.length === policies.length && sizeCandidates.length > 0
      ? Math.max(...sizeCandidates)
      : sizeCandidates.length > 0 && policies.length === 1
        ? sizeCandidates[0]
        : null;

  return { maxCountPerServer, maxAgeDays, maxTotalSizeMbPerServer };
}

export function sanitizeBackupStem(raw: string, fallback = 'backup'): string {
  const clean = safeTrim(raw)
    .replace(/\.zip$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return clean || fallback;
}

export function formatBackupFileTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}_` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

export function stripBackupTimestampPrefix(name: string): string {
  const base = safeTrim(name).replace(/\.zip$/i, '');
  const stripped = base.replace(
    /^\d{8}_\d{6}__(.+?)(?:__[a-f0-9]{8})?$/i,
    '$1',
  );
  return `${stripped || base || 'restored_save'}.zip`;
}

export async function computeSaveZipContentHash(
  zipPath: string,
): Promise<string | null> {
  if (!existsSync(zipPath)) return null;
  const zip = new StreamZip.async({ file: zipPath });
  try {
    const entries = await zip.entries();
    const rawFiles = Object.values(entries)
      .filter((e) => !e.isDirectory)
      .map((e) => ({
        norm: e.name.replace(/\\/g, '/').replace(/^\/+/, ''),
        size: Number(e.size || 0),
        crc: Number(e.crc || 0) >>> 0,
      }));
    if (rawFiles.length === 0) return null;

    const firstSlash = rawFiles[0].norm.indexOf('/');
    const sharedPrefix =
      firstSlash > 0 ? rawFiles[0].norm.slice(0, firstSlash + 1) : '';
    const stripShared =
      sharedPrefix.length > 0 &&
      rawFiles.every((f) => f.norm.startsWith(sharedPrefix));

    const files = rawFiles
      .map((f) => ({
        relName: stripShared ? f.norm.slice(sharedPrefix.length) : f.norm,
        size: f.size,
        crc: f.crc,
      }))
      .sort((a, b) => a.relName.localeCompare(b.relName));

    const hash = createHash('sha256');
    for (const f of files) {
      hash.update(`${f.relName}\0${f.size}\0${f.crc}\n`);
    }
    return `zipcrc:${hash.digest('hex')}`;
  } catch {
    return null;
  } finally {
    await zip.close().catch(() => undefined);
  }
}

export async function streamCopyAndHashFile(
  srcPath: string,
  destTmpPath: string,
): Promise<{ sha256: string; sizeBytes: number }> {
  mkdirSync(dirname(destTmpPath), { recursive: true });
  const hash = createHash('sha256');
  let sizeBytes = 0;

  const hasher = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      sizeBytes += chunk.length;
      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      createReadStream(srcPath),
      hasher,
      createWriteStream(destTmpPath),
    );
    return { sha256: hash.digest('hex'), sizeBytes };
  } catch (err: unknown) {
    if (existsSync(destTmpPath)) {
      try {
        unlinkSync(destTmpPath);
      } catch {
        /* ignore cleanup error */
      }
    }
    throw err;
  }
}

export function scanInstalledModVersionLocks(
  pm: PathManager,
): ModVersionLockEntry[] {
  const modListRows = readModList(pm).mods;
  const enabledByName = new Map<string, boolean>();
  const explicitVerByName = new Map<string, string>();

  for (const row of modListRows) {
    const name = safeTrim(row.name);
    if (!name || BUILTIN_MOD_NAMES.has(name.toLowerCase())) continue;
    enabledByName.set(name, row.enabled !== false);
    const v = safeTrim(row.version);
    if (v) explicitVerByName.set(name, v);
  }

  const discoveredNames = new Set<string>(enabledByName.keys());
  if (existsSync(pm.modsDir)) {
    for (const file of readdirSync(pm.modsDir)) {
      const m = /^(.+)_(\d+\.\d+\.\d+)\.zip$/i.exec(file);
      if (m && !BUILTIN_MOD_NAMES.has(m[1].toLowerCase())) {
        discoveredNames.add(m[1]);
      }
    }
  }

  const locks: ModVersionLockEntry[] = [];
  for (const name of Array.from(discoveredNames).sort((a, b) =>
    a.localeCompare(b),
  )) {
    const versions = installedModVersions(pm.modsDir, name);
    const pinnedVer = explicitVerByName.get(name);
    const resolvedVer =
      pinnedVer && versions.includes(pinnedVer)
        ? pinnedVer
        : latestVersion(versions) || pinnedVer || '';
    if (!resolvedVer) continue;
    locks.push({
      name,
      enabled: enabledByName.get(name) ?? true,
      version: resolvedVer,
      fileName: `${name}_${resolvedVer}.zip`,
    });
  }
  return locks;
}

export function collectConfigBundleFiles(opts: {
  serverPath: string;
  announcementsPath: string;
  includeModConfig: boolean;
  includeServerConfig: boolean;
}): CollectedConfigBundle {
  const pm = new PathManager(opts.serverPath);
  const entries: ArchiveEntryBuffer[] = [];
  const sectionsPresent: ServerBackupSection[] = [];
  let modLocks: ModVersionLockEntry[] = [];

  if (opts.includeModConfig) {
    let addedMod = false;
    if (existsSync(pm.modList)) {
      entries.push({
        archivePath: 'mod_config/mod-list.json',
        content: readFileSync(pm.modList),
      });
      addedMod = true;
    }
    if (existsSync(pm.modSettingsDat)) {
      const rawDat = readFileSync(pm.modSettingsDat);
      if (rawDat.length > 0 && isValidModSettingsBuffer(rawDat)) {
        entries.push({
          archivePath: 'mod_config/mod-settings.dat',
          content: rawDat,
        });
        addedMod = true;
      }
    }
    modLocks = scanInstalledModVersionLocks(pm);
    if (modLocks.length > 0 || addedMod) {
      entries.push({
        archivePath: 'mod_config/mod-versions-lock.json',
        content: Buffer.from(
          JSON.stringify({ version: 1, mods: modLocks }, null, 2) + '\n',
          'utf-8',
        ),
      });
      sectionsPresent.push('mod_config');
    }
  }

  if (opts.includeServerConfig) {
    let addedSrv = false;
    const serverFiles: [string, string][] = [
      [pm.serverSettings, 'server_config/server-settings.json'],
      [pm.adminList, 'server_config/server-adminlist.json'],
      [pm.banList, 'server_config/server-banlist.json'],
      [
        join(opts.serverPath, 'server-whitelist.json'),
        'server_config/server-whitelist.json',
      ],
      [opts.announcementsPath, 'server_config/announcements.json'],
    ];
    for (const [diskPath, archivePath] of serverFiles) {
      if (existsSync(diskPath)) {
        entries.push({
          archivePath,
          content: readFileSync(diskPath),
        });
        addedSrv = true;
      }
    }
    if (addedSrv) {
      sectionsPresent.push('server_config');
    }
  }

  entries.sort((a, b) => a.archivePath.localeCompare(b.archivePath));

  if (entries.length === 0) {
    return {
      entries: [],
      sectionsPresent: [],
      sha256: null,
      modLocks,
    };
  }

  const hash = createHash('sha256');
  for (const item of entries) {
    hash.update(item.archivePath);
    hash.update('\0');
    hash.update(item.content);
    hash.update('\0');
  }

  return {
    entries,
    sectionsPresent,
    sha256: hash.digest('hex'),
    modLocks,
  };
}

export function writeConfigsZipAtomic(
  destPath: string,
  entries: ArchiveEntryBuffer[],
): number {
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp`;
  const zip = new AdmZip();
  for (const entry of entries) {
    zip.addFile(entry.archivePath, entry.content);
  }
  zip.writeZip(tmpPath);
  renameSync(tmpPath, destPath);
  return readFileSync(destPath).length;
}

export function readConfigsZipEntries(zipPath: string): ParsedConfigsArchive {
  const zip = new AdmZip(zipPath);
  const files = new Map<string, Buffer>();
  const fileList: string[] = [];

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const norm = entry.entryName.replace(/\\/g, '/');
    files.set(norm, entry.getData());
    fileList.push(norm);
  }

  let modLocks: ModVersionLockEntry[] = [];
  const lockBuf = files.get('mod_config/mod-versions-lock.json');
  if (lockBuf) {
    try {
      const parsed = JSON.parse(lockBuf.toString('utf-8')) as {
        mods?: unknown;
      };
      if (Array.isArray(parsed.mods)) {
        modLocks = (parsed.mods as Record<string, unknown>[])
          .map((m) => ({
            name: safeTrim(m.name),
            enabled: m.enabled !== false,
            version: safeTrim(m.version),
            fileName: safeTrim(m.fileName),
          }))
          .filter((m) => Boolean(m.name && m.version));
      }
    } catch {
      modLocks = [];
    }
  }

  return { files, fileList, modLocks };
}

export function buildRedactedConfigsZipBuffer(zipPath: string): Buffer {
  const zip = new AdmZip(zipPath);
  const out = new AdmZip();
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const norm = entry.entryName.replace(/\\/g, '/');
    let data = entry.getData();
    if (norm === 'server_config/server-settings.json') {
      try {
        const doc = JSON.parse(data.toString('utf-8')) as Record<
          string,
          unknown
        >;
        if ('token' in doc && safeStr(doc.token)) doc.token = '';
        if ('service-token' in doc && safeStr(doc['service-token'])) {
          doc['service-token'] = '';
        }
        data = Buffer.from(JSON.stringify(doc, null, 2) + '\n', 'utf-8');
      } catch {
        /* keep raw if malformed */
      }
    }
    out.addFile(norm, data);
  }
  return out.toBuffer();
}

export function mergeServerSettingsPreservingIdentity(
  backupDoc: Record<string, unknown>,
  targetExistingDoc: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...backupDoc };
  for (const key of IDENTITY_SETTINGS_KEYS) {
    if (key in targetExistingDoc) {
      merged[key] = targetExistingDoc[key];
    } else {
      delete merged[key];
    }
  }
  return merged;
}

export function isFactorioVersionCompatible(
  backupVer: string | null,
  targetVer: string | null,
): boolean {
  const b = safeTrim(backupVer);
  const t = safeTrim(targetVer);
  if (!b || !t) return true;
  return compareVersions(t, b) >= 0;
}

/**
 * Pure retention selector:
 * - Pinned records are immune and never count against limits.
 * - Newest unpinned record that contains a 'save' is protected from age/size limits
 *   so an idle server never loses its last world backup.
 */
export function computeRecordIdsToPrune(
  recordsNewestFirst: PruneCandidateInput[],
  limits: PruneLimits,
): string[] {
  const unpinned = recordsNewestFirst.filter((r) => !r.pinned);
  if (unpinned.length === 0) return [];

  const latestSaveRecordId =
    unpinned.find((r) => r.sections.includes('save'))?.id ?? unpinned[0].id;

  const nowMs = limits.nowMs ?? Date.now();
  const maxCount =
    Number.isFinite(limits.maxCountPerServer) && limits.maxCountPerServer > 0
      ? Math.floor(limits.maxCountPerServer)
      : 0;
  const maxAgeMs =
    limits.maxAgeDays !== null && limits.maxAgeDays > 0
      ? limits.maxAgeDays * 24 * 60 * 60 * 1000
      : null;
  const maxSizeBytes =
    limits.maxTotalSizeMbPerServer !== null &&
    limits.maxTotalSizeMbPerServer > 0
      ? limits.maxTotalSizeMbPerServer * 1024 * 1024
      : null;

  const toDelete = new Set<string>();
  let runningBytes = 0;

  unpinned.forEach((rec, index) => {
    const overCount = maxCount > 0 && index >= maxCount;
    if (overCount) {
      toDelete.add(rec.id);
      return;
    }

    const isProtectedLatest = rec.id === latestSaveRecordId;
    if (!isProtectedLatest && maxAgeMs !== null) {
      if (nowMs - rec.createdAtMs > maxAgeMs) {
        toDelete.add(rec.id);
        return;
      }
    }

    runningBytes += Math.max(0, rec.totalSizeBytes || 0);
    if (!isProtectedLatest && maxSizeBytes !== null) {
      if (runningBytes > maxSizeBytes) {
        toDelete.add(rec.id);
      }
    }
  });

  return Array.from(toDelete);
}

export const MODS_ARCHIVE_ROOT_PREFIX = 'mods_folder/';

export interface ModsFolderFileEntry {
  relPath: string;
  fullPath: string;
  size: number;
  mtime: Date;
}

export interface InspectedUploadedModsZip {
  valid: boolean;
  filesCount: number;
  modsSha256: string | null;
  modListBuf: Buffer | null;
  modSettingsBuf: Buffer | null;
  modLocks: ModVersionLockEntry[];
}

function isIgnoredModsTempFile(name: string): boolean {
  const low = name.toLowerCase();
  return (
    low === '.ds_store' ||
    low.endsWith('.tmp') ||
    low.endsWith('.part') ||
    low.endsWith('.tmp.zip')
  );
}

export function collectModsFolderEntries(
  modsDir: string,
): ModsFolderFileEntry[] {
  if (!existsSync(modsDir)) return [];
  const out: ModsFolderFileEntry[] = [];
  const visitedDirs = new Set<string>();
  try {
    visitedDirs.add(realpathSync(modsDir));
  } catch {
    return [];
  }

  const walk = (currentDir: string, relPrefix: string): void => {
    let names: string[];
    try {
      names = readdirSync(currentDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name || isIgnoredModsTempFile(name)) continue;
      const fullPath = join(currentDir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      let st;
      try {
        st = statSync(fullPath);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        let realDir: string;
        try {
          realDir = realpathSync(fullPath);
        } catch {
          continue;
        }
        if (visitedDirs.has(realDir)) continue;
        visitedDirs.add(realDir);
        walk(fullPath, relPath);
      } else if (st.isFile()) {
        out.push({
          relPath,
          fullPath,
          size: st.size,
          mtime: st.mtime,
        });
      }
    }
  };

  walk(modsDir, '');
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}

async function streamSha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((res, rej) => {
    const rs = createReadStream(filePath);
    rs.on('data', (chunk: Buffer) => hash.update(chunk));
    rs.on('end', () => res());
    rs.on('error', (err) => rej(err));
  });
  return hash.digest('hex');
}

export async function computeModsFolderHash(
  modsDir: string,
): Promise<string | null> {
  const entries = collectModsFolderEntries(modsDir);
  if (entries.length === 0) return null;

  const master = createHash('sha256');
  for (const entry of entries) {
    let digest: string | null = null;
    if (entry.relPath.toLowerCase().endsWith('.zip')) {
      digest = await computeSaveZipContentHash(entry.fullPath);
    }
    if (!digest) {
      digest = await streamSha256File(entry.fullPath);
    }
    master.update(`${entry.relPath}\0${entry.size}\0${digest}\n`);
  }
  return `modsdir:${master.digest('hex')}`;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime =
    ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Single-pass streaming STORE (method 0) ZIP writer for Factorio `mods/` directory.
 * Avoids buffering multi-gigabyte modpacks in memory and avoids wasting CPU re-compressing `.zip` packages.
 */
export async function writeModsFolderZipAtomic(
  modsDir: string,
  destPath: string,
): Promise<{ sizeBytes: number; filesCount: number }> {
  const entries = collectModsFolderEntries(modsDir);
  if (entries.length === 0) {
    return { sizeBytes: 0, filesCount: 0 };
  }

  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp`;
  const fd = openSync(tmpPath, 'w');

  interface CentralRecord {
    nameBuf: Buffer;
    dosTime: number;
    dosDate: number;
    crc: number;
    size: bigint;
    offset: bigint;
  }

  const centralRecords: CentralRecord[] = [];
  let cursor = 0n;

  try {
    for (const item of entries) {
      const archiveName = `${MODS_ARCHIVE_ROOT_PREFIX}${item.relPath}`;
      const nameBuf = Buffer.from(archiveName, 'utf-8');
      const { dosTime, dosDate } = toDosDateTime(item.mtime);
      const localOffset = cursor;
      const useLocalZip64 = BigInt(item.size) >= 0xffffffffn;
      const localExtraLen = useLocalZip64 ? 20 : 0;

      // Reserve Local File Header (30 bytes + filename + optional 20-byte ZIP64 extra)
      const localHead = Buffer.alloc(30 + nameBuf.length + localExtraLen);
      localHead.writeUInt32LE(0x04034b50, 0);
      localHead.writeUInt16LE(useLocalZip64 ? 45 : 20, 4);
      localHead.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
      localHead.writeUInt16LE(0, 8); // STORE method
      localHead.writeUInt16LE(dosTime, 10);
      localHead.writeUInt16LE(dosDate, 12);
      localHead.writeUInt16LE(nameBuf.length, 26);
      localHead.writeUInt16LE(localExtraLen, 28);
      nameBuf.copy(localHead, 30);

      writeSync(fd, localHead, 0, localHead.length, Number(cursor));
      cursor += BigInt(localHead.length);

      let entryCrc = 0;
      let writtenBytes = 0n;

      await new Promise<void>((res, rej) => {
        const rs = createReadStream(item.fullPath, {
          highWaterMark: 64 * 1024,
        });
        rs.on('data', (chunk: Buffer) => {
          entryCrc = crc32(chunk, entryCrc);
          writeSync(fd, chunk, 0, chunk.length, Number(cursor));
          cursor += BigInt(chunk.length);
          writtenBytes += BigInt(chunk.length);
        });
        rs.on('end', () => res());
        rs.on('error', (err) => rej(err));
      });

      const finalCrc = entryCrc >>> 0;
      const patch = Buffer.alloc(12 + localExtraLen);
      patch.writeUInt32LE(finalCrc, 0);
      if (useLocalZip64) {
        patch.writeUInt32LE(0xffffffff, 4);
        patch.writeUInt32LE(0xffffffff, 8);
        writeSync(fd, patch, 0, 12, Number(localOffset) + 14);
        const extra = Buffer.alloc(20);
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(16, 2);
        extra.writeBigUInt64LE(writtenBytes, 4);
        extra.writeBigUInt64LE(writtenBytes, 12);
        writeSync(fd, extra, 0, 20, Number(localOffset) + 30 + nameBuf.length);
      } else {
        patch.writeUInt32LE(Number(writtenBytes), 4);
        patch.writeUInt32LE(Number(writtenBytes), 8);
        writeSync(fd, patch, 0, 12, Number(localOffset) + 14);
      }

      centralRecords.push({
        nameBuf,
        dosTime,
        dosDate,
        crc: finalCrc,
        size: writtenBytes,
        offset: localOffset,
      });
    }

    const cdStartOffset = cursor;
    let cdByteSize = 0n;

    for (const rec of centralRecords) {
      const needSize64 = rec.size >= 0xffffffffn;
      const needOffset64 = rec.offset >= 0xffffffffn;
      const z64DataLen = (needSize64 ? 16 : 0) + (needOffset64 ? 8 : 0);
      const extraLen = z64DataLen > 0 ? 4 + z64DataLen : 0;

      const cen = Buffer.alloc(46 + rec.nameBuf.length + extraLen);
      cen.writeUInt32LE(0x02014b50, 0);
      cen.writeUInt16LE(extraLen > 0 ? 45 : 20, 4);
      cen.writeUInt16LE(extraLen > 0 ? 45 : 20, 6);
      cen.writeUInt16LE(0x0800, 8);
      cen.writeUInt16LE(0, 10);
      cen.writeUInt16LE(rec.dosTime, 12);
      cen.writeUInt16LE(rec.dosDate, 14);
      cen.writeUInt32LE(rec.crc, 16);
      cen.writeUInt32LE(needSize64 ? 0xffffffff : Number(rec.size), 20);
      cen.writeUInt32LE(needSize64 ? 0xffffffff : Number(rec.size), 24);
      cen.writeUInt16LE(rec.nameBuf.length, 28);
      cen.writeUInt16LE(extraLen, 30);
      cen.writeUInt16LE(0, 32);
      cen.writeUInt16LE(0, 34);
      cen.writeUInt16LE(0, 36);
      cen.writeUInt32LE(0, 38);
      cen.writeUInt32LE(needOffset64 ? 0xffffffff : Number(rec.offset), 42);
      rec.nameBuf.copy(cen, 46);

      if (extraLen > 0) {
        let ep = 46 + rec.nameBuf.length;
        cen.writeUInt16LE(0x0001, ep);
        cen.writeUInt16LE(z64DataLen, ep + 2);
        ep += 4;
        if (needSize64) {
          cen.writeBigUInt64LE(rec.size, ep);
          cen.writeBigUInt64LE(rec.size, ep + 8);
          ep += 16;
        }
        if (needOffset64) {
          cen.writeBigUInt64LE(rec.offset, ep);
        }
      }

      writeSync(fd, cen, 0, cen.length, Number(cursor));
      cursor += BigInt(cen.length);
      cdByteSize += BigInt(cen.length);
    }

    const countBig = BigInt(centralRecords.length);
    const needZip64Eocd =
      countBig >= 0xffffn ||
      cdByteSize >= 0xffffffffn ||
      cdStartOffset >= 0xffffffffn;

    if (needZip64Eocd) {
      const z64EocdOffset = cursor;
      const z64 = Buffer.alloc(56);
      z64.writeUInt32LE(0x06064b50, 0);
      z64.writeBigUInt64LE(44n, 4);
      z64.writeUInt16LE(45, 12);
      z64.writeUInt16LE(45, 14);
      z64.writeUInt32LE(0, 16);
      z64.writeUInt32LE(0, 20);
      z64.writeBigUInt64LE(countBig, 24);
      z64.writeBigUInt64LE(countBig, 32);
      z64.writeBigUInt64LE(cdByteSize, 40);
      z64.writeBigUInt64LE(cdStartOffset, 48);
      writeSync(fd, z64, 0, z64.length, Number(cursor));
      cursor += BigInt(z64.length);

      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(0x07064b50, 0);
      loc.writeUInt32LE(0, 4);
      loc.writeBigUInt64LE(z64EocdOffset, 8);
      loc.writeUInt32LE(1, 16);
      writeSync(fd, loc, 0, loc.length, Number(cursor));
      cursor += BigInt(loc.length);
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(countBig >= 0xffffn ? 0xffff : centralRecords.length, 8);
    eocd.writeUInt16LE(
      countBig >= 0xffffn ? 0xffff : centralRecords.length,
      10,
    );
    eocd.writeUInt32LE(
      cdByteSize >= 0xffffffffn ? 0xffffffff : Number(cdByteSize),
      12,
    );
    eocd.writeUInt32LE(
      cdStartOffset >= 0xffffffffn ? 0xffffffff : Number(cdStartOffset),
      16,
    );
    eocd.writeUInt16LE(0, 20);
    writeSync(fd, eocd, 0, eocd.length, Number(cursor));
    cursor += BigInt(eocd.length);

    closeSync(fd);
    renameSync(tmpPath, destPath);
    return { sizeBytes: Number(cursor), filesCount: centralRecords.length };
  } catch (err: unknown) {
    try {
      closeSync(fd);
    } catch {
      /* ignore */
    }
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath);
      } catch {
        /* ignore */
      }
    }
    throw err;
  }
}

export async function inspectUploadedModsZip(
  zipPath: string,
): Promise<InspectedUploadedModsZip> {
  const invalid: InspectedUploadedModsZip = {
    valid: false,
    filesCount: 0,
    modsSha256: null,
    modListBuf: null,
    modSettingsBuf: null,
    modLocks: [],
  };
  if (!existsSync(zipPath)) return invalid;

  const zip = new StreamZip.async({ file: zipPath });
  try {
    const entries = await zip.entries();
    const files: {
      entryName: string;
      relPath: string;
      size: number;
      crc: number;
    }[] = [];

    for (const entry of Object.values(entries)) {
      if (entry.isDirectory) continue;
      const norm = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!norm.startsWith(MODS_ARCHIVE_ROOT_PREFIX)) {
        return invalid;
      }
      const relPath = norm.slice(MODS_ARCHIVE_ROOT_PREFIX.length);
      if (
        !relPath ||
        relPath.includes('..') ||
        relPath.includes(':') ||
        relPath.startsWith('/')
      ) {
        return invalid;
      }
      files.push({
        entryName: entry.name,
        relPath,
        size: Number(entry.size || 0),
        crc: Number(entry.crc || 0) >>> 0,
      });
    }

    if (files.length === 0) return invalid;
    files.sort((a, b) => a.relPath.localeCompare(b.relPath));

    const hash = createHash('sha256');
    for (const f of files) {
      hash.update(`${f.relPath}\0${f.size}\0${f.crc}\n`);
    }
    const modsSha256 = `modszip:${hash.digest('hex')}`;

    let modListBuf: Buffer | null = null;
    let modSettingsBuf: Buffer | null = null;

    const modListEntry = files.find((f) => f.relPath === 'mod-list.json');
    if (
      modListEntry &&
      modListEntry.size > 0 &&
      modListEntry.size < 2_000_000
    ) {
      modListBuf = await zip.entryData(modListEntry.entryName);
    }

    const modSettingsEntry = files.find(
      (f) => f.relPath === 'mod-settings.dat',
    );
    if (
      modSettingsEntry &&
      modSettingsEntry.size > 0 &&
      modSettingsEntry.size < 10_000_000
    ) {
      const candidateDat = await zip.entryData(modSettingsEntry.entryName);
      if (isValidModSettingsBuffer(candidateDat)) {
        modSettingsBuf = candidateDat;
      }
    }

    const enabledByName = new Map<string, boolean>();
    const explicitVerByName = new Map<string, string>();
    if (modListBuf) {
      try {
        const parsed = JSON.parse(modListBuf.toString('utf-8')) as {
          mods?: { name?: string; enabled?: boolean; version?: string }[];
        };
        if (Array.isArray(parsed.mods)) {
          for (const row of parsed.mods) {
            const nm = safeTrim(row.name);
            if (!nm || BUILTIN_MOD_NAMES.has(nm.toLowerCase())) continue;
            enabledByName.set(nm, row.enabled !== false);
            const v = safeTrim(row.version);
            if (v) explicitVerByName.set(nm, v);
          }
        }
      } catch {
        /* ignore malformed mod-list.json */
      }
    }

    const versionsByMod = new Map<string, string[]>();
    for (const f of files) {
      if (f.relPath.includes('/')) continue;
      const m = /^(.+)_(\d+\.\d+\.\d+)\.zip$/i.exec(f.relPath);
      if (!m || BUILTIN_MOD_NAMES.has(m[1].toLowerCase())) continue;
      const list = versionsByMod.get(m[1]) ?? [];
      list.push(m[2]);
      versionsByMod.set(m[1], list);
    }

    const discovered = new Set<string>([
      ...enabledByName.keys(),
      ...versionsByMod.keys(),
    ]);
    const modLocks: ModVersionLockEntry[] = [];
    for (const nm of Array.from(discovered).sort((a, b) =>
      a.localeCompare(b),
    )) {
      const vers = versionsByMod.get(nm) ?? [];
      const pinned = explicitVerByName.get(nm);
      const chosen =
        pinned && vers.includes(pinned)
          ? pinned
          : latestVersion(vers) || pinned || '';
      if (!chosen) continue;
      modLocks.push({
        name: nm,
        enabled: enabledByName.get(nm) ?? true,
        version: chosen,
        fileName: `${nm}_${chosen}.zip`,
      });
    }

    return {
      valid: true,
      filesCount: files.length,
      modsSha256,
      modListBuf,
      modSettingsBuf,
      modLocks,
    };
  } catch {
    return invalid;
  } finally {
    await zip.close().catch(() => undefined);
  }
}

export async function extractModsFolderZipStream(
  zipPath: string,
  targetModsDir: string,
  opts: { clearExisting?: boolean } = {},
): Promise<{ extractedFilesCount: number }> {
  mkdirSync(targetModsDir, { recursive: true });
  const resolvedRoot = resolve(targetModsDir);
  const rootPrefix = resolvedRoot.endsWith(sep)
    ? resolvedRoot
    : `${resolvedRoot}${sep}`;

  if (opts.clearExisting) {
    for (const existing of readdirSync(targetModsDir)) {
      rmSync(join(targetModsDir, existing), { recursive: true, force: true });
    }
  }

  const zip = new StreamZip.async({ file: zipPath });
  let extractedFilesCount = 0;
  try {
    const entries = await zip.entries();
    for (const entry of Object.values(entries)) {
      if (entry.isDirectory) continue;
      const norm = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
      const relPath = norm.startsWith(MODS_ARCHIVE_ROOT_PREFIX)
        ? norm.slice(MODS_ARCHIVE_ROOT_PREFIX.length)
        : norm;
      if (
        !relPath ||
        relPath.includes('..') ||
        relPath.includes(':') ||
        relPath.startsWith('/')
      ) {
        continue;
      }

      const destFile = resolve(resolvedRoot, relPath);
      if (!destFile.startsWith(rootPrefix)) {
        continue;
      }

      mkdirSync(dirname(destFile), { recursive: true });
      const readStream = await zip.stream(entry.name);
      await pipeline(readStream, createWriteStream(destFile));
      extractedFilesCount += 1;
    }
    return { extractedFilesCount };
  } finally {
    await zip.close().catch(() => undefined);
  }
}
