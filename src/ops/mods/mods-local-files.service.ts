import AdmZip from 'adm-zip';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from 'fs';
import { basename, join } from 'path';
import type { FccConfigService } from '../../config/fcc-config.service';
import type { InstancesService } from '../../instances/instances.service';
import type { ModPortalService } from '../mod-portal/mod-portal.service';
import type { RuntimeService } from '../runtime.service';
import {
  type OpResult,
  ensureModListEntry,
  gameVersion,
  hasSpaceAge,
  installedModVersions,
  isErrorResult,
  latestVersion,
  modNameFromZip,
  readModList,
  readModManifest,
  safeJoin,
  safeName,
  selectedInstance,
  writeModList,
} from '../ops-utils';
import {
  BUILTIN_MOD_AUTHOR,
  loadServerData,
  resolveBuiltinModInstallDate,
  saveServerData,
  trackModInstallMeta,
} from '../instance-server-data';
import {
  buildInstallConflictInfo,
  extractFactorioMajorMinor,
  isBuiltinModName,
  isModFactorioVersionIncompatible,
  manifestConflictNames,
  manifestRequiresSpaceAge,
  normalizeModListName,
} from '../mod-deps';
import { ModsArchiveCache, type ModsArchiveFile } from './mods-archive-cache';
import type { ModPlanService } from './mod-plan.service';
import {
  normalizeModUiLang,
  resolveModDisplayTitlesBatch,
} from '../mod-display-titles.util';
import { safeStr, safeTrim } from '../../common/trim.util';
import {
  type ModPortalCheckResult,
  extractManifestPortalDependencies,
  isValidModIdentifier,
  isValidModVersion,
} from './mods-ops-validation.util';

export interface ModsLocalFilesDeps {
  instances: InstancesService;
  runtime: RuntimeService;
  portal: ModPortalService;
  config: FccConfigService;
  modPlan: ModPlanService;
  portalVersionFromCache: (
    modName: string,
  ) => ModPortalCheckResult & { cached?: boolean };
}

export class ModsLocalFilesOps {
  private modsArchiveCache?: ModsArchiveCache;

  constructor(private readonly deps: ModsLocalFilesDeps) {}

  async list(uiLangRaw?: string): Promise<OpResult> {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    mkdirSync(sel.pm.modsDir, { recursive: true });
    const modList = readModList(sel.pm);
    const installMeta = loadServerData(sel.item.serverPath);
    const serverGameVer = gameVersion(sel.item.serverPath);
    const builtinInstallDate = resolveBuiltinModInstallDate(
      sel.item.serverPath,
    );
    const rows = modList.mods
      .filter((row) => safeTrim(row.name).toLowerCase() !== 'base')
      .map((row) => {
        const name = safeTrim(row.name);
        const versions = installedModVersions(sel.pm.modsDir, name);
        const pinned = safeTrim(row.version);
        const effectivePinned =
          pinned && versions.includes(pinned) ? pinned : '';
        const local = effectivePinned || latestVersion(versions);
        const zip = local ? join(sel.pm.modsDir, `${name}_${local}.zip`) : '';
        const manifest = zip && existsSync(zip) ? readModManifest(zip) : null;
        const isBuiltin = this.deps.portal.isBuiltin(name);
        const modFactorioVersion = isBuiltin
          ? extractFactorioMajorMinor(serverGameVer)
          : extractFactorioMajorMinor(manifest?.factorio_version);
        const incompatibleGameVersion =
          !isBuiltin &&
          isModFactorioVersionIncompatible(modFactorioVersion, serverGameVer);
        let portalVersion = '';
        if (isBuiltin) {
          portalVersion = serverGameVer || local || '-';
        } else {
          const cached = this.deps.portalVersionFromCache(name);
          if (cached.ok) portalVersion = cached.version;
          else if (cached.error === 'not_checked') portalVersion = '-';
          else portalVersion = '~';
        }
        const installSource = isBuiltin
          ? undefined
          : installMeta.mod_install_sources?.[name];
        return {
          name,
          display_name: name,
          enabled: row.enabled !== false,
          is_builtin: isBuiltin,
          ...(installSource ? { install_source: installSource } : {}),
          ...(modFactorioVersion
            ? { factorio_version: modFactorioVersion }
            : {}),
          incompatible_game_version: incompatibleGameVersion,
          local_version: local || (isBuiltin ? serverGameVer : ''),
          portal_version: portalVersion,
          available_versions: versions,
          pinned_version: pinned || null,
          zip_size_bytes: zip && existsSync(zip) ? statSync(zip).size : 0,
          author: isBuiltin ? BUILTIN_MOD_AUTHOR : safeStr(manifest?.author),
          install_date: isBuiltin
            ? builtinInstallDate
            : String(installMeta.mod_install_dates[name] || ''),
          installed_by: isBuiltin
            ? '__builtin__'
            : String(installMeta.mod_install_by[name] || ''),
        };
      });
    const uiLang = normalizeModUiLang(uiLangRaw, this.deps.config.langCode);
    const titles = resolveModDisplayTitlesBatch({
      serverPath: sel.item.serverPath,
      modsDir: sel.pm.modsDir,
      modNames: rows.map((r) => r.name),
      uiLang,
      translateModNames: this.deps.config.translateModNames,
    });
    for (const row of rows) {
      row.display_name = titles[row.name] || row.display_name;
    }
    let portalUsername =
      await this.deps.portal.resolveVerifiedServerSettingsUsername(sel.pm);
    let portalUsernameSource = portalUsername ? 'server-settings.json' : '';
    if (
      !portalUsername &&
      typeof this.deps.portal.loadCredentials === 'function'
    ) {
      const creds = this.deps.portal.loadCredentials(
        sel.pm,
        this.deps.config.webPanel?.global_username,
        this.deps.config.webPanel?.global_token,
      );
      const fallbackUsername = safeTrim(creds?.user);
      if (fallbackUsername) {
        portalUsername = fallbackUsername;
        portalUsernameSource =
          safeTrim(this.deps.config.webPanel?.global_username) &&
          safeTrim(this.deps.config.webPanel?.global_token)
            ? 'webPanel (global)'
            : 'server-settings.json';
      }
    }
    return {
      ok: true,
      mods: rows,
      game_version: gameVersion(sel.item.serverPath),
      remove_old_zips: this.readRemoveOldZips(sel.item.serverPath),
      portal_username: portalUsername,
      portal_username_source: portalUsernameSource,
    };
  }

  setPrefs(removeOldZips: unknown): OpResult {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    const prev = this.readRemoveOldZips(sel.item.serverPath);
    const next = removeOldZips == null ? true : !!removeOldZips;
    const sd = loadServerData(sel.item.serverPath);
    sd.mod_prefs = { remove_old_zips: next };
    saveServerData(sel.item.serverPath, sd);
    const changes =
      prev !== next
        ? [
            {
              key: 'remove_old_zips',
              from: prev ? 'true' : 'false',
              to: next ? 'true' : 'false',
            },
          ]
        : [];
    return { ok: true, remove_old_zips: next, settings_changes: changes };
  }

  setEnabled(name: string, enabled: boolean): OpResult {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    if (this.deps.runtime.isRunning(sel.item.id))
      return { ok: false, error: 'server_running' };
    const rows = readModList(sel.pm).mods;
    const row = rows.find((r) => safeStr(r.name) === safeTrim(name));
    if (!row) return { ok: false, error: 'not_found' };
    row.enabled = !!enabled;
    writeModList(sel.pm, rows);
    return { ok: true };
  }

  setAllNonBuiltinEnabled(enabled: boolean): OpResult {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    if (this.deps.runtime.isRunning(sel.item.id))
      return { ok: false, error: 'server_running' };
    const rows = readModList(sel.pm).mods;
    let changed = 0;
    for (const row of rows) {
      const name = safeTrim(row.name);
      if (!name || this.deps.portal.isBuiltin(name)) continue;
      if (!!row.enabled !== !!enabled) changed += 1;
      row.enabled = !!enabled;
    }
    writeModList(sel.pm, rows);
    return { ok: true, enabled: !!enabled, changed };
  }

  getChangelog(name: string): OpResult {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    const n = String(name || '').trim();
    const version = latestVersion(installedModVersions(sel.pm.modsDir, n));
    if (!version) return { ok: false, error: 'not_found' };
    const zp = join(sel.pm.modsDir, `${n}_${version}.zip`);
    try {
      const zip = new AdmZip(zp);
      const entry = zip
        .getEntries()
        .find((e) => /(^|\/)changelog\.txt$/i.test(e.entryName));
      if (!entry) return { ok: false, error: 'changelog_not_found' };
      return {
        ok: true,
        name: n,
        version,
        text: zip.readAsText(entry, 'utf-8'),
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  setVersion(name: string, version: string): OpResult {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    if (this.deps.runtime.isRunning(sel.item.id))
      return { ok: false, error: 'server_running' };
    const versions = installedModVersions(sel.pm.modsDir, name);
    if (versions.length <= 1) return { ok: false, error: 'no_multi_version' };
    if (!versions.includes(version))
      return { ok: false, error: 'invalid_version' };
    const rows = readModList(sel.pm).mods;
    const row = rows.find((r) => safeStr(r.name) === name);
    if (!row) return { ok: false, error: 'not_found' };
    row.version = version;
    writeModList(sel.pm, rows);
    return { ok: true };
  }

  remove(name: string, scope = 'all', version = ''): OpResult {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    if (this.deps.runtime.isRunning(sel.item.id))
      return { ok: false, error: 'server_running' };
    const cleanName = safeTrim(name);
    if (!isValidModIdentifier(cleanName)) {
      return { ok: false, error: 'invalid_name' };
    }
    if (this.deps.portal.isBuiltin(cleanName))
      return { ok: false, error: 'builtin' };
    const rows = readModList(sel.pm).mods;
    if (scope === 'version' || scope === 'one') {
      const cleanVersion = safeTrim(version);
      if (!cleanVersion) return { ok: false, error: 'empty_version' };
      if (!isValidModVersion(cleanVersion)) {
        return { ok: false, error: 'invalid_version' };
      }
      const zp = safeJoin(sel.pm.modsDir, `${cleanName}_${cleanVersion}.zip`);
      const dirPath = safeJoin(sel.pm.modsDir, `${cleanName}_${cleanVersion}`);
      const targetPath =
        zp && existsSync(zp)
          ? zp
          : dirPath && existsSync(dirPath)
            ? dirPath
            : '';
      if (!targetPath) return { ok: false, error: 'zip_not_found' };
      rmSync(targetPath, { recursive: true, force: true });
      const remaining = installedModVersions(sel.pm.modsDir, cleanName);
      if (!remaining.length) {
        writeModList(
          sel.pm,
          rows.filter(
            (r) => safeTrim(r.name).toLowerCase() !== cleanName.toLowerCase(),
          ),
        );
      } else {
        const row = rows.find(
          (r) => safeTrim(r.name).toLowerCase() === cleanName.toLowerCase(),
        );
        if (row && row.version === cleanVersion) {
          row.version = latestVersion(remaining);
          writeModList(sel.pm, rows);
        }
      }
    } else {
      let entries: string[] = [];
      try {
        entries = readdirSync(sel.pm.modsDir);
      } catch (err: unknown) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code)
            : '';
        if (code !== 'ENOENT') throw err;
      }
      for (const f of entries) {
        if (modNameFromZip(f).toLowerCase() === cleanName.toLowerCase()) {
          const entryPath = safeJoin(sel.pm.modsDir, f);
          if (entryPath) {
            rmSync(entryPath, { recursive: true, force: true });
          }
        }
      }
      writeModList(
        sel.pm,
        rows.filter(
          (r) => safeTrim(r.name).toLowerCase() !== cleanName.toLowerCase(),
        ),
      );
    }
    return { ok: true };
  }

  uploadArchive(tmpPath: string, name: string, actor = ''): OpResult {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    if (sel.item.blockUpdates) {
      return { ok: false, error: 'updates_blocked_by_instance_setting' };
    }
    if (!existsSync(tmpPath)) return { ok: false, error: 'tmp_not_found' };
    const manifest = readModManifest(tmpPath);
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      typeof manifest.name !== 'string' ||
      !manifest.name.trim() ||
      typeof manifest.version !== 'string' ||
      !manifest.version.trim()
    ) {
      const fallbackName = modNameFromZip(basename(name || tmpPath));
      return {
        ok: false,
        error: 'invalid_mod_archive',
        mod_name: fallbackName,
      };
    }

    const modName = manifest.name.trim();
    const modVersion = manifest.version.trim();
    if (!isValidModIdentifier(modName) || !isValidModVersion(modVersion)) {
      return {
        ok: false,
        error: 'invalid_mod_archive',
        mod_name: modNameFromZip(basename(name || tmpPath)),
      };
    }
    const serverHasSpaceAge = hasSpaceAge(sel.item.serverPath);
    if (!serverHasSpaceAge && manifestRequiresSpaceAge(manifest)) {
      return { ok: false, error: 'requires_space_age', mod_name: modName };
    }

    mkdirSync(sel.pm.modsDir, { recursive: true });
    const final = `${modName}_${modVersion}.zip`;
    const zipPath = safeJoin(sel.pm.modsDir, final);
    if (!zipPath) {
      return {
        ok: false,
        error: 'invalid_mod_archive',
        mod_name: modNameFromZip(basename(name || tmpPath)),
      };
    }

    copyFileSync(tmpPath, zipPath);

    // Clean up any stale duplicate suffixes like mod_1.0.0_1.zip which cause Factorio to crash on boot
    try {
      for (const f of readdirSync(sel.pm.modsDir)) {
        if (
          f !== final &&
          f
            .toLowerCase()
            .startsWith(
              `${modName.toLowerCase()}_${modVersion.toLowerCase()}_`,
            ) &&
          f.toLowerCase().endsWith('.zip')
        ) {
          rmSync(join(sel.pm.modsDir, f), { force: true });
        }
      }
    } catch {
      /* ignore */
    }

    if (this.readRemoveOldZips(sel.item.serverPath)) {
      this.deps.portal.pruneOldZips(modName, modVersion, sel.pm.modsDir);
    }
    ensureModListEntry(sel.pm, modName, true);
    trackModInstallMeta(sel.item.serverPath, [modName], actor, false, 'local');
    const required_dependencies = extractManifestPortalDependencies(
      manifest,
      serverHasSpaceAge,
      (raw) => this.deps.portal.modIdFromInput(raw),
    );
    const installTreeLower = new Set([normalizeModListName(modName)]);
    const conflictEntries = manifestConflictNames(manifest).map(
      (entryName) => ({
        name: entryName,
        is_builtin: isBuiltinModName(entryName),
      }),
    );
    const install_conflicts = buildInstallConflictInfo(
      readModList(sel.pm),
      conflictEntries,
      installTreeLower,
    );
    return {
      ok: true,
      name: modName,
      mod_name: modName,
      kind: 'mod_zip',
      file: final,
      required_dependencies,
      install_conflicts,
      conflicts_to_disable: install_conflicts.map((x) => x.name),
    };
  }

  disableConflicts(names: unknown): OpResult {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    if (this.deps.runtime.isRunning(sel.item.id))
      return { ok: false, error: 'server_running' };
    const list = Array.isArray(names)
      ? names.map((n) => String(n || '').trim()).filter(Boolean)
      : [];
    if (!list.length) return { ok: true, disabled: [] as string[] };
    const disabled = this.deps.modPlan.disableConflictingMods(sel.pm, list);
    return { ok: true, disabled };
  }

  downloadPath(name: string): OpResult {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    const target = String(name || '').trim();
    for (const f of readdirSync(sel.pm.modsDir)) {
      if (f === target || modNameFromZip(f) === target)
        return { ok: true, path: join(sel.pm.modsDir, f), name: f };
    }
    return { ok: false, error: 'not_found' };
  }

  async buildArchive(options?: {
    includeDisabled?: boolean;
    includeSettings?: boolean;
  }): Promise<OpResult> {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    const includeDisabled = options?.includeDisabled !== false;
    const includeSettings = options?.includeSettings === true;

    let enabledNames: Set<string> | null = null;
    if (!includeDisabled) {
      const modList = readModList(sel.pm);
      enabledNames = new Set(
        modList.mods
          .filter((r) => r.enabled !== false)
          .map((r) => safeTrim(r.name).toLowerCase())
          .filter(Boolean),
      );
    }

    const files: ModsArchiveFile[] = [];
    for (const f of readdirSync(sel.pm.modsDir)) {
      if (!f.toLowerCase().endsWith('.zip')) continue;
      if (enabledNames) {
        const modName = safeTrim(modNameFromZip(f)).toLowerCase();
        if (!modName || !enabledNames.has(modName)) continue;
      }
      files.push({ abs: join(sel.pm.modsDir, f), name: f });
    }
    if (includeSettings && existsSync(sel.pm.modSettingsDat)) {
      files.push({
        abs: sel.pm.modSettingsDat,
        name: basename(sel.pm.modSettingsDat),
      });
    }

    this.modsArchiveCache ??= new ModsArchiveCache();
    const path = await this.modsArchiveCache.get(
      `${sel.item.id}|${includeDisabled}|${includeSettings}`,
      files,
    );
    const archiveName = `${safeName(sel.item.name, 'server')}-mods.zip`;
    return { ok: true, path, name: archiveName };
  }

  private readRemoveOldZips(serverPath: string): boolean {
    const sd = loadServerData(serverPath);
    return sd.mod_prefs?.remove_old_zips !== false;
  }
}
