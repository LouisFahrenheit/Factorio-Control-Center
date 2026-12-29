import { Injectable, Optional } from '@nestjs/common';
import AdmZip from 'adm-zip';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  renameSync,
} from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { panelTimestamp } from '../../common/datetime.util';
import {
  buildFccFileEnvelope,
  fccFileKindContainsLabel,
  FCC_FILE_FORMAT,
  parseJsonObject,
  unwrapModpackPayload,
} from '../../common/fcc-file-format';
import { PathsService } from '../../config/paths.service';
import { FccConfigService } from '../../config/fcc-config.service';
import { LocaleService } from '../../locale/locale.service';
import { InstancesService } from '../../instances/instances.service';
import {
  OpResult,
  gameVersion,
  hasSpaceAgeInstalled,
  isErrorResult,
  modNameFromZip,
  readModList,
  readModManifest,
  safeName,
  selectedInstance,
} from '../ops-utils';
import {
  ensureSaOfficialExpansionRows,
  modpackActivateNeedsSpaceAge,
  portalDependencyNames,
  resetServerModsDir,
} from '../mod-deps';
import { ModPortalService } from '../mod-portal/mod-portal.service';
import { ModsJobService } from '../mods/mods-job.service';
import { ModsRollbackService } from '../mods/mods-rollback.service';
import { RuntimeService } from '../runtime.service';
import { ProgramOpsService } from '../program/program-ops.service';
import { trackModInstallMeta } from '../instance-server-data';
import {
  normalizeModUiLang,
  resolveModDisplayTitlesBatch,
} from '../mod-display-titles.util';
import { safeStr, safeTrim } from '../../common/trim.util';

const BUILTIN_MODS = [
  'base',
  'elevated-rails',
  'quality',
  'recycler',
  'space-age',
];

interface ImportManifest {
  mods: string[];
  mod_entries?: { name: string; enabled?: boolean; version?: string }[];
  pending_extra_deps?: string[];
}

@Injectable()
export class ModpacksOpsService {
  constructor(
    private readonly paths: PathsService,
    private readonly instances: InstancesService,
    private readonly runtime: RuntimeService,
    private readonly portal: ModPortalService,
    private readonly modJobs: ModsJobService,
    private readonly program: ProgramOpsService,
    private readonly config: FccConfigService,
    private readonly locale: LocaleService,
    @Optional()
    private readonly modRollbacks?: ModsRollbackService,
  ) {}

  list(): OpResult {
    mkdirSync(this.paths.modpacksDir, { recursive: true });
    const active = this.activeGet();
    const modpacks = readdirSync(this.paths.modpacksDir, {
      withFileTypes: true,
    })
      .filter((d) => d.isDirectory())
      .map((d) => this.summarize(d.name, active));
    return {
      ok: true,
      active,
      modpacks,
      root_dir: this.paths.modpacksDir,
      activate_use_symlinks: this.program.modpackActivateUseSymlinks(),
    };
  }

  get(name: string, uiLangRaw?: string): OpResult {
    const nm = this.validName(name);
    if (!nm) return { ok: false, error: 'invalid_name' };
    const dir = this.dir(nm);
    if (!existsSync(dir)) return { ok: false, error: 'not_found' };
    const info = this.summarize(nm, this.activeGet());
    const mods = this.listModpackMods(nm, dir, uiLangRaw);
    return { ok: true, modpack: { ...info, mods } };
  }

  private listModpackMods(
    name: string,
    dir: string,
    uiLangRaw?: string,
  ): { name: string; display_name: string; version: string }[] {
    const modsDir = join(dir, 'mods');
    let rows: { name: string; display_name: string; version: string }[] = [];
    const fromZips = existsSync(modsDir)
      ? readdirSync(modsDir)
          .filter((f) => f.toLowerCase().endsWith('.zip'))
          .map((f) => {
            const manifest = readModManifest(join(modsDir, f));
            return {
              name: safeStr(
                manifest?.name || f.replace(/_\d+\.\d+\.\d+\.zip$/i, ''),
              ),
              display_name: safeStr(
                manifest?.name || f.replace(/_\d+\.\d+\.\d+\.zip$/i, ''),
              ),
              version: safeStr(manifest?.version),
            };
          })
      : [];
    if (fromZips.length) rows = fromZips;
    else {
      const imp = this.readImportManifest(name);
      if (imp?.mod_entries?.length) {
        rows = imp.mod_entries.map((e) => ({
          name: String(e.name || ''),
          display_name: String(e.name || ''),
          version: String(e.version || '—'),
        }));
      } else {
        const modListPath = join(modsDir, 'mod-list.json');
        if (existsSync(modListPath)) {
          try {
            const data = JSON.parse(readFileSync(modListPath, 'utf-8')) as {
              mods?: { name?: string; version?: string }[];
            };
            for (const row of data.mods || []) {
              const n = String(row?.name || '').trim();
              if (!n || BUILTIN_MODS.includes(n.toLowerCase())) continue;
              rows.push({
                name: n,
                display_name: n,
                version: String(row?.version || '—'),
              });
            }
          } catch {
            /* ignore */
          }
        }
      }
    }
    if (!rows.length) return rows;
    const sel = selectedInstance(this.instances);
    const serverPath = isErrorResult(sel) ? '' : sel.item.serverPath;
    const uiLang = normalizeModUiLang(uiLangRaw, this.config.langCode);
    const titles = resolveModDisplayTitlesBatch({
      serverPath,
      modsDir,
      modNames: rows.map((r) => r.name),
      uiLang,
      translateModNames: this.config.translateModNames,
    });
    return rows.map((r) => ({
      ...r,
      display_name: titles[r.name] || r.display_name,
    }));
  }

  saveCurrent(
    name: string,
    description = '',
    includeSettings = false,
    includeDisabled = false,
  ): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    const nm = this.validName(name);
    if (!nm) return { ok: false, error: 'invalid_name' };
    const modList = readModList(sel.pm);
    const isUserMod = (row: Record<string, unknown>) => {
      const n = safeTrim(row.name).toLowerCase();
      return n && !BUILTIN_MODS.includes(n);
    };
    const isEnabled = (row: Record<string, unknown>) => row.enabled !== false;
    const userModCount = modList.mods.filter(
      (row) => isUserMod(row) && (includeDisabled || isEnabled(row)),
    ).length;
    if (!userModCount) return { ok: false, error: 'empty' };
    const includedModNames = new Set<string>();
    for (const row of modList.mods) {
      const n = safeTrim(row.name).toLowerCase();
      if (!n) continue;
      if (BUILTIN_MODS.includes(n)) {
        includedModNames.add(n);
        continue;
      }
      if (includeDisabled || isEnabled(row)) includedModNames.add(n);
    }
    const dir = this.dir(nm);
    if (existsSync(dir)) return { ok: false, error: 'exists' };
    mkdirSync(join(dir, 'mods'), { recursive: true });
    let copied = 0;
    for (const f of readdirSync(sel.pm.modsDir)) {
      const lower = f.toLowerCase();
      if (lower.endsWith('.zip')) {
        if (!includedModNames.has(modNameFromZip(f).toLowerCase())) continue;
        copyFileSync(join(sel.pm.modsDir, f), join(dir, 'mods', f));
        copied += 1;
        continue;
      }
      if (includeSettings && f === 'mod-settings.dat') {
        copyFileSync(join(sel.pm.modsDir, f), join(dir, 'mods', f));
        copied += 1;
      }
    }
    const modsToWrite = includeDisabled
      ? modList.mods
      : modList.mods.filter((row) => {
          const n = safeTrim(row.name).toLowerCase();
          if (!n) return false;
          if (BUILTIN_MODS.includes(n)) return true;
          return isEnabled(row);
        });
    writeFileSync(
      join(dir, 'mods', 'mod-list.json'),
      JSON.stringify({ mods: modsToWrite }, null, 2) + '\n',
      'utf-8',
    );
    copied += 1;
    writeFileSync(
      join(dir, 'metadata.json'),
      JSON.stringify(
        {
          name: nm,
          description,
          factorio_version: gameVersion(sel.item.serverPath),
          created_at: panelTimestamp(),
          mods_count: copied,
          has_mod_settings: includeSettings,
        },
        null,
        2,
      ) + '\n',
      'utf-8',
    );
    return { ok: true, name: nm, copied };
  }

  activate(name: string, createBackup: boolean, actor = ''): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    if (this.runtime.isRunning(sel.item.id))
      return { ok: false, error: 'server_running' };
    const nm = this.validName(name);
    if (!nm || !existsSync(this.dir(nm)))
      return { ok: false, error: 'not_found' };
    if (this.activeGet() === nm) return { ok: false, error: 'already_active' };
    if (
      !hasSpaceAgeInstalled(sel.item.serverPath) &&
      modpackActivateNeedsSpaceAge(this.dir(nm))
    ) {
      return { ok: false, error: 'modpack_requires_space_age' };
    }
    const installedUserMods = readModList(sel.pm).mods.filter((row) => {
      const n = safeTrim(row.name).toLowerCase();
      return n && !BUILTIN_MODS.includes(n);
    }).length;
    let backup = '';
    if (createBackup && installedUserMods > 0) {
      backup = `backup_${Date.now()}`;
      this.saveCurrent(backup, 'auto-backup before activate', true, true);
    }
    const rollbackHandle = this.modRollbacks?.beginCapture(
      sel.item.id,
      sel.item.serverPath,
      {
        trigger: 'modpack_activate',
        triggerDetail: nm,
        actor: safeTrim(actor) || 'Web',
      },
    );
    try {
      mkdirSync(sel.pm.modsDir, { recursive: true });
      let deleted = 0;
      for (const f of readdirSync(sel.pm.modsDir)) {
        const lower = f.toLowerCase();
        if (
          !lower.endsWith('.zip') &&
          f !== 'mod-list.json' &&
          f !== 'mod-settings.dat'
        )
          continue;
        rmSync(join(sel.pm.modsDir, f), { force: true, recursive: true });
        deleted += 1;
      }
      const src = join(this.dir(nm), 'mods');
      const useCopy = !this.program.modpackActivateUseSymlinks();
      let copied = 0;
      if (existsSync(src)) {
        for (const f of readdirSync(src)) {
          const lower = f.toLowerCase();
          if (
            !lower.endsWith('.zip') &&
            f !== 'mod-list.json' &&
            f !== 'mod-settings.dat'
          )
            continue;
          const from = join(src, f);
          const to = join(sel.pm.modsDir, f);
          if (lower.endsWith('.zip') && !useCopy) {
            try {
              symlinkSync(from, to, 'file');
              copied += 1;
              continue;
            } catch {
              /* fall back to copy */
            }
          }
          copyFileSync(from, to);
          copied += 1;
        }
      }
      if (existsSync(join(src, 'mod-list.json'))) {
        copyFileSync(join(src, 'mod-list.json'), sel.pm.modList);
      } else if (existsSync(sel.pm.modList)) {
        ensureSaOfficialExpansionRows(
          sel.pm.modList,
          hasSpaceAgeInstalled(sel.item.serverPath),
          gameVersion(sel.item.serverPath),
        );
      }
      const modNames = readModList(sel.pm)
        .mods.map((r) => safeTrim(r.name))
        .filter((n) => n && !BUILTIN_MODS.includes(n.toLowerCase()));
      trackModInstallMeta(sel.item.serverPath, modNames, actor, true);
      this.activeSet(nm);
      this.modRollbacks?.commitCapture(rollbackHandle ?? null);
      return {
        ok: true,
        name: nm,
        deleted,
        copied,
        backup,
        used_symlinks: !useCopy,
      };
    } catch (e: unknown) {
      this.modRollbacks?.abortCapture(rollbackHandle ?? null);
      throw e;
    }
  }

  rename(oldName: string, newName: string): OpResult {
    const old = this.validName(oldName);
    const nn = this.validName(newName);
    if (!old || !nn) return { ok: false, error: 'invalid_name' };
    if (!existsSync(this.dir(old))) return { ok: false, error: 'not_found' };
    if (old !== nn && existsSync(this.dir(nn)))
      return { ok: false, error: 'exists' };
    renameSync(this.dir(old), this.dir(nn));
    if (this.activeGet() === old) this.activeSet(nn);
    return { ok: true, name: nn };
  }

  delete(name: string): OpResult {
    const nm = this.validName(name);
    if (!nm || !existsSync(this.dir(nm)))
      return { ok: false, error: 'not_found' };
    rmSync(this.dir(nm), { recursive: true, force: true });
    if (this.activeGet() === nm) this.activeSet('');
    return { ok: true };
  }

  reset(): OpResult {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    if (this.runtime.isRunning(sel.item.id))
      return { ok: false, error: 'server_running' };
    const deleted = resetServerModsDir(sel.item.serverPath);
    this.activeSet('');
    return { ok: true, deleted };
  }

  exportPrepare(
    name: string,
    includeSettings = false,
    description = '',
    format = 'zip',
  ): OpResult {
    const nm = this.validName(name);
    if (!nm || !existsSync(this.dir(nm)))
      return { ok: false, error: 'not_found' };
    const modsDir = join(this.dir(nm), 'mods');
    const modListPath = join(modsDir, 'mod-list.json');
    const metaPath = join(this.dir(nm), 'metadata.json');
    const meta = existsSync(metaPath)
      ? (JSON.parse(readFileSync(metaPath, 'utf-8')) as Record<string, unknown>)
      : {};
    const userMods: { name: string; enabled?: boolean; version?: string }[] =
      [];
    if (existsSync(modListPath)) {
      try {
        const data = JSON.parse(readFileSync(modListPath, 'utf-8')) as {
          mods?: { name?: string; enabled?: boolean; version?: string }[];
        };
        for (const row of data.mods || []) {
          const n = String(row?.name || '').trim();
          if (!n || BUILTIN_MODS.includes(n.toLowerCase())) continue;
          userMods.push({
            name: n,
            enabled: row.enabled !== false,
            version: row.version ? String(row.version) : undefined,
          });
        }
      } catch {
        /* ignore */
      }
    }
    if (!userMods.length) {
      const imp = this.readImportManifest(nm);
      if (imp?.mod_entries?.length) {
        for (const row of imp.mod_entries) userMods.push(row);
      }
    }
    if (!userMods.length && existsSync(modsDir)) {
      for (const f of readdirSync(modsDir)) {
        if (!f.toLowerCase().endsWith('.zip')) continue;
        const m = /^(.+)_(\d+\.\d+\.\d+)\.zip$/i.exec(f);
        if (m?.[1] && !BUILTIN_MODS.includes(m[1].toLowerCase())) {
          userMods.push({
            name: m[1],
            enabled: true,
            version: m[2],
          });
        }
      }
    }
    if (!userMods.length) return { ok: false, error: 'empty' };

    const safeStub =
      nm.replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^\.+|\.+$/g, '') ||
      'modpack';
    const settingsPath = join(modsDir, 'mod-settings.dat');
    const hasSettings = includeSettings && existsSync(settingsPath);

    if (String(format || '').toLowerCase() === 'fcc') {
      const payload: Record<string, unknown> = {
        factorio_version: safeTrim(meta.factorio_version),
        mods: userMods,
      };
      if (hasSettings) {
        payload.mod_settings_b64 =
          readFileSync(settingsPath).toString('base64');
      }

      const localeStrings =
        this.locale.readLang(this.config.langCode) ||
        this.locale.readLang('en') ||
        {};
      const envelope = buildFccFileEnvelope('modpack', nm, payload, {
        description: safeTrim(description || meta.description),
        created_at: panelTimestamp(),
        contains: fccFileKindContainsLabel('modpack', localeStrings),
      });
      const out = join(tmpdir(), `${safeStub}.fcc`);
      writeFileSync(out, JSON.stringify(envelope, null, 2) + '\n', 'utf-8');
      return { ok: true, path: out, name: `${safeStub}.fcc` };
    }

    // Default: format === 'zip' complete ready-made archive
    const zip = new AdmZip();
    const metaPayload: Record<string, unknown> = {
      name: nm,
      description: safeTrim(description || meta.description),
      factorio_version: safeTrim(meta.factorio_version),
      created_at: panelTimestamp(),
      mods_count: userMods.length,
      has_mod_settings: hasSettings,
    };
    zip.addFile(
      'metadata.json',
      Buffer.from(JSON.stringify(metaPayload, null, 2) + '\n', 'utf-8'),
    );

    const modList = {
      mods: [
        { name: 'base', enabled: true },
        ...userMods.map((m) => ({
          name: m.name,
          enabled: m.enabled !== false,
          ...(m.version ? { version: m.version } : {}),
        })),
      ],
    };
    const modListBuf = Buffer.from(
      JSON.stringify(modList, null, 2) + '\n',
      'utf-8',
    );
    zip.addFile('mod-list.json', modListBuf);
    zip.addFile('mods/mod-list.json', modListBuf);

    if (existsSync(modsDir)) {
      for (const f of readdirSync(modsDir)) {
        if (f.toLowerCase().endsWith('.zip')) {
          zip.addLocalFile(join(modsDir, f), 'mods');
        }
      }
    }

    if (hasSettings) {
      zip.addLocalFile(settingsPath, 'mods');
      zip.addLocalFile(settingsPath, '');
    }

    const impManifest: ImportManifest = {
      mods: userMods.map((m) => m.name.trim()),
      mod_entries: userMods,
      pending_extra_deps: [],
    };
    zip.addFile(
      'import.json',
      Buffer.from(JSON.stringify(impManifest, null, 2) + '\n', 'utf-8'),
    );

    const outZip = join(tmpdir(), `${safeStub}.zip`);
    zip.writeZip(outZip);
    return { ok: true, path: outZip, name: `${safeStub}.zip` };
  }

  importPreviewZip(tmpPath: string): OpResult {
    if (!existsSync(tmpPath)) return { ok: false, error: 'tmp_not_found' };
    let zip: AdmZip;
    try {
      zip = new AdmZip(tmpPath);
    } catch {
      return { ok: false, error: 'invalid_zip_archive' };
    }
    const entries = zip.getEntries();
    if (!entries || !entries.length) {
      return { ok: false, error: 'invalid_zip_archive' };
    }

    let metaName = '';
    let metaDesc = '';
    let factorioVersion = '';
    let hasSettings = false;
    let modListMods: { name: string; version?: string; enabled?: boolean }[] =
      [];
    let importEntries: { name: string; version?: string; enabled?: boolean }[] =
      [];
    let fccMods: { name: string; version?: string; enabled?: boolean }[] = [];
    const zipModVersions = new Map<string, string>();

    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const lower = entry.entryName.toLowerCase().replace(/\\/g, '/');
      const baseName = lower.split('/').pop() || '';
      const rawBaseName =
        entry.entryName.replace(/\\/g, '/').split('/').pop() || '';

      if (baseName === 'mod-settings.dat') {
        hasSettings = true;
        continue;
      }

      if (baseName.endsWith('.zip')) {
        const m = /^(.*)_(\d+\.\d+\.\d+(?:\.\d+)?)\.zip$/i.exec(rawBaseName);
        if (m) {
          const modName = m[1].trim();
          const modVer = m[2].trim();
          if (modName && !this.portal.isBuiltin(modName)) {
            zipModVersions.set(modName.toLowerCase(), modVer);
          }
        }
        continue;
      }

      if (
        baseName === 'metadata.json' ||
        baseName === 'mod-list.json' ||
        baseName === 'import.json' ||
        baseName.endsWith('.fcc')
      ) {
        try {
          const parsed = JSON.parse(zip.readAsText(entry)) as Record<
            string,
            unknown
          >;
          if (!parsed || typeof parsed !== 'object') continue;
          if (baseName === 'metadata.json') {
            if (!metaName) metaName = safeTrim(parsed.name);
            if (!metaDesc)
              metaDesc = safeTrim(parsed.description || parsed.desc);
            if (!factorioVersion)
              factorioVersion = safeTrim(parsed.factorio_version);
            if (parsed.has_mod_settings === true) hasSettings = true;
          } else if (
            baseName === 'mod-list.json' &&
            Array.isArray(parsed.mods)
          ) {
            modListMods = parsed.mods
              .map((x) => {
                const obj = x as Record<string, unknown>;
                return {
                  name: safeTrim(obj?.name),
                  version: safeTrim(obj?.version) || undefined,
                  enabled: obj?.enabled !== false,
                };
              })
              .filter((m) => m.name && !this.portal.isBuiltin(m.name));
          } else if (
            baseName === 'import.json' &&
            Array.isArray(parsed.mod_entries)
          ) {
            importEntries = parsed.mod_entries
              .map((x) => {
                const obj = x as Record<string, unknown>;
                return {
                  name: safeTrim(obj?.name),
                  version: safeTrim(obj?.version) || undefined,
                  enabled: obj?.enabled !== false,
                };
              })
              .filter((m) => m.name && !this.portal.isBuiltin(m.name));
          } else if (baseName.endsWith('.fcc')) {
            const payload = unwrapModpackPayload(parsed) || parsed;
            if (!metaName) metaName = safeTrim(payload.name);
            if (!metaDesc)
              metaDesc = safeTrim(parsed.description || payload.description);
            if (!factorioVersion)
              factorioVersion = safeTrim(payload.factorio_version);
            if (
              typeof payload.mod_settings_b64 === 'string' &&
              payload.mod_settings_b64.length > 0
            ) {
              hasSettings = true;
            }
            fccMods = this.userModsFromPayload(payload);
          }
        } catch {
          /* ignore malformed json inside archive */
        }
      }
    }

    const sourceMods =
      importEntries.length > 0
        ? importEntries
        : fccMods.length > 0
          ? fccMods
          : modListMods;

    const merged = new Map<
      string,
      { name: string; version: string; enabled: boolean }
    >();
    for (const m of sourceMods) {
      const key = m.name.toLowerCase();
      merged.set(key, {
        name: m.name,
        version: m.version || zipModVersions.get(key) || '',
        enabled: m.enabled !== false,
      });
    }
    for (const [key, ver] of zipModVersions.entries()) {
      if (!merged.has(key)) {
        const rawEntry = entries.find((e) => {
          const b = e.entryName.replace(/\\/g, '/').split('/').pop() || '';
          return b.toLowerCase().startsWith(`${key}_`);
        });
        const rawBase =
          rawEntry?.entryName.replace(/\\/g, '/').split('/').pop() || key;
        const m = /^(.*)_(\d+\.\d+\.\d+(?:\.\d+)?)\.zip$/i.exec(rawBase);
        merged.set(key, {
          name: m ? m[1].trim() : key,
          version: ver,
          enabled: true,
        });
      }
    }

    return {
      ok: true,
      name: metaName,
      description: metaDesc,
      factorio_version: factorioVersion,
      has_settings: hasSettings,
      mods: Array.from(merged.values()),
    };
  }

  importUpload(tmpPath: string, name: string, applySettings = false): OpResult {
    const nm = this.validName(name);
    if (!nm) return { ok: false, error: 'invalid_name' };
    if (!existsSync(tmpPath)) return { ok: false, error: 'tmp_not_found' };
    if (existsSync(this.dir(nm))) return { ok: false, error: 'exists' };

    const raw = readFileSync(tmpPath);
    if (this.looksLikeJsonFile(raw)) {
      return this.importUploadJson(raw.toString('utf-8'), nm, applySettings);
    }
    return this.importUploadZip(tmpPath, nm);
  }

  private modIdFromInput(raw: string): string {
    if (typeof this.portal.modIdFromInput === 'function') {
      return this.portal.modIdFromInput(raw);
    }
    return safeTrim(raw).split('@')[0]?.trim() || '';
  }

  private pinnedModVersionsMap(imp: ImportManifest): Map<string, string> {
    const map = new Map<string, string>();
    for (const entry of imp.mod_entries || []) {
      const id = this.modIdFromInput(String(entry?.name || ''));
      const ver = safeTrim(entry?.version);
      if (id && ver) map.set(id.toLowerCase(), ver);
    }
    return map;
  }

  async importDownloadPlan(
    name: string,
    versionModeRaw = '',
    targetGameVersionRaw = '',
  ): Promise<OpResult> {
    const nm = this.validName(name);
    if (!nm || !existsSync(this.dir(nm)))
      return { ok: false, error: 'not_found' };
    const imp = this.ensureImportManifest(nm);
    if (!imp?.mods?.length)
      return {
        ok: true,
        dependencies: [],
        requires_confirmation: false,
        mods_with_versions: [],
      };

    const exactMode =
      String(versionModeRaw || '')
        .trim()
        .toLowerCase() === 'exact';
    const pinned = this.pinnedModVersionsMap(imp);
    const sel = selectedInstance(this.instances);
    const serverPath = !isErrorResult(sel) ? sel.item.serverPath : undefined;
    const overrideGv = safeTrim(targetGameVersionRaw) || undefined;
    const gv = overrideGv || (serverPath ? gameVersion(serverPath) : undefined);

    const planned = new Set(
      imp.mods
        .map((m) =>
          String(m || '')
            .trim()
            .toLowerCase(),
        )
        .filter(Boolean),
    );
    const extra: string[] = [];
    for (const mod of imp.mods) {
      const id = this.modIdFromInput(String(mod || ''));
      if (!id || this.portal.isBuiltin(id.toLowerCase())) continue;
      const exactVer = exactMode ? pinned.get(id.toLowerCase()) : undefined;
      try {
        const meta = await this.portal.fetchFull(id);
        let rel = this.portal.resolveRelease(meta, {
          ...(exactVer ? { version: exactVer } : {}),
          serverPath: overrideGv ? undefined : serverPath,
          gameVersion: gv,
        });
        if (!rel && exactVer) {
          rel = this.portal.resolveRelease(meta, { version: exactVer });
        }
        for (const dep of portalDependencyNames(rel)) {
          const depName = this.portal.modIdFromInput(dep);
          const depKey = depName.toLowerCase();
          if (!depName || this.portal.isBuiltin(depKey) || planned.has(depKey))
            continue;
          if (!extra.some((x) => x.toLowerCase() === depKey))
            extra.push(depName);
        }
      } catch {
        /* skip mod on portal errors */
      }
    }
    imp.pending_extra_deps = extra;
    this.writeImportManifest(nm, imp);
    const modsWithVersions = [...imp.mods, ...extra]
      .map((m) => {
        const id = this.portal.modIdFromInput(String(m || ''));
        if (!id || this.portal.isBuiltin(id.toLowerCase())) return '';
        const exactVer = exactMode ? pinned.get(id.toLowerCase()) : undefined;
        return exactVer ? `${id}@${exactVer}` : id;
      })
      .filter(Boolean);
    return {
      ok: true,
      dependencies: extra,
      requires_confirmation: extra.length > 0,
      mods_with_versions: modsWithVersions,
    };
  }

  importAppendDependencies(name: string): OpResult {
    const nm = this.validName(name);
    if (!nm || !existsSync(this.dir(nm)))
      return { ok: false, error: 'not_found' };
    const imp = this.readImportManifest(nm);
    if (!imp) return { ok: false, error: 'not_found' };
    const added: string[] = [];
    for (const dep of imp.pending_extra_deps || []) {
      const d = String(dep || '').trim();
      const key = d.toLowerCase();
      if (
        !d ||
        imp.mods.some(
          (m) =>
            String(m || '')
              .trim()
              .toLowerCase() === key,
        )
      )
        continue;
      imp.mods.push(d);
      added.push(d);
    }
    imp.pending_extra_deps = [];
    this.writeImportManifest(nm, imp);
    return { ok: true, added, count: added.length };
  }

  importStartDownload(
    name: string,
    params: Record<string, unknown> = {},
  ): OpResult {
    const nm = this.validName(name);
    if (!nm || !existsSync(this.dir(nm)))
      return { ok: false, error: 'not_found' };
    const imp = this.ensureImportManifest(nm);
    if (!imp?.mods?.length) return { ok: false, error: 'no_mods' };
    const exactMode = safeTrim(params.version_mode).toLowerCase() === 'exact';
    const pinned: Map<string, string> = exactMode
      ? this.pinnedModVersionsMap(imp)
      : new Map<string, string>();
    const modsForJob = imp.mods.map((m) => {
      const id = this.modIdFromInput(String(m || ''));
      const ver = exactMode && id ? pinned.get(id.toLowerCase()) : undefined;
      return ver ? `${id}@${ver}` : m;
    });
    const modsDir = join(this.dir(nm), 'mods');
    mkdirSync(modsDir, { recursive: true });
    return this.modJobs.start('import_modpack', {
      mods: modsForJob,
      mods_dir: modsDir,
      modpack_name: nm,
      remove_old_zips: params.remove_old_zips !== false,
      allow_requires_game_update: !!params.allow_requires_game_update,
      version_mode: exactMode ? 'exact' : 'latest',
      target_game_version: safeTrim(params.target_game_version) || undefined,
    });
  }

  private importUploadJson(
    raw: string,
    nm: string,
    applySettings: boolean,
  ): OpResult {
    const parsed = parseJsonObject(raw);
    if (!parsed) return { ok: false, error: 'invalid_format' };
    if (parsed.format !== FCC_FILE_FORMAT || parsed.kind !== 'modpack') {
      return { ok: false, error: 'invalid_format' };
    }
    const payload = unwrapModpackPayload(parsed);
    if (!payload) return { ok: false, error: 'invalid_format' };

    const userMods = this.userModsFromPayload(payload);
    if (!userMods.length) return { ok: false, error: 'no_mods' };

    const packDir = this.dir(nm);
    const modsDir = join(packDir, 'mods');
    mkdirSync(modsDir, { recursive: true });

    const desc = safeTrim(parsed.description || payload.description);
    const fv = safeTrim(payload.factorio_version);
    const hasSettings =
      applySettings &&
      typeof payload.mod_settings_b64 === 'string' &&
      payload.mod_settings_b64.length > 0;

    writeFileSync(
      join(packDir, 'metadata.json'),
      JSON.stringify(
        {
          name: nm,
          description: desc,
          factorio_version: fv,
          created_at: panelTimestamp(),
          mods_count: 0,
          has_mod_settings: hasSettings,
        },
        null,
        2,
      ) + '\n',
      'utf-8',
    );

    const manifest: ImportManifest = {
      mods: userMods.map((m) => m.name.trim()),
      mod_entries: userMods,
      pending_extra_deps: [],
    };
    this.writeImportManifest(nm, manifest);

    const modList = {
      mods: [
        { name: 'base', enabled: true },
        ...userMods.map((m) => ({
          name: m.name,
          enabled: m.enabled !== false,
          ...(m.version ? { version: m.version } : {}),
        })),
      ],
    };
    writeFileSync(
      join(modsDir, 'mod-list.json'),
      JSON.stringify(modList, null, 2) + '\n',
      'utf-8',
    );

    if (hasSettings) {
      writeFileSync(
        join(modsDir, 'mod-settings.dat'),
        Buffer.from(String(payload.mod_settings_b64), 'base64'),
      );
    }

    return {
      ok: true,
      name: nm,
      user_mods_count: userMods.length,
      applied_settings: hasSettings,
    };
  }

  private importUploadZip(tmpPath: string, nm: string): OpResult {
    let zip: AdmZip;
    try {
      zip = new AdmZip(tmpPath);
    } catch {
      return { ok: false, error: 'invalid_zip_archive' };
    }

    const entries = zip.getEntries();
    if (!entries || !entries.length) {
      return { ok: false, error: 'invalid_zip_archive' };
    }

    interface FoundManifest {
      entry: AdmZip.IZipEntry;
      kind: 'metadata' | 'mod-list' | 'fcc' | 'import' | 'manifest';
      parsed: Record<string, unknown>;
    }

    let foundManifest: FoundManifest | null = null;

    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const lower = entry.entryName.toLowerCase().replace(/\\/g, '/');
      const baseName = lower.split('/').pop() || '';

      if (
        baseName === 'metadata.json' ||
        baseName === 'mod-list.json' ||
        baseName === 'import.json' ||
        baseName === 'manifest.json' ||
        baseName.endsWith('.fcc')
      ) {
        try {
          const text = zip.readAsText(entry);
          const parsed = JSON.parse(text) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object') {
            if (baseName.endsWith('.fcc')) {
              if (
                parsed.format === FCC_FILE_FORMAT ||
                parsed.kind === 'modpack' ||
                Array.isArray(parsed.mods)
              ) {
                foundManifest = { entry, kind: 'fcc', parsed };
                break;
              }
            } else if (baseName === 'mod-list.json') {
              if (Array.isArray(parsed.mods)) {
                foundManifest = { entry, kind: 'mod-list', parsed };
              }
            } else if (baseName === 'import.json') {
              if (
                Array.isArray(parsed.mods) ||
                Array.isArray(parsed.mod_entries)
              ) {
                foundManifest = { entry, kind: 'import', parsed };
              }
            } else if (baseName === 'metadata.json') {
              if (
                parsed.name ||
                parsed.factorio_version ||
                parsed.mods_count !== undefined ||
                Array.isArray(parsed.mods)
              ) {
                foundManifest = { entry, kind: 'metadata', parsed };
                break;
              }
            } else if (baseName === 'manifest.json') {
              foundManifest = { entry, kind: 'manifest', parsed };
            }
          }
        } catch {
          // not valid json, keep looking
        }
      }
    }

    if (!foundManifest) {
      return { ok: false, error: 'modpack_upload_missing_manifest' };
    }

    const packDir = this.dir(nm);
    mkdirSync(packDir, { recursive: true });

    try {
      zip.extractAllTo(packDir, true);

      // Unwrap if everything was extracted into a single top-level folder
      const topItems = readdirSync(packDir);
      if (
        topItems.length === 1 &&
        statSync(join(packDir, topItems[0])).isDirectory() &&
        topItems[0] !== 'mods'
      ) {
        const nestedDir = join(packDir, topItems[0]);
        const nestedItems = readdirSync(nestedDir);
        for (const item of nestedItems) {
          renameSync(join(nestedDir, item), join(packDir, item));
        }
        rmSync(nestedDir, { recursive: true, force: true });
      }

      const modsDir = join(packDir, 'mods');
      mkdirSync(modsDir, { recursive: true });

      // Move any .zip mods or mod-settings.dat from root to mods/
      for (const item of readdirSync(packDir)) {
        if (item === 'mods') continue;
        const itemLower = item.toLowerCase();
        if (itemLower.endsWith('.zip') || itemLower === 'mod-settings.dat') {
          const src = join(packDir, item);
          const dst = join(modsDir, item);
          if (!existsSync(dst)) {
            renameSync(src, dst);
          } else {
            rmSync(src, { force: true });
          }
        }
      }

      // Ensure mod-list.json is in mods/
      const rootModList = join(packDir, 'mod-list.json');
      const innerModList = join(modsDir, 'mod-list.json');
      if (existsSync(rootModList) && !existsSync(innerModList)) {
        copyFileSync(rootModList, innerModList);
      }

      // Ensure metadata.json exists in packDir
      const metaPath = join(packDir, 'metadata.json');
      if (!existsSync(metaPath)) {
        const desc = safeTrim(
          foundManifest.parsed.description || foundManifest.parsed.desc,
        );
        const fv = safeTrim(foundManifest.parsed.factorio_version);
        writeFileSync(
          metaPath,
          JSON.stringify(
            {
              name: nm,
              description: desc,
              factorio_version: fv,
              created_at: panelTimestamp(),
              mods_count: 0,
              has_mod_settings: existsSync(join(modsDir, 'mod-settings.dat')),
            },
            null,
            2,
          ) + '\n',
          'utf-8',
        );
      }

      this.ensureImportManifest(nm);
      const imp = this.readImportManifest(nm);
      const count = imp?.mods?.length || 0;

      let localZipsCount = 0;
      if (existsSync(modsDir)) {
        localZipsCount = readdirSync(modsDir).filter((f) =>
          f.toLowerCase().endsWith('.zip'),
        ).length;
      }

      // Update metadata mods_count and settings flag
      if (existsSync(metaPath)) {
        try {
          const currentMeta = JSON.parse(readFileSync(metaPath, 'utf-8')) as {
            mods_count?: number;
            name?: string;
            has_mod_settings?: boolean;
            [key: string]: unknown;
          };
          currentMeta.mods_count = localZipsCount || count;
          currentMeta.name = nm;
          if (existsSync(join(modsDir, 'mod-settings.dat'))) {
            currentMeta.has_mod_settings = true;
          }
          writeFileSync(
            metaPath,
            JSON.stringify(currentMeta, null, 2) + '\n',
            'utf-8',
          );
        } catch {
          /* ignore */
        }
      }

      return {
        ok: true,
        name: nm,
        user_mods_count: localZipsCount || count,
        applied_settings: existsSync(join(modsDir, 'mod-settings.dat')),
        has_local_zips: localZipsCount > 0,
      };
    } catch (e) {
      rmSync(packDir, { recursive: true, force: true });
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  private looksLikeJsonFile(raw: Buffer): boolean {
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) continue;
      return c === 0x7b; // '{'
    }
    return false;
  }

  private userModsFromPayload(
    payload: Record<string, unknown>,
  ): { name: string; enabled?: boolean; version?: string }[] {
    const mods = Array.isArray(payload.mods) ? payload.mods : [];
    const out: { name: string; enabled?: boolean; version?: string }[] = [];
    for (const row of mods) {
      if (!row || typeof row !== 'object') continue;
      const rec = row as Record<string, unknown>;
      const name = safeTrim(rec.name);
      if (!name || BUILTIN_MODS.includes(name.toLowerCase())) continue;
      out.push({
        name,
        enabled: rec.enabled !== false,
        version: rec.version ? safeStr(rec.version) : undefined,
      });
    }
    return out;
  }

  private importManifestPath(name: string): string {
    return join(this.dir(name), 'import.json');
  }

  private readImportManifest(name: string): ImportManifest | null {
    const p = this.importManifestPath(name);
    if (!existsSync(p)) return null;
    try {
      const data = JSON.parse(readFileSync(p, 'utf-8')) as ImportManifest;
      if (!Array.isArray(data.mods)) data.mods = [];
      return data;
    } catch {
      return null;
    }
  }

  private ensureImportManifest(name: string): ImportManifest | null {
    const existing = this.readImportManifest(name);
    if (existing?.mods?.length) return existing;

    const modsDir = join(this.dir(name), 'mods');
    const mods: string[] = [];
    const modListPath = join(modsDir, 'mod-list.json');
    if (existsSync(modListPath)) {
      try {
        const data = JSON.parse(readFileSync(modListPath, 'utf-8')) as {
          mods?: { name?: string }[];
        };
        for (const row of data.mods || []) {
          const n = String(row?.name || '').trim();
          if (n && !BUILTIN_MODS.includes(n.toLowerCase())) mods.push(n);
        }
      } catch {
        /* ignore */
      }
    }
    if (!mods.length && existsSync(modsDir)) {
      for (const f of readdirSync(modsDir)) {
        if (!f.toLowerCase().endsWith('.zip')) continue;
        const m = /^(.+)_(\d+\.\d+\.\d+)\.zip$/i.exec(f);
        if (m?.[1] && !BUILTIN_MODS.includes(m[1].toLowerCase()))
          mods.push(m[1]);
      }
    }
    const unique = [...new Set(mods.map((m) => m.trim()).filter(Boolean))];
    if (!unique.length) return existing;

    const manifest: ImportManifest = { mods: unique, pending_extra_deps: [] };
    this.writeImportManifest(name, manifest);
    return manifest;
  }

  private writeImportManifest(name: string, data: ImportManifest): void {
    writeFileSync(
      this.importManifestPath(name),
      JSON.stringify(data, null, 2) + '\n',
      'utf-8',
    );
  }

  private summarize(name: string, active: string): Record<string, unknown> {
    const dir = this.dir(name);
    const metaPath = join(dir, 'metadata.json');
    const meta = existsSync(metaPath)
      ? (JSON.parse(readFileSync(metaPath, 'utf-8')) as Record<string, unknown>)
      : {};
    const modsDir = join(dir, 'mods');
    let modsCount = 0;
    let sizeBytes = 0;
    if (existsSync(modsDir)) {
      const files = readdirSync(modsDir);
      for (const f of files) {
        const lower = f.toLowerCase();
        if (lower.endsWith('.zip')) {
          modsCount++;
          try {
            const st = statSync(join(modsDir, f));
            sizeBytes += st.size;
          } catch {
            // ignore
          }
        } else if (lower === 'mod-settings.dat' || lower === 'mod-list.json') {
          try {
            const st = statSync(join(modsDir, f));
            sizeBytes += st.size;
          } catch {
            // ignore
          }
        }
      }
    }
    return {
      name,
      active: active === name,
      mods_count: modsCount,
      requires_space_age: modpackActivateNeedsSpaceAge(dir),
      ...meta,
      size_bytes:
        typeof meta.size_bytes === 'number' && meta.size_bytes > 0
          ? meta.size_bytes
          : sizeBytes,
    };
  }

  private validName(name: string): string {
    const n = safeName(name);
    return /^[\p{L}\p{N}_.\-() ]+$/u.test(n) && n ? n : '';
  }

  private dir(name: string): string {
    return join(this.paths.modpacksDir, name);
  }

  private activePath(): string {
    const id = this.instances.getSelectedId() || 'global';
    return join(this.paths.modpacksDir, `.active-${id}.txt`);
  }

  private activeGet(): string {
    try {
      return existsSync(this.activePath())
        ? readFileSync(this.activePath(), 'utf-8').trim()
        : '';
    } catch {
      return '';
    }
  }

  private activeSet(name: string): void {
    mkdirSync(this.paths.modpacksDir, { recursive: true });
    writeFileSync(this.activePath(), name, 'utf-8');
  }
}
