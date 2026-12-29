import { Injectable, Optional } from '@nestjs/common';
import { randomBytes } from 'crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { join, resolve } from 'path';
import { panelTimestamp } from '../../common/datetime.util';
import { safeTrim } from '../../common/trim.util';
import { PathsService } from '../../config/paths.service';
import { InstancesService } from '../../instances/instances.service';
import { isBuiltinModName } from '../mod-deps';
import { ModSettingsSchemaService } from '../files/mod-settings-schema.service';
import {
  type OpResult,
  installedModVersions,
  isErrorResult,
  latestVersion,
  modNameFromZip,
  readModList,
  safeName,
  selectedInstance,
} from '../ops-utils';
import { PathManager } from '../path-manager';
import { RuntimeService } from '../runtime.service';

export const MAX_MOD_ROLLBACK_POINTS = 3;

export type ModRollbackTrigger =
  | 'update_all'
  | 'update_all_scheduled'
  | 'update_one'
  | 'sync_save'
  | 'modpack_activate'
  | 'rollback';

export interface ModRollbackDiffEntry {
  name: string;
  change: 'updated' | 'added' | 'removed' | 'toggled';
  beforeVersion?: string;
  afterVersion?: string;
  beforeEnabled?: boolean;
  afterEnabled?: boolean;
}

export interface ModRollbackPreservedZip {
  fileName: string;
  kind: 'copy' | 'symlink';
  symlinkTarget?: string;
}

export interface ModRollbackManifest {
  version: 1;
  id: string;
  instanceId: string;
  createdAt: string;
  createdAtMs: number;
  trigger: ModRollbackTrigger;
  triggerDetail?: string;
  actor: string;
  hadModList: boolean;
  hadModSettingsDat: boolean;
  activeModpack: string;
  beforeZips: string[];
  addedZips: string[];
  preservedZips: ModRollbackPreservedZip[];
  changes: ModRollbackDiffEntry[];
}

export interface ModRollbackSummaryDto {
  id: string;
  created_at: string;
  created_at_ms: number;
  trigger: ModRollbackTrigger;
  trigger_detail: string;
  actor: string;
  active_modpack: string;
  changes: ModRollbackDiffEntry[];
  total_changes: number;
}

interface ModStateItem {
  version: string;
  enabled: boolean;
}

interface PreZipStat {
  fileName: string;
  isSymlink: boolean;
  symlinkTarget: string;
  size: number;
  mtimeMs: number;
  stagedCopy: boolean;
}

export interface ModRollbackCaptureHandle {
  id: string;
  instanceId: string;
  serverPath: string;
  stagingDir: string;
  finalDir: string;
  trigger: ModRollbackTrigger;
  triggerDetail: string;
  actor: string;
  hadModList: boolean;
  hadModSettingsDat: boolean;
  modListBuf: Buffer | null;
  modSettingsBuf: Buffer | null;
  activeModpack: string;
  beforeZips: Map<string, PreZipStat>;
  beforeState: Map<string, ModStateItem>;
}

export interface BeginModRollbackCaptureOptions {
  trigger: ModRollbackTrigger;
  triggerDetail?: string;
  actor?: string;
  /**
   * Optional subset of mod internal names (or exact `.zip` filenames) that may
   * be replaced or pruned. When omitted, all existing `.zip` files in `mods/`
   * are protected in the staging folder.
   */
  candidateModNames?: readonly string[];
  candidateZipFiles?: readonly string[];
}

function listZipFileNames(modsDir: string): string[] {
  if (!existsSync(modsDir)) return [];
  return readdirSync(modsDir)
    .filter((f) => f.toLowerCase().endsWith('.zip'))
    .sort((a, b) => a.localeCompare(b));
}

function readModsStateMap(pm: PathManager): Map<string, ModStateItem> {
  const out = new Map<string, ModStateItem>();
  const seenLower = new Set<string>();
  const modList = readModList(pm);

  for (const row of modList.mods) {
    const name = safeTrim(row.name);
    if (!name || isBuiltinModName(name)) continue;
    seenLower.add(name.toLowerCase());
    const versions = installedModVersions(pm.modsDir, name);
    const pinned = safeTrim(row.version);
    const effectivePinned = pinned && versions.includes(pinned) ? pinned : '';
    const version = effectivePinned || latestVersion(versions) || '';
    out.set(name, {
      version,
      enabled: row.enabled !== false,
    });
  }

  for (const zip of listZipFileNames(pm.modsDir)) {
    const modName = modNameFromZip(zip);
    if (!modName || isBuiltinModName(modName)) continue;
    if (seenLower.has(modName.toLowerCase())) continue;
    seenLower.add(modName.toLowerCase());
    const versions = installedModVersions(pm.modsDir, modName);
    out.set(modName, {
      version: latestVersion(versions) || '',
      enabled: true,
    });
  }

  return out;
}

function computeModsDiff(
  before: Map<string, ModStateItem>,
  after: Map<string, ModStateItem>,
): ModRollbackDiffEntry[] {
  const allNames = new Set<string>([...before.keys(), ...after.keys()]);
  const diffs: ModRollbackDiffEntry[] = [];

  for (const name of [...allNames].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  )) {
    const b = before.get(name);
    const a = after.get(name);
    if (b && a) {
      if (b.version !== a.version) {
        if (!b.version && a.version) {
          diffs.push({
            name,
            change: 'added',
            afterVersion: a.version,
            afterEnabled: a.enabled,
          });
        } else if (b.version && !a.version) {
          diffs.push({
            name,
            change: 'removed',
            beforeVersion: b.version,
            beforeEnabled: b.enabled,
          });
        } else {
          diffs.push({
            name,
            change: 'updated',
            beforeVersion: b.version,
            afterVersion: a.version,
            beforeEnabled: b.enabled,
            afterEnabled: a.enabled,
          });
        }
      } else if (b.enabled !== a.enabled) {
        diffs.push({
          name,
          change: 'toggled',
          beforeVersion: b.version || undefined,
          afterVersion: a.version || undefined,
          beforeEnabled: b.enabled,
          afterEnabled: a.enabled,
        });
      }
    } else if (!b && a) {
      diffs.push({
        name,
        change: 'added',
        afterVersion: a.version || undefined,
        afterEnabled: a.enabled,
      });
    } else if (b && !a) {
      diffs.push({
        name,
        change: 'removed',
        beforeVersion: b.version || undefined,
        beforeEnabled: b.enabled,
      });
    }
  }

  return diffs;
}

function buffersEqual(a: Buffer | null, b: Buffer | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.equals(b);
}

const RAW_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/;

function invertModsDiff(
  changes: ModRollbackDiffEntry[],
): ModRollbackDiffEntry[] {
  return changes.map((entry) => {
    if (entry.change === 'updated') {
      return {
        name: entry.name,
        change: 'updated',
        beforeVersion: entry.afterVersion,
        afterVersion: entry.beforeVersion,
        beforeEnabled: entry.afterEnabled,
        afterEnabled: entry.beforeEnabled,
      };
    }
    if (entry.change === 'added') {
      return {
        name: entry.name,
        change: 'removed',
        beforeVersion: entry.afterVersion,
        beforeEnabled: entry.afterEnabled,
      };
    }
    if (entry.change === 'removed') {
      return {
        name: entry.name,
        change: 'added',
        afterVersion: entry.beforeVersion,
        afterEnabled: entry.beforeEnabled,
      };
    }
    return {
      name: entry.name,
      change: 'toggled',
      beforeVersion: entry.afterVersion ?? entry.beforeVersion,
      afterVersion: entry.beforeVersion ?? entry.afterVersion,
      beforeEnabled: entry.afterEnabled,
      afterEnabled: entry.beforeEnabled,
    };
  });
}

function summarizeRollbackTarget(manifest: ModRollbackManifest): string {
  const names = manifest.changes.map((c) => safeTrim(c.name)).filter(Boolean);
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]}, ${names[1]}`;
  if (names.length > 2) {
    return `${names[0]}, ${names[1]} (+${names.length - 2})`;
  }
  const detail = safeTrim(manifest.triggerDetail);
  if (detail && !RAW_TIMESTAMP_RE.test(detail)) return detail;
  return safeTrim(manifest.activeModpack);
}

@Injectable()
export class ModsRollbackService {
  private lastTimestampMs = 0;

  constructor(
    private readonly paths: PathsService,
    private readonly instances: InstancesService,
    private readonly runtime: RuntimeService,
    @Optional()
    private readonly modSettingsSchema?: ModSettingsSchemaService,
  ) {}

  private nextMonotonicMs(): number {
    const now = Date.now();
    this.lastTimestampMs =
      now > this.lastTimestampMs ? now : this.lastTimestampMs + 1;
    return this.lastTimestampMs;
  }

  private instanceVaultDir(instanceId: string): string {
    return join(this.paths.modRollbacksDir, instanceId);
  }

  private activeModpackPath(instanceId: string): string {
    return join(
      this.paths.modpacksDir,
      `.active-${instanceId || 'global'}.txt`,
    );
  }

  private readActiveModpack(instanceId: string): string {
    const p = this.activeModpackPath(instanceId);
    try {
      return existsSync(p) ? readFileSync(p, 'utf-8').trim() : '';
    } catch {
      return '';
    }
  }

  private writeActiveModpack(instanceId: string, name: string): void {
    mkdirSync(this.paths.modpacksDir, { recursive: true });
    const clean = safeTrim(name);
    const packExists =
      clean.length > 0 && existsSync(join(this.paths.modpacksDir, clean));
    writeFileSync(
      this.activeModpackPath(instanceId),
      packExists ? clean : '',
      'utf-8',
    );
  }

  countForInstance(instanceId: string): number {
    const iid = safeTrim(instanceId);
    if (!iid) return 0;
    return this.readManifests(iid).length;
  }

  countForSelected(): number {
    const iid = safeTrim(this.instances.getSelectedId());
    return iid ? this.countForInstance(iid) : 0;
  }

  list(): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    const manifests = this.readManifests(sel.item.id);
    const items: ModRollbackSummaryDto[] = manifests.map((m) => ({
      id: m.id,
      created_at: m.createdAt,
      created_at_ms: m.createdAtMs,
      trigger: m.trigger,
      trigger_detail: m.triggerDetail || '',
      actor: m.actor,
      active_modpack: m.activeModpack,
      changes: m.changes,
      total_changes: m.changes.length,
    }));
    return { ok: true, items };
  }

  beginCapture(
    instanceId: string,
    serverPath: string,
    opts: BeginModRollbackCaptureOptions,
  ): ModRollbackCaptureHandle | null {
    const iid = safeTrim(instanceId);
    const sp = safeTrim(serverPath);
    if (!iid || !sp) return null;

    const inst =
      typeof this.instances.getById === 'function'
        ? this.instances.getById(iid)
        : this.instances.getSelected();
    if (inst && inst.id === iid && inst.modRollbacksEnabled === false) {
      return null;
    }

    try {
      const pm = new PathManager(sp);
      mkdirSync(pm.modsDir, { recursive: true });
      const vaultDir = this.instanceVaultDir(iid);
      mkdirSync(vaultDir, { recursive: true });

      const nowMs = this.nextMonotonicMs();
      const id = `${nowMs}_${randomBytes(4).toString('hex')}`;
      const stagingDir = join(vaultDir, `.staging_${id}`);
      const stagingFilesDir = join(stagingDir, 'files');
      const finalDir = join(vaultDir, id);
      mkdirSync(stagingFilesDir, { recursive: true });

      const hadModList = existsSync(pm.modList);
      const modListBuf = hadModList ? readFileSync(pm.modList) : null;
      if (modListBuf) {
        writeFileSync(join(stagingDir, 'mod-list.json'), modListBuf);
      }

      const hadModSettingsDat = existsSync(pm.modSettingsDat);
      const modSettingsBuf = hadModSettingsDat
        ? readFileSync(pm.modSettingsDat)
        : null;
      if (modSettingsBuf) {
        writeFileSync(join(stagingDir, 'mod-settings.dat'), modSettingsBuf);
      }

      const candidateNames = opts.candidateModNames
        ? new Set(
            opts.candidateModNames
              .map((n) => safeTrim(n).toLowerCase())
              .filter(Boolean),
          )
        : null;
      const candidateFiles = opts.candidateZipFiles
        ? new Set(
            opts.candidateZipFiles.map((f) => safeTrim(f)).filter(Boolean),
          )
        : null;
      const filterCandidates =
        candidateNames !== null || candidateFiles !== null;

      const beforeZips = new Map<string, PreZipStat>();
      for (const fileName of listZipFileNames(pm.modsDir)) {
        const fullPath = join(pm.modsDir, fileName);
        const lst = lstatSync(fullPath);
        const isSymlink = lst.isSymbolicLink();
        let symlinkTarget = '';
        let size = lst.size;
        let mtimeMs = lst.mtimeMs;

        if (isSymlink) {
          symlinkTarget = readlinkSync(fullPath);
          const resolvedTarget = resolve(pm.modsDir, symlinkTarget);
          if (existsSync(resolvedTarget)) {
            const targetSt = statSync(resolvedTarget);
            size = targetSt.size;
            mtimeMs = targetSt.mtimeMs;
          }
        }

        const modName = modNameFromZip(fileName).toLowerCase();
        const shouldProtect =
          !filterCandidates ||
          (candidateFiles !== null && candidateFiles.has(fileName)) ||
          (candidateNames !== null &&
            modName.length > 0 &&
            candidateNames.has(modName));

        let stagedCopy = false;
        if (shouldProtect) {
          if (isSymlink && symlinkTarget) {
            const resolvedTarget = resolve(pm.modsDir, symlinkTarget);
            if (!existsSync(resolvedTarget) && existsSync(fullPath)) {
              copyFileSync(fullPath, join(stagingFilesDir, fileName));
              stagedCopy = true;
            }
          } else {
            copyFileSync(fullPath, join(stagingFilesDir, fileName));
            stagedCopy = true;
          }
        }

        beforeZips.set(fileName, {
          fileName,
          isSymlink,
          symlinkTarget,
          size,
          mtimeMs,
          stagedCopy,
        });
      }

      return {
        id,
        instanceId: iid,
        serverPath: sp,
        stagingDir,
        finalDir,
        trigger: opts.trigger,
        triggerDetail: safeTrim(opts.triggerDetail),
        actor: safeTrim(opts.actor) || 'Web',
        hadModList,
        hadModSettingsDat,
        modListBuf,
        modSettingsBuf,
        activeModpack: this.readActiveModpack(iid),
        beforeZips,
        beforeState: readModsStateMap(pm),
      };
    } catch {
      return null;
    }
  }

  commitCapture(
    handle: ModRollbackCaptureHandle | null,
    opts?: { excludePruneId?: string },
  ): ModRollbackManifest | null {
    if (!handle) return null;
    try {
      const pm = new PathManager(handle.serverPath);
      const stagingFilesDir = join(handle.stagingDir, 'files');
      const afterZipList = listZipFileNames(pm.modsDir);
      const afterZipSet = new Set(afterZipList);

      const addedZips = afterZipList.filter((f) => !handle.beforeZips.has(f));
      const preservedZips: ModRollbackPreservedZip[] = [];

      for (const [fileName, pre] of handle.beforeZips.entries()) {
        const currentPath = join(pm.modsDir, fileName);
        let unchanged = false;

        if (afterZipSet.has(fileName) && existsSync(currentPath)) {
          try {
            const curLst = lstatSync(currentPath);
            if (pre.isSymlink && curLst.isSymbolicLink()) {
              unchanged = readlinkSync(currentPath) === pre.symlinkTarget;
            } else if (!pre.isSymlink && !curLst.isSymbolicLink()) {
              unchanged =
                curLst.size === pre.size && curLst.mtimeMs === pre.mtimeMs;
            }
          } catch {
            unchanged = false;
          }
        }

        const stagedFile = join(stagingFilesDir, fileName);
        if (unchanged) {
          if (pre.stagedCopy && existsSync(stagedFile)) {
            rmSync(stagedFile, { force: true });
          }
          continue;
        }

        if (pre.isSymlink && pre.symlinkTarget && !pre.stagedCopy) {
          preservedZips.push({
            fileName,
            kind: 'symlink',
            symlinkTarget: pre.symlinkTarget,
          });
        } else if (existsSync(stagedFile)) {
          preservedZips.push({
            fileName,
            kind: 'copy',
          });
        }
      }

      const curModListBuf = existsSync(pm.modList)
        ? readFileSync(pm.modList)
        : null;
      const curModSettingsBuf = existsSync(pm.modSettingsDat)
        ? readFileSync(pm.modSettingsDat)
        : null;
      const curActiveModpack = this.readActiveModpack(handle.instanceId);

      const afterState = readModsStateMap(pm);
      const changes = computeModsDiff(handle.beforeState, afterState);

      const filesOrConfigsChanged =
        addedZips.length > 0 ||
        preservedZips.length > 0 ||
        changes.length > 0 ||
        curActiveModpack !== handle.activeModpack ||
        !buffersEqual(handle.modListBuf, curModListBuf) ||
        !buffersEqual(handle.modSettingsBuf, curModSettingsBuf);

      if (!filesOrConfigsChanged) {
        this.abortCapture(handle);
        return null;
      }

      const manifest: ModRollbackManifest = {
        version: 1,
        id: handle.id,
        instanceId: handle.instanceId,
        createdAt: panelTimestamp(),
        createdAtMs: this.nextMonotonicMs(),
        trigger: handle.trigger,
        ...(handle.triggerDetail
          ? { triggerDetail: handle.triggerDetail }
          : {}),
        actor: handle.actor,
        hadModList: handle.hadModList,
        hadModSettingsDat: handle.hadModSettingsDat,
        activeModpack: handle.activeModpack,
        beforeZips: [...handle.beforeZips.keys()],
        addedZips,
        preservedZips,
        changes,
      };

      writeFileSync(
        join(handle.stagingDir, 'manifest.json'),
        JSON.stringify(manifest, null, 2) + '\n',
        'utf-8',
      );
      renameSync(handle.stagingDir, handle.finalDir);
      this.pruneOldSnapshots(handle.instanceId, opts?.excludePruneId);
      return manifest;
    } catch {
      this.abortCapture(handle);
      return null;
    }
  }

  abortCapture(handle: ModRollbackCaptureHandle | null): void {
    if (!handle) return;
    try {
      if (existsSync(handle.stagingDir)) {
        rmSync(handle.stagingDir, { recursive: true, force: true });
      }
    } catch {
      /* ignore cleanup errors */
    }
  }

  restore(
    snapshotIdRaw: string,
    actor = 'Web',
    isModJobRunning?: (instanceId: string) => boolean,
  ): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;

    const iid = sel.item.id;
    if (this.runtime.isRunning(iid)) {
      return { ok: false, error: 'server_running' };
    }
    if (isModJobRunning?.(iid)) {
      return { ok: false, error: 'mod_job_already_running' };
    }

    const snapId = safeName(snapshotIdRaw);
    if (!snapId || snapId.startsWith('.')) {
      return { ok: false, error: 'not_found' };
    }
    const snapDir = join(this.instanceVaultDir(iid), snapId);
    const manifestPath = join(snapDir, 'manifest.json');
    if (!existsSync(manifestPath)) {
      return { ok: false, error: 'not_found' };
    }

    let manifest: ModRollbackManifest;
    try {
      manifest = JSON.parse(
        readFileSync(manifestPath, 'utf-8'),
      ) as ModRollbackManifest;
    } catch {
      return { ok: false, error: 'not_found' };
    }

    mkdirSync(sel.pm.modsDir, { recursive: true });

    // Validate all preserved files / symlinks exist before mutating modsDir
    for (const entry of manifest.preservedZips) {
      if (entry.kind === 'symlink' && entry.symlinkTarget) {
        const resolvedTarget = resolve(sel.pm.modsDir, entry.symlinkTarget);
        if (!existsSync(resolvedTarget)) {
          return { ok: false, error: 'mod_rollback_source_missing' };
        }
      } else {
        const savedZip = join(snapDir, 'files', entry.fileName);
        if (!existsSync(savedZip)) {
          return { ok: false, error: 'mod_rollback_source_missing' };
        }
      }
    }

    const beforeSet = new Set(manifest.beforeZips);
    const overwriteSet = new Set(manifest.preservedZips.map((p) => p.fileName));
    const currentZips = listZipFileNames(sel.pm.modsDir);
    const zipsToProtect = currentZips.filter(
      (f) => !beforeSet.has(f) || overwriteSet.has(f),
    );

    const reverseHandle = this.beginCapture(iid, sel.item.serverPath, {
      trigger: 'rollback',
      triggerDetail: summarizeRollbackTarget(manifest) || undefined,
      actor,
      candidateZipFiles: zipsToProtect,
    });

    try {
      // 1. Remove zips that were added after the target snapshot
      for (const f of currentZips) {
        if (!beforeSet.has(f)) {
          rmSync(join(sel.pm.modsDir, f), { force: true });
        }
      }

      // 2. Restore overwritten or deleted zips / symlinks
      for (const entry of manifest.preservedZips) {
        const dest = join(sel.pm.modsDir, entry.fileName);
        try {
          lstatSync(dest);
          unlinkSync(dest);
        } catch {
          /* dest does not exist */
        }

        if (entry.kind === 'symlink' && entry.symlinkTarget) {
          const resolvedTarget = resolve(sel.pm.modsDir, entry.symlinkTarget);
          try {
            symlinkSync(entry.symlinkTarget, dest, 'file');
          } catch {
            copyFileSync(resolvedTarget, dest);
          }
        } else {
          copyFileSync(join(snapDir, 'files', entry.fileName), dest);
        }
      }

      // 3. Restore mod-list.json and mod-settings.dat
      const savedModList = join(snapDir, 'mod-list.json');
      if (manifest.hadModList && existsSync(savedModList)) {
        copyFileSync(savedModList, sel.pm.modList);
      } else if (!manifest.hadModList && existsSync(sel.pm.modList)) {
        rmSync(sel.pm.modList, { force: true });
      }

      const savedModSettings = join(snapDir, 'mod-settings.dat');
      if (manifest.hadModSettingsDat && existsSync(savedModSettings)) {
        copyFileSync(savedModSettings, sel.pm.modSettingsDat);
      } else if (
        !manifest.hadModSettingsDat &&
        existsSync(sel.pm.modSettingsDat)
      ) {
        rmSync(sel.pm.modSettingsDat, { force: true });
      }

      // 4. Restore active modpack pointer
      this.writeActiveModpack(iid, manifest.activeModpack);

      // 5. Consume the restored snapshot and commit the reversible snapshot
      rmSync(snapDir, { recursive: true, force: true });
      const reverseManifest = this.commitCapture(reverseHandle);
      this.modSettingsSchema?.invalidateInstance(iid);
      const appliedChanges =
        reverseManifest && reverseManifest.changes.length > 0
          ? reverseManifest.changes
          : invertModsDiff(manifest.changes);

      return {
        ok: true,
        restored_id: manifest.id,
        restored_label: manifest.createdAt,
        restored_trigger: manifest.trigger,
        restored_trigger_detail: manifest.triggerDetail || '',
        restored_modpack: manifest.activeModpack || '',
        applied_changes: appliedChanges,
        changes_count: appliedChanges.length || manifest.changes.length,
        rollback_count: this.countForInstance(iid),
      };
    } catch (err: unknown) {
      this.abortCapture(reverseHandle);
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message || 'rollback_failed' };
    }
  }

  clear(isModJobRunning?: (instanceId: string) => boolean): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;

    const iid = sel.item.id;
    if (isModJobRunning?.(iid)) {
      return { ok: false, error: 'mod_job_already_running' };
    }

    const deletedCount = this.readManifests(iid).length;
    this.purgeInstance(iid);
    return {
      ok: true,
      deleted_count: deletedCount,
      rollback_count: 0,
    };
  }

  purgeInstance(instanceId: string): void {
    const iid = safeTrim(instanceId);
    if (!iid) return;
    const dir = this.instanceVaultDir(iid);
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private readManifests(instanceId: string): ModRollbackManifest[] {
    const dir = this.instanceVaultDir(instanceId);
    if (!existsSync(dir)) return [];
    const out: ModRollbackManifest[] = [];
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const manifestPath = join(dir, ent.name, 'manifest.json');
      if (!existsSync(manifestPath)) continue;
      try {
        const parsed = JSON.parse(
          readFileSync(manifestPath, 'utf-8'),
        ) as ModRollbackManifest;
        if (parsed && parsed.version === 1 && parsed.id) {
          out.push(parsed);
        }
      } catch {
        /* ignore corrupt manifest */
      }
    }
    return out.sort(
      (a, b) => b.createdAtMs - a.createdAtMs || b.id.localeCompare(a.id),
    );
  }

  private pruneOldSnapshots(instanceId: string, excludeId?: string): void {
    const manifests = this.readManifests(instanceId).filter(
      (m) => !excludeId || m.id !== excludeId,
    );
    if (manifests.length <= MAX_MOD_ROLLBACK_POINTS) return;
    const dir = this.instanceVaultDir(instanceId);
    for (const old of manifests.slice(MAX_MOD_ROLLBACK_POINTS)) {
      try {
        rmSync(join(dir, old.id), { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }
}
