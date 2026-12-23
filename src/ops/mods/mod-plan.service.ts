import { Injectable, Optional } from '@nestjs/common';
import { existsSync } from 'fs';
import { join } from 'path';
import {
  readModList,
  readModManifest,
  installedModVersions,
  latestVersion,
  hasSpaceAge,
  gameVersion,
  writeModList,
} from '../ops-utils';
import {
  ModPortalService,
  type ModPortalReleaseItem,
} from '../mod-portal/mod-portal.service';
import {
  normalizeModListName,
  portalDependencyNames,
  portalDependencySpecs,
  portalRecommendedDependencyNames,
  releaseConflictNames,
  releaseRequiresSpaceAge,
  disableModListEntriesByName,
  buildInstallConflictInfo,
  isBuiltinModName,
  isModFactorioVersionIncompatible,
  satisfiesAllModVersionConstraints,
  type ModInstallConflictInfo,
  type ModVersionConstraint,
} from '../mod-deps';
import { PathManager } from '../path-manager';
import {
  firstPlanItemRequiringNewerGame,
  gameBelowModFactorioReq,
  type ModGameUpgradeHint,
} from './mod-game-req';
import {
  normalizeModUiLang,
  resolveModDisplayTitlesBatch,
} from '../mod-display-titles.util';
import { FccConfigService } from '../../config/fcc-config.service';
import { safeTrim } from '../../common/trim.util';

export interface ModPlanItem {
  name: string;
  release: Record<string, unknown>;
  version: string;
  local_version: string;
}

export interface ModInstallPlanResult {
  ok: true;
  mod: string;
  dependencies: string[];
  to_install: { name: string; local_version: string; portal_version: string }[];
  requires_confirmation: boolean;
  version: string;
  selected_version?: string;
  available_portal_versions?: ModPortalReleaseItem[];
  game_version: string;
  mods_needing_game_update: ModGameUpgradeHint[];
  requires_game_update_confirmation: boolean;
  conflicts_to_disable: string[];
  requires_conflict_confirmation: boolean;
  install_conflicts: ModInstallConflictInfo[];
  recommended?: string[];
  titles?: Record<string, string>;
}

export interface ModPlanLogHooks {
  onSkipped?: (name: string, localVersion: string) => void;
  onFailed?: (name: string, error: string) => void;
  onSkippedRequiresGame?: (
    name: string,
    required: string,
    current: string,
    blockedDep?: string,
  ) => void;
  cancelCheck?: () => void;
}

@Injectable()
export class ModPlanService {
  constructor(
    private readonly portal: ModPortalService,
    @Optional() private readonly config?: FccConfigService,
  ) {}

  modBlockedWithoutSpaceAge(
    serverPath: string,
    release: Record<string, unknown>,
  ): boolean {
    return !hasSpaceAge(serverPath) && releaseRequiresSpaceAge(release);
  }

  private localModIncompatibleWithServer(
    modsDir: string,
    modName: string,
    localVer: string,
    serverPath: string,
  ): boolean {
    if (!localVer || !modsDir || !serverPath) return false;
    const gv = gameVersion(serverPath);
    if (!gv) return false;
    const zipPath = join(modsDir, `${modName}_${localVer}.zip`);
    if (!existsSync(zipPath)) return false;
    const manifest = readModManifest(zipPath);
    return isModFactorioVersionIncompatible(manifest?.factorio_version, gv);
  }

  private async hasCompatibleReleaseTree(
    modName: string,
    constraints: readonly ModVersionConstraint[],
    options: { serverPath?: string; gameVersion?: string },
    depth: number,
    visited: Set<string>,
  ): Promise<boolean> {
    const key = modName.toLowerCase();
    if (!key || this.portal.isBuiltin(modName) || visited.has(key)) return true;
    if (typeof this.portal.listCompatibleReleases !== 'function') return true;

    let meta: Record<string, unknown>;
    try {
      meta = await this.portal.fetchFull(modName);
    } catch {
      return true;
    }

    const candidates = this.portal
      .listCompatibleReleases(meta, {
        serverPath: options.serverPath,
        gameVersion: options.gameVersion,
        versionConstraints: constraints,
      })
      .slice(0, 12);

    if (candidates.length === 0) return false;
    if (depth >= 4) return true;

    const nextVisited = new Set(visited);
    nextVisited.add(key);

    for (const cand of candidates) {
      const depSpecs = portalDependencySpecs(cand).filter(
        (d) => d.name && !this.portal.isBuiltin(d.name),
      );
      if (depSpecs.length === 0) return true;
      let allOk = true;
      for (const dep of depSpecs) {
        const ok = await this.hasCompatibleReleaseTree(
          dep.name,
          dep.constraints,
          options,
          depth + 1,
          nextVisited,
        );
        if (!ok) {
          allOk = false;
          break;
        }
      }
      if (allOk) return true;
    }
    return false;
  }

  private async resolveCompatibleReleaseForTree(
    modName: string,
    meta: Record<string, unknown>,
    options: {
      serverPath?: string;
      gameVersion?: string;
      versionConstraints?: readonly ModVersionConstraint[];
    },
  ): Promise<Record<string, unknown> | null> {
    if (typeof this.portal.listCompatibleReleases !== 'function') return null;
    if (!options.serverPath && !options.gameVersion) return null;

    const candidates = this.portal
      .listCompatibleReleases(meta, {
        serverPath: options.serverPath,
        gameVersion: options.gameVersion,
        versionConstraints: options.versionConstraints,
      })
      .slice(0, 12);

    if (candidates.length <= 1) return candidates[0] ?? null;

    const visited = new Set<string>([modName.toLowerCase()]);
    for (const cand of candidates) {
      const depSpecs = portalDependencySpecs(cand).filter(
        (d) => d.name && !this.portal.isBuiltin(d.name),
      );
      if (depSpecs.length === 0) return cand;
      let allOk = true;
      for (const dep of depSpecs) {
        const ok = await this.hasCompatibleReleaseTree(
          dep.name,
          dep.constraints,
          options,
          1,
          visited,
        );
        if (!ok) {
          allOk = false;
          break;
        }
      }
      if (allOk) return cand;
    }
    return null;
  }

  async portalVersionsForMod(
    name: string,
    options?: {
      version?: string;
      serverPath?: string;
      gameVersion?: string;
      versionConstraints?: readonly ModVersionConstraint[];
    },
  ): Promise<
    | {
        ok: true;
        version: string;
        release: Record<string, unknown>;
        title?: string;
        meta?: Record<string, unknown>;
      }
    | { ok: false; error: string }
  > {
    try {
      const meta = await this.portal.fetchFull(name);
      let rel: Record<string, unknown> | null = null;
      if (!options?.version && (options?.serverPath || options?.gameVersion)) {
        rel = await this.resolveCompatibleReleaseForTree(name, meta, options);
      }
      if (!rel) {
        rel = this.portal.resolveRelease(meta, options);
      }
      if (!rel) return { ok: false, error: 'no_release' };
      const title =
        typeof meta.title === 'string' && meta.title.trim()
          ? meta.title.trim()
          : undefined;
      return {
        ok: true,
        version: safeTrim(rel.version),
        release: rel,
        title,
        meta,
      };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Walk dependency tree — Python ``_mj_plan_install``. */
  async planInstall(
    serverPath: string,
    modsDir: string,
    rootModInput: string,
    rootVersion?: string,
    gameVersionOverride?: string,
  ): Promise<ModPlanItem[]> {
    const parsed = this.portal.parseModInput(rootModInput);
    const rootModId = parsed.modName;
    const targetVersion = rootVersion || parsed.version;
    const gvOverride = safeTrim(gameVersionOverride) || undefined;

    const seen = new Set<string>();
    const plan: ModPlanItem[] = [];

    const walk = async (
      name: string,
      isRoot = false,
      constraints?: readonly ModVersionConstraint[],
    ): Promise<void> => {
      const n = String(name || '').trim();
      const key = n.toLowerCase();
      if (!n || seen.has(key) || this.portal.isBuiltin(n)) return;
      seen.add(key);

      const pv = await this.portalVersionsForMod(n, {
        version: isRoot ? targetVersion : undefined,
        serverPath: gvOverride ? undefined : serverPath,
        gameVersion: gvOverride,
        versionConstraints: !isRoot ? constraints : undefined,
      });
      if (!pv.ok) {
        const isInstalled = installedModVersions(modsDir, n).length > 0;
        if (isInstalled && n !== rootModId) {
          return;
        }
        const err = new Error(
          String(pv.error || `portal_error:${n}`),
        ) as Error & { errorKey?: string; errorArgs?: unknown[] };
        throw err;
      }
      if (this.modBlockedWithoutSpaceAge(serverPath, pv.release)) {
        const err = new Error('requires_space_age') as Error & {
          errorKey?: string;
          errorArgs?: unknown[];
        };
        err.errorKey = 'mod_requires_space_age';
        err.errorArgs = [n];
        throw err;
      }

      const installedVers = installedModVersions(modsDir, n);
      const localVer = latestVersion(installedVers) || '';
      const localIncompatible =
        Boolean(localVer) &&
        (this.localModIncompatibleWithServer(
          modsDir,
          n,
          localVer,
          serverPath,
        ) ||
          (Boolean(constraints?.length) &&
            !satisfiesAllModVersionConstraints(localVer, constraints)));
      const need =
        isRoot && targetVersion
          ? !installedVers.includes(targetVersion)
          : !localVer ||
            this.portal.versionNewer(pv.version, localVer) ||
            (localIncompatible && localVer !== pv.version);
      if (need) {
        plan.push({
          name: n,
          release: pv.release,
          version: pv.version,
          local_version: localVer,
        });
      }

      const depSpecs = portalDependencySpecs(pv.release).filter(
        (d) => d.name && !this.portal.isBuiltin(d.name),
      );

      await Promise.all(
        depSpecs.map((dep) => walk(dep.name, false, dep.constraints)),
      );
    };

    await walk(rootModId, true);
    return plan;
  }

  mergePlanItems(items: ModPlanItem[]): ModPlanItem[] {
    const merged = new Map<string, ModPlanItem>();
    const order: string[] = [];
    for (const item of items) {
      const n = String(item.name || '').trim();
      if (!n) continue;
      const prev = merged.get(n);
      if (!prev) {
        merged.set(n, { ...item });
        order.push(n);
        continue;
      }
      if (this.portal.versionNewer(item.version, prev.version))
        merged.set(n, { ...item });
    }
    return order.map((n) => merged.get(n)!);
  }

  async planInstallMany(
    serverPath: string,
    modsDir: string,
    roots: (string | { name: string; version?: string })[],
    gameVersionOverride?: string,
  ): Promise<ModPlanItem[]> {
    const merged: ModPlanItem[] = [];
    for (const root of roots) {
      const raw = typeof root === 'string' ? root : root.name;
      const parsed = this.portal.parseModInput(raw);
      const modName = parsed.modName;
      const ver =
        typeof root === 'object' && root.version
          ? root.version
          : parsed.version;
      const sub = await this.planInstall(
        serverPath,
        modsDir,
        modName,
        ver,
        gameVersionOverride,
      );
      merged.push(...sub);
    }
    return this.mergePlanItems(merged);
  }

  /** Python ``_op_mods_install_plan`` / ``_walk`` for a single mod. */
  async installPlanDetail(
    pm: PathManager,
    modId: string,
    requestedVersion?: string,
    uiLangRaw?: string,
  ): Promise<
    ModInstallPlanResult | { ok: false; error: string; mod?: string }
  > {
    const parsed = this.portal.parseModInput(modId);
    const id = parsed.modName;
    const targetVersion = requestedVersion || parsed.version;
    if (!this.portal.isValidPortalModId(id))
      return { ok: false, error: 'invalid_mod_id' };
    if (this.portal.isBuiltin(id)) return { ok: false, error: 'builtin' };

    const seen = new Set<string>();
    const titlesMap = new Map<string, string>();
    const depsRequired: string[] = [];
    const toInstall: ModInstallPlanResult['to_install'] = [];
    const needGameUpgrade = new Map<string, ModGameUpgradeHint>();
    const conflictTargets = new Map<
      string,
      { name: string; is_builtin: boolean }
    >();
    const installTree = new Set<string>();
    const recommendedMods = new Set<string>();
    let rootAvailableReleases: ModPortalReleaseItem[] = [];

    const noteConflict = (raw: string): void => {
      const name = String(raw || '').trim();
      if (!name) return;
      const key = normalizeModListName(name);
      if (key === 'base') return;
      if (!conflictTargets.has(key)) {
        conflictTargets.set(key, { name, is_builtin: isBuiltinModName(name) });
      }
    };

    const walk = async (
      name: string,
      isRoot = false,
      constraints?: readonly ModVersionConstraint[],
    ): Promise<{ ok: true } | { ok: false; error: string; mod?: string }> => {
      const n = String(name || '').trim();
      const key = n.toLowerCase();
      if (!n || seen.has(key) || this.portal.isBuiltin(n)) return { ok: true };
      seen.add(key);
      installTree.add(normalizeModListName(n));

      const pv = await this.portalVersionsForMod(n, {
        version: isRoot ? targetVersion : undefined,
        serverPath: pm.serverPath,
        versionConstraints: !isRoot ? constraints : undefined,
      });
      if (!pv.ok) {
        const isInstalled = installedModVersions(pm.modsDir, n).length > 0;
        if (isInstalled && n !== id) {
          return { ok: true };
        }
        return { ok: false, error: String(pv.error || 'portal_error'), mod: n };
      }
      if (isRoot && pv.meta) {
        rootAvailableReleases = this.portal.listReleasesSummary(
          pv.meta,
          pm.serverPath,
        );
      }
      if (pv.title) {
        titlesMap.set(n, pv.title);
      }
      if (this.modBlockedWithoutSpaceAge(pm.serverPath, pv.release)) {
        return { ok: false, error: 'requires_space_age', mod: n };
      }

      for (const conflict of releaseConflictNames(pv.release)) {
        noteConflict(conflict);
      }

      const localVer = latestVersion(installedModVersions(pm.modsDir, n)) || '';
      const localIncompatible =
        Boolean(localVer) &&
        (this.localModIncompatibleWithServer(
          pm.modsDir,
          n,
          localVer,
          pm.serverPath,
        ) ||
          (Boolean(constraints?.length) &&
            !satisfiesAllModVersionConstraints(localVer, constraints)));
      const need =
        isRoot && targetVersion
          ? localVer !== targetVersion
          : !localVer ||
            this.portal.versionNewer(pv.version, localVer) ||
            (localIncompatible && localVer !== pv.version);
      if (need) {
        const { below, current, required } = gameBelowModFactorioReq(
          pm.serverPath,
          pv.release,
        );
        if (below) {
          needGameUpgrade.set(n, {
            name: n,
            current_factorio: current,
            required_factorio: required,
          });
        }
        toInstall.push({
          name: n,
          local_version: localVer,
          portal_version: pv.version,
        });
      }

      const depSpecs = portalDependencySpecs(pv.release).filter(
        (dep) => dep.name && !this.portal.isBuiltin(dep.name),
      );

      for (const dep of depSpecs) {
        const d = dep.name;
        if (
          d.toLowerCase() !== id.toLowerCase() &&
          !depsRequired.some((x) => x.toLowerCase() === d.toLowerCase())
        ) {
          depsRequired.push(d);
        }
      }

      const depResults = await Promise.all(
        depSpecs.map((dep) => walk(dep.name, false, dep.constraints)),
      );
      for (const dr of depResults) {
        if (!dr.ok) return dr;
      }

      for (const dep of portalRecommendedDependencyNames(pv.release)) {
        const d = String(dep || '').trim();
        if (!d || this.portal.isBuiltin(d)) continue;
        const isInstalled = installedModVersions(pm.modsDir, d).length > 0;
        if (
          !isInstalled &&
          !seen.has(d.toLowerCase()) &&
          !installTree.has(normalizeModListName(d))
        ) {
          recommendedMods.add(d);
        }
      }
      return { ok: true };
    };

    const r = await walk(id, true);
    if (!r.ok) return r;

    // Fetch titles for recommended mods
    await Promise.all(
      Array.from(recommendedMods).map(async (rMod) => {
        if (titlesMap.has(rMod)) return;
        try {
          const pv = await this.portalVersionsForMod(rMod, {
            serverPath: pm.serverPath,
          });
          if (pv.ok && pv.title) {
            titlesMap.set(rMod, pv.title);
          }
        } catch {
          /* ignore */
        }
      }),
    );

    // Resolve local display titles for conflicts / local mods
    const allModNames = [
      id,
      ...depsRequired,
      ...recommendedMods,
      ...Array.from(conflictTargets.values()).map((c) => c.name),
    ];
    const uiLang = normalizeModUiLang(uiLangRaw, this.config?.langCode || 'en');
    const localTitles = resolveModDisplayTitlesBatch({
      serverPath: pm.serverPath,
      modsDir: pm.modsDir,
      modNames: allModNames,
      uiLang,
      translateModNames: this.config?.translateModNames ?? true,
    });
    for (const [k, v] of Object.entries(localTitles)) {
      if (v && v !== k && !titlesMap.has(k)) {
        titlesMap.set(k, v);
      }
    }

    const root = toInstall.find((x) => x.name === id);
    const modsNeedGame = [...needGameUpgrade.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const installConflicts = buildInstallConflictInfo(
      readModList(pm),
      conflictTargets.values(),
      installTree,
    );
    const conflictsToDisable = installConflicts
      .filter((x) => x.will_disable)
      .map((x) => x.name);

    return {
      ok: true,
      mod: id,
      dependencies: depsRequired,
      to_install: toInstall,
      requires_confirmation:
        depsRequired.length > 0 || conflictsToDisable.length > 0,
      version: root?.portal_version || '',
      selected_version: root?.portal_version || targetVersion || '',
      available_portal_versions: rootAvailableReleases,
      game_version: gameVersion(pm.serverPath),
      mods_needing_game_update: modsNeedGame,
      requires_game_update_confirmation: modsNeedGame.length > 0,
      conflicts_to_disable: conflictsToDisable,
      requires_conflict_confirmation: conflictsToDisable.length > 0,
      install_conflicts: installConflicts,
      recommended: Array.from(recommendedMods).sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: 'base' }),
      ),
      titles: Object.fromEntries(titlesMap),
    };
  }

  /** Walk install roots and return enabled mods that conflict with the incoming tree. */
  async conflictsToDisableForInstall(
    pm: PathManager,
    roots: string[],
  ): Promise<string[]> {
    const meta = await this.installConflictMetaForRoots(pm, roots);
    return meta.conflicts_to_disable;
  }

  async installConflictMetaForRoots(
    pm: PathManager,
    roots: string[],
  ): Promise<{
    conflicts_to_disable: string[];
    install_conflicts: ModInstallConflictInfo[];
  }> {
    const conflictTargets = new Map<
      string,
      { name: string; is_builtin: boolean }
    >();
    const installTree = new Set<string>();
    const seen = new Set<string>();

    const noteConflict = (raw: string): void => {
      const name = String(raw || '').trim();
      if (!name) return;
      const key = normalizeModListName(name);
      if (key === 'base') return;
      if (!conflictTargets.has(key)) {
        conflictTargets.set(key, { name, is_builtin: isBuiltinModName(name) });
      }
    };

    const walk = async (name: string): Promise<void> => {
      const n = String(name || '').trim();
      const key = n.toLowerCase();
      if (!n || seen.has(key) || this.portal.isBuiltin(n)) return;
      seen.add(key);
      installTree.add(normalizeModListName(n));

      const pv = await this.portalVersionsForMod(n, {
        serverPath: pm.serverPath,
      });
      if (!pv.ok) return;
      if (this.modBlockedWithoutSpaceAge(pm.serverPath, pv.release)) return;

      for (const conflict of releaseConflictNames(pv.release)) {
        noteConflict(conflict);
      }

      const depList = portalDependencyNames(pv.release)
        .map((dep) => String(dep || '').trim())
        .filter((dep) => dep && !this.portal.isBuiltin(dep));

      await Promise.all(depList.map((dep) => walk(dep)));
    };

    await Promise.all(
      roots.map(async (root) => {
        const id = this.portal.modIdFromInput(root);
        if (
          !id ||
          this.portal.isBuiltin(id) ||
          !this.portal.isValidPortalModId(id)
        )
          return;
        await walk(id);
      }),
    );

    const installConflicts = buildInstallConflictInfo(
      readModList(pm),
      conflictTargets.values(),
      installTree,
    );
    return {
      conflicts_to_disable: installConflicts
        .filter((x) => x.will_disable)
        .map((x) => x.name),
      install_conflicts: installConflicts,
    };
  }

  disableConflictingMods(pm: PathManager, names: string[]): string[] {
    const rows = readModList(pm).mods;
    const disabled = disableModListEntriesByName(rows, names);
    if (disabled.length) writeModList(pm, rows);
    return disabled;
  }

  /** Mod-list roots that have a newer portal release (for update-all conflict scan). */
  async updateRootModIds(pm: PathManager): Promise<string[]> {
    const rows = readModList(pm).mods;
    const out: string[] = [];
    for (const row of rows) {
      const name = safeTrim(row.name);
      if (!name || this.portal.isBuiltin(name)) continue;
      const localVer =
        latestVersion(installedModVersions(pm.modsDir, name)) || '';
      const pv = await this.portalVersionsForMod(name, {
        serverPath: pm.serverPath,
      });
      if (!pv.ok) continue;
      if (this.portal.versionNewer(pv.version, localVer)) out.push(name);
    }
    return out;
  }

  /** Python ``_mj_plan_update_all``. */
  async planUpdateAll(
    pm: PathManager,
    allowRequiresGameUpdate: boolean,
    quiet: boolean,
    hooks: ModPlanLogHooks = {},
  ): Promise<ModPlanItem[]> {
    const rows = readModList(pm).mods;
    const merged = new Map<string, ModPlanItem>();
    const order: string[] = [];

    for (const row of rows) {
      hooks.cancelCheck?.();
      const name = safeTrim(row.name);
      if (!name || this.portal.isBuiltin(name)) continue;

      const localVer =
        latestVersion(installedModVersions(pm.modsDir, name)) || '';
      const pv = await this.portalVersionsForMod(name, {
        serverPath: pm.serverPath,
      });
      if (!pv.ok) {
        if (!quiet) hooks.onFailed?.(name, String(pv.error || 'portal_error'));
        continue;
      }

      if (!this.portal.versionNewer(pv.version, localVer)) {
        if (!quiet) hooks.onSkipped?.(name, localVer || pv.version);
        continue;
      }

      let subPlan: ModPlanItem[];
      try {
        subPlan = await this.planInstall(pm.serverPath, pm.modsDir, name);
      } catch (e) {
        const err = e instanceof Error ? e.message : String(e);
        if (!quiet) hooks.onFailed?.(name, err);
        continue;
      }

      const blocked = firstPlanItemRequiringNewerGame(pm.serverPath, subPlan);
      if (blocked && !allowRequiresGameUpdate) {
        if (!quiet) {
          hooks.onSkippedRequiresGame?.(
            name,
            blocked.required,
            blocked.current,
            blocked.mod !== name ? blocked.mod : undefined,
          );
        }
        continue;
      }

      for (const item of subPlan) {
        const n = String(item.name || '').trim();
        if (!n) continue;
        const prev = merged.get(n);
        if (!prev) {
          merged.set(n, { ...item });
          order.push(n);
        } else if (this.portal.versionNewer(item.version, prev.version)) {
          merged.set(n, { ...item });
        }
      }
    }

    return order.map((n) => merged.get(n)!);
  }

  async scanUpdatesNeedingNewerGame(
    pm: PathManager,
  ): Promise<ModGameUpgradeHint[]> {
    const rows = readModList(pm).mods;
    const out: ModGameUpgradeHint[] = [];
    const seen = new Set<string>();
    const gv = gameVersion(pm.serverPath);
    const targetFv = this.portal.factorioMajorMinor(gv);

    for (const row of rows) {
      const name = safeTrim(row.name);
      if (!name || this.portal.isBuiltin(name) || seen.has(name)) continue;

      const localVer =
        latestVersion(installedModVersions(pm.modsDir, name)) || '';

      try {
        const meta = await this.portal.fetchFull(name);
        const rels = Array.isArray(meta?.releases)
          ? (meta.releases as Record<string, unknown>[])
          : [];
        if (!rels.length) continue;

        const candidates = targetFv
          ? rels.filter(
              (r) => this.portal.releaseFactorioVersion(r) === targetFv,
            )
          : rels;
        if (!candidates.length) continue;

        const topRel = candidates
          .slice()
          .sort((a, b) =>
            this.portal.versionNewer(safeTrim(a.version), safeTrim(b.version))
              ? -1
              : 1,
          )[0];
        const topVer = safeTrim(topRel?.version);
        if (!topVer) continue;

        if (this.portal.versionNewer(topVer, localVer)) {
          const { below, current, required } = gameBelowModFactorioReq(
            pm.serverPath,
            topRel,
            gv,
          );
          if (below) {
            seen.add(name);
            out.push({
              name,
              current_factorio: current,
              required_factorio: required,
            });
          }
        }
      } catch {
        /* skip portal fetch errors for individual mods */
      }
    }

    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
}
