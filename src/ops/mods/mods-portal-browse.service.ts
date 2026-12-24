import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import type { FccConfigService } from '../../config/fcc-config.service';
import type { InstancesService } from '../../instances/instances.service';
import type {
  ModPortalService,
  ModPortalSortBy,
} from '../mod-portal/mod-portal.service';
import {
  type OpResult,
  compareVersions,
  gameVersion,
  hasSpaceAge,
  installedModVersions,
  isErrorResult,
  latestVersion,
  modNameFromZip,
  readModList,
  readModManifest,
  selectedInstance,
} from '../ops-utils';
import {
  isBuiltinModName,
  isConflictDependencyName,
  isModFactorioVersionIncompatible,
  isOptionalDependencyString,
  manifestConflictNames,
  normalizeModListName,
  parseConflictModName,
  parseDependencyModName,
  serverHasBuiltinRecycler,
} from '../mod-deps';
import type { ModPlanService } from './mod-plan.service';
import { safeStr, safeTrim } from '../../common/trim.util';
import {
  type ModCheckState,
  type ModPortalCheckResult,
  checkVersionConstraint,
  createEmptyModCheckState,
  isPortalMissingMod,
  parseCsvParam,
  parseDepOperatorAndVersion,
} from './mods-ops-validation.util';

const PORTAL_CHECK_WORKERS = 10;
const PORTAL_VERSION_CACHE_TTL_SEC = 300;

export interface ModsPortalBrowseDeps {
  instances: InstancesService;
  portal: ModPortalService;
  config: FccConfigService;
  modPlan: ModPlanService;
}

export class ModsPortalBrowseOps {
  private checkState: ModCheckState = createEmptyModCheckState();
  private readonly portalVersionCache = new Map<
    string,
    { ts: number; data: ModPortalCheckResult }
  >();

  constructor(private readonly deps: ModsPortalBrowseDeps) {}

  portalVersionFromCache(
    modName: string,
  ): ModPortalCheckResult & { cached?: boolean } {
    const cached = this.portalVersionCache.get(modName);
    if (!cached)
      return { ok: false, version: '', error: 'not_checked', cached: false };
    if (Date.now() / 1000 - cached.ts > PORTAL_VERSION_CACHE_TTL_SEC) {
      return { ok: false, version: '', error: 'not_checked', cached: false };
    }
    return { ...cached.data, cached: true };
  }

  checkUpdatesStart(kwargs: Record<string, unknown> = {}): OpResult {
    if (this.checkState.running) {
      return {
        ok: true,
        started: false,
        reason: 'already_running',
        ...this.checkStatusPayload(),
      };
    }
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    const ignoreBlock = !!kwargs.ignoreBlockUpdates;
    if (!ignoreBlock && sel.item.blockUpdates) {
      return {
        ok: true,
        started: false,
        reason: 'updates_blocked_by_instance_setting',
        total: 0,
      };
    }

    const names = Array.from(
      new Set(
        readModList(sel.pm)
          .mods.map((row) => safeTrim(row.name))
          .filter((name) => name && !this.deps.portal.isBuiltin(name)),
      ),
    ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

    if (!names.length) {
      return { ok: true, started: false, reason: 'no_portal_mods', total: 0 };
    }

    for (const name of names) this.portalVersionCache.delete(name);

    this.checkState = {
      ...createEmptyModCheckState(),
      running: true,
      started_at: Date.now() / 1000,
      total: names.length,
      generation: this.checkState.generation + 1,
    };
    void this.checkUpdatesWorker(names);
    return { ok: true, started: true, total: names.length };
  }

  checkUpdatesStatus(): OpResult {
    return { ...this.checkStatusPayload() };
  }

  async searchPortal(
    query: string,
    limit = 40,
    onlyCompatible = true,
    extra?: Record<string, unknown>,
  ): Promise<OpResult> {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    try {
      const gv = gameVersion(sel.item.serverPath);
      const serverFv = this.deps.portal.factorioMajorMinor(gv);
      const creds =
        typeof this.deps.portal.loadCredentials === 'function'
          ? this.deps.portal.loadCredentials(
              sel.pm,
              this.deps.config.webPanel?.global_username,
              this.deps.config.webPanel?.global_token,
            )
          : null;

      const bookmarksPromise = (async (): Promise<string[]> => {
        if (!creds || typeof this.deps.portal.fetchBookmarks !== 'function') {
          return [];
        }
        try {
          return await this.deps.portal.fetchBookmarks(creds.user, creds.token);
        } catch {
          return [];
        }
      })();
      const bookmarksLowerPromise = bookmarksPromise.then(
        (list) => new Set(list.map((b) => b.toLowerCase())),
      );

      const rawVersion =
        extra?.version !== undefined ? safeTrim(extra.version) : undefined;
      const rawSpaceAge = safeTrim(extra?.space_age).toLowerCase();
      const spaceAgeMode: 'neutral' | 'include' | 'exclude' =
        rawSpaceAge === 'include' || rawSpaceAge === 'exclude'
          ? rawSpaceAge
          : 'neutral';
      const rawSort = safeTrim(extra?.sort).toLowerCase();
      const sortBy: ModPortalSortBy =
        rawSort === 'downloads' ||
        rawSort === 'updated' ||
        rawSort === 'trending'
          ? rawSort
          : 'relevance';
      const parsedPage = Number(extra?.page);
      const page =
        Number.isFinite(parsedPage) && parsedPage >= 1
          ? Math.floor(parsedPage)
          : 1;

      const hideInstalled = Boolean(extra?.hide_installed);
      const onlyInstalled = Boolean(extra?.only_installed);
      const onlyUpdates = Boolean(extra?.only_updates);
      const installedNamesLower = new Set<string>();
      if (
        (hideInstalled || onlyInstalled || onlyUpdates) &&
        existsSync(sel.pm.modsDir)
      ) {
        try {
          for (const f of readdirSync(sel.pm.modsDir)) {
            if (!/\.zip$/i.test(f)) continue;
            const mName = modNameFromZip(f).trim().toLowerCase();
            if (mName) installedNamesLower.add(mName);
          }
        } catch {
          /* ignore unreadable modsDir */
        }
      }

      const modList = readModList(sel.pm);
      const pinnedMap = new Map<string, string>();
      for (const row of modList.mods) {
        const key = safeTrim(row.name).toLowerCase();
        const pinned = safeTrim(row.version);
        if (key && pinned) pinnedMap.set(key, pinned);
      }
      const resolveInstalledVersion = (name: string): string => {
        const installedVers = installedModVersions(sel.pm.modsDir, name);
        const pinned = pinnedMap.get(name.toLowerCase()) || '';
        return (
          (pinned && installedVers.includes(pinned) ? pinned : '') ||
          latestVersion(installedVers) ||
          ''
        );
      };

      const searchRes = await this.deps.portal.searchMods(query, {
        factorioVersion: rawVersion,
        gameVersion: gv,
        page,
        limit,
        sort: sortBy,
        onlyCompatible,
        includeDeprecated: Boolean(extra?.include_deprecated),
        spaceAgeMode,
        includeCategories: parseCsvParam(extra?.include_categories),
        excludeCategories: parseCsvParam(extra?.exclude_categories),
        onlyBookmarked: Boolean(extra?.only_bookmarked),
        onlyOfficial: Boolean(extra?.only_official),
        onlyCommunity: Boolean(extra?.only_community),
        bookmarkedNamesLower: bookmarksLowerPromise,
        searchInDescription: extra?.search_in_description !== false,
        owner: safeTrim(extra?.owner),
        hideInstalled: hideInstalled && !onlyUpdates,
        onlyInstalled: onlyInstalled || onlyUpdates,
        installedNamesLower,
        extraFilter: onlyUpdates
          ? (item) => {
              const local = resolveInstalledVersion(item.name);
              return (
                Boolean(local) &&
                Boolean(item.latest_version) &&
                compareVersions(item.latest_version, local) > 0
              );
            }
          : undefined,
        collectAllNames: onlyUpdates,
        forceRefresh: Boolean(extra?.refresh),
      });

      const [bookmarksList, bookmarksLower] = await Promise.all([
        bookmarksPromise,
        bookmarksLowerPromise,
      ]);

      // Collect all candidate mod names that are installed and might have updates
      const candidateModNames = new Set<string>();
      if (searchRes.allNames) {
        for (const name of searchRes.allNames) {
          candidateModNames.add(name);
        }
      }
      for (const item of searchRes.results) {
        const local = resolveInstalledVersion(item.name);
        if (
          local &&
          item.latest_version &&
          compareVersions(item.latest_version, local) > 0
        ) {
          candidateModNames.add(item.name);
        }
      }
      if (searchRes.installedVersions) {
        for (const [name, catVer] of Object.entries(
          searchRes.installedVersions,
        )) {
          const local = resolveInstalledVersion(name);
          if (local && catVer && compareVersions(catVer, local) > 0) {
            candidateModNames.add(name);
          }
        }
      }

      const verifiedVersions = new Map<string, string>();
      if (candidateModNames.size > 0) {
        const candidateList = Array.from(candidateModNames);
        const workers = Math.max(
          1,
          Math.min(PORTAL_CHECK_WORKERS, candidateList.length),
        );
        let index = 0;
        const worker = async (): Promise<void> => {
          while (true) {
            const i = index;
            index += 1;
            if (i >= candidateList.length) return;
            const name = candidateList[i];
            try {
              const pv = await this.portalVersionsForMod(name);
              if (pv.ok && pv.version) {
                verifiedVersions.set(name, pv.version);
              }
            } catch {
              /* ignore individual mod check error */
            }
          }
        };
        await Promise.all(Array.from({ length: workers }, () => worker()));
      }

      const resolvedPortalVersions: Record<string, string> = {};
      if (searchRes.installedVersions) {
        for (const [name, catVer] of Object.entries(
          searchRes.installedVersions,
        )) {
          const verified = verifiedVersions.get(name);
          if (verified) {
            resolvedPortalVersions[name] = verified;
          } else {
            const cached = this.portalVersionFromCache(name);
            if (cached.ok && cached.version) {
              resolvedPortalVersions[name] = cached.version;
            } else {
              const local = resolveInstalledVersion(name);
              // Avoid setting phantom unverified newer version if catVer > local
              resolvedPortalVersions[name] =
                local && catVer && compareVersions(catVer, local) > 0
                  ? local
                  : catVer;
            }
          }
        }
      }
      for (const [name, ver] of verifiedVersions.entries()) {
        resolvedPortalVersions[name] = ver;
      }

      let finalResults = searchRes.results;
      let finalAllNames = searchRes.allNames;
      let finalTotal = searchRes.total;

      if (onlyUpdates) {
        const isTrueUpdate = (name: string, latestVer: string): boolean => {
          const local = resolveInstalledVersion(name);
          if (!local) return false;
          const targetVer = verifiedVersions.get(name) || latestVer;
          return compareVersions(targetVer, local) > 0;
        };

        finalResults = finalResults.filter((item) =>
          isTrueUpdate(item.name, item.latest_version),
        );
        if (finalAllNames) {
          finalAllNames = finalAllNames.filter((name) => {
            const catVer = searchRes.installedVersions?.[name] || '';
            return isTrueUpdate(name, catVer);
          });
          finalTotal = finalAllNames.length;
        } else {
          finalTotal = finalResults.length;
        }
      }

      const enriched = finalResults.map((item) => {
        const nameLower = item.name.toLowerCase();
        const targetReleaseVersion = verifiedVersions.get(item.name);
        return {
          ...item,
          ...(targetReleaseVersion
            ? { target_release_version: targetReleaseVersion }
            : {}),
          installed_version: resolveInstalledVersion(item.name),
          bookmarked: bookmarksLower.has(nameLower),
        };
      });

      const finalTotalPages =
        onlyUpdates && searchRes.pageSize > 0
          ? Math.max(1, Math.ceil(finalTotal / searchRes.pageSize))
          : searchRes.totalPages;

      return {
        ok: true,
        results: enriched,
        total: finalTotal,
        page: searchRes.page,
        page_size: searchRes.pageSize,
        total_pages: finalTotalPages,
        game_version: gv,
        server_factorio_version: serverFv,
        factorio_version: searchRes.factorioVersion,
        facets: searchRes.facets,
        ...(finalAllNames ? { all_names: finalAllNames } : {}),
        ...(Object.keys(resolvedPortalVersions).length > 0
          ? { portal_versions: resolvedPortalVersions }
          : {}),
        has_credentials: Boolean(creds),
        bookmarks_count: bookmarksList.length,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message || 'fetch_failed' };
    }
  }

  async portalDetails(modRaw: unknown): Promise<OpResult> {
    const clean = safeTrim(modRaw);
    const modId = this.deps.portal.modIdFromInput(clean) || clean;
    if (
      !modId ||
      this.deps.portal.isBuiltin(modId) ||
      !this.deps.portal.isValidPortalModId(modId)
    ) {
      return { ok: false, error: 'invalid_mod_id' };
    }
    try {
      const sel = selectedInstance(this.deps.instances);
      const hasSel = !isErrorResult(sel);
      const gv = hasSel ? gameVersion(sel.item.serverPath) : '';
      const details = await this.deps.portal.fetchModDetails(
        modId,
        hasSel
          ? { serverPath: sel.item.serverPath, gameVersion: gv }
          : undefined,
      );
      if (
        hasSel &&
        typeof this.deps.modPlan?.portalVersionsForMod === 'function'
      ) {
        const treeResolved = await this.deps.modPlan.portalVersionsForMod(
          modId,
          {
            serverPath: sel.item.serverPath,
            gameVersion: gv,
          },
        );
        if (
          treeResolved?.ok &&
          treeResolved.version &&
          treeResolved.version !== details.target_release_version
        ) {
          details.target_release_version = treeResolved.version;
          const relInfo = this.deps.portal.releaseInfo?.(treeResolved.release);
          const rawDeps = Array.isArray(treeResolved.release.dependencies)
            ? treeResolved.release.dependencies
            : Array.isArray(relInfo?.dependencies)
              ? relInfo.dependencies
              : [];
          details.raw_dependencies = rawDeps
            .map((d) => safeTrim(d))
            .filter(Boolean);
        }
      }
      let installedVersion = '';
      let bookmarked = false;

      type DepStatus =
        | 'installed_ok'
        | 'installed_disabled'
        | 'needs_update'
        | 'missing_dlc'
        | 'will_download'
        | 'not_installed'
        | 'conflict_active'
        | 'conflict_inactive';

      interface DepEntry {
        name: string;
        title: string;
        kind: 'required' | 'optional' | 'conflict';
        operator: string;
        version: string;
        local_version: string;
        is_builtin: boolean;
        status: DepStatus;
      }

      const missingDlc: string[] = [];
      const activeConflicts: DepEntry[] = [];
      const requiredDeps: DepEntry[] = [];
      const optionalDeps: DepEntry[] = [];
      const inactiveConflicts: DepEntry[] = [];

      const modListMap = new Map<
        string,
        { name: string; enabled: boolean; pinned: string }
      >();
      let serverHasSa = true;

      if (hasSel) {
        serverHasSa = hasSpaceAge(sel.item.serverPath);
        const modList = readModList(sel.pm);
        for (const row of modList.mods) {
          const rName = safeTrim(row.name);
          if (!rName) continue;
          modListMap.set(normalizeModListName(rName), {
            name: rName,
            enabled: row.enabled !== false,
            pinned: safeTrim(row.version),
          });
        }

        const installedVers = installedModVersions(
          sel.pm.modsDir,
          details.name,
        );
        const selfEntry = modListMap.get(normalizeModListName(details.name));
        const pinned = selfEntry?.pinned || '';
        installedVersion =
          (pinned && installedVers.includes(pinned) ? pinned : '') ||
          latestVersion(installedVers) ||
          '';

        const creds =
          typeof this.deps.portal.loadCredentials === 'function'
            ? this.deps.portal.loadCredentials(
                sel.pm,
                this.deps.config.webPanel?.global_username,
                this.deps.config.webPanel?.global_token,
              )
            : null;
        if (creds && typeof this.deps.portal.fetchBookmarks === 'function') {
          try {
            const bms = await this.deps.portal.fetchBookmarks(
              creds.user,
              creds.token,
            );
            const target = details.name.toLowerCase();
            bookmarked = bms.some((b) => safeTrim(b).toLowerCase() === target);
          } catch {
            /* ignore bookmark check error */
          }
        }
      }

      const lookupTitle = (name: string): string => {
        if (typeof this.deps.portal.lookupCatalogModTitle === 'function') {
          const found = this.deps.portal.lookupCatalogModTitle(name);
          if (found) return found;
        }
        return name;
      };

      const resolveLocalModState = (
        depName: string,
      ): { localVer: string; enabled: boolean } => {
        if (!hasSel) return { localVer: '', enabled: false };
        const norm = normalizeModListName(depName);
        const ml = modListMap.get(norm);
        const lookupName = ml?.name || depName;
        const vers = installedModVersions(sel.pm.modsDir, lookupName);
        const pinned = ml?.pinned || '';
        const localVer =
          (pinned && vers.includes(pinned) ? pinned : '') ||
          latestVersion(vers) ||
          '';
        return {
          localVer,
          enabled: ml ? ml.enabled : false,
        };
      };

      const seenKeys = new Set<string>();
      for (const rawDep of details.raw_dependencies || []) {
        const trimmed = safeTrim(rawDep);
        if (!trimmed) continue;

        const isConflict = isConflictDependencyName(trimmed);
        const isOptional = !isConflict && isOptionalDependencyString(trimmed);
        const kind: 'required' | 'optional' | 'conflict' = isConflict
          ? 'conflict'
          : isOptional
            ? 'optional'
            : 'required';
        const depName = isConflict
          ? parseConflictModName(trimmed)
          : parseDependencyModName(trimmed);
        if (!depName) continue;

        const normKey = `${kind}:${normalizeModListName(depName)}`;
        if (seenKeys.has(normKey)) continue;
        seenKeys.add(normKey);

        const { op, version } = parseDepOperatorAndVersion(trimmed);
        const normMod = normalizeModListName(depName);
        const builtin = isBuiltinModName(depName);

        if (normMod === 'base') {
          if (
            kind === 'required' &&
            gv &&
            op &&
            version &&
            !checkVersionConstraint(gv, op, version)
          ) {
            requiredDeps.push({
              name: 'base',
              title: 'Factorio (base)',
              kind: 'required',
              operator: op,
              version,
              local_version: gv,
              is_builtin: true,
              status: 'needs_update',
            });
          }
          continue;
        }

        if (builtin) {
          const isRecycler = normMod === 'recycler';
          const hasDlcBinary = isRecycler
            ? serverHasBuiltinRecycler(gv)
            : serverHasSa;
          const ml = modListMap.get(normMod);
          const enabled = ml ? ml.enabled : true;

          if (kind === 'conflict') {
            const active = hasSel && hasDlcBinary && enabled;
            const entry: DepEntry = {
              name: depName,
              title: depName,
              kind: 'conflict',
              operator: op,
              version,
              local_version: hasDlcBinary ? gv : '',
              is_builtin: true,
              status: active ? 'conflict_active' : 'conflict_inactive',
            };
            if (active) activeConflicts.push(entry);
            else inactiveConflicts.push(entry);
          } else if (kind === 'required') {
            if (hasSel && !hasDlcBinary) {
              missingDlc.push(depName);
              requiredDeps.push({
                name: depName,
                title: depName,
                kind: 'required',
                operator: op,
                version,
                local_version: '',
                is_builtin: true,
                status: 'missing_dlc',
              });
            } else {
              requiredDeps.push({
                name: depName,
                title: depName,
                kind: 'required',
                operator: op,
                version,
                local_version: gv,
                is_builtin: true,
                status: enabled ? 'installed_ok' : 'installed_disabled',
              });
            }
          } else {
            optionalDeps.push({
              name: depName,
              title: depName,
              kind: 'optional',
              operator: op,
              version,
              local_version: hasDlcBinary ? gv : '',
              is_builtin: true,
              status:
                hasDlcBinary && enabled
                  ? 'installed_ok'
                  : hasDlcBinary
                    ? 'installed_disabled'
                    : 'not_installed',
            });
          }
          continue;
        }

        const { localVer, enabled } = resolveLocalModState(depName);
        const title = lookupTitle(depName);

        if (kind === 'conflict') {
          const active =
            Boolean(localVer) &&
            enabled &&
            checkVersionConstraint(localVer, op, version);
          const entry: DepEntry = {
            name: depName,
            title,
            kind: 'conflict',
            operator: op,
            version,
            local_version: localVer,
            is_builtin: false,
            status: active ? 'conflict_active' : 'conflict_inactive',
          };
          if (active) activeConflicts.push(entry);
          else inactiveConflicts.push(entry);
        } else if (kind === 'required') {
          let status: DepStatus = 'will_download';
          if (localVer) {
            let localGameIncompatible = false;
            if (hasSel && gv) {
              const ml = modListMap.get(normalizeModListName(depName));
              const lookupName = ml?.name || depName;
              const zipPath = join(
                sel.pm.modsDir,
                `${lookupName}_${localVer}.zip`,
              );
              if (existsSync(zipPath)) {
                const depManifest = readModManifest(zipPath);
                localGameIncompatible = isModFactorioVersionIncompatible(
                  depManifest?.factorio_version,
                  gv,
                );
              }
            }
            if (
              localGameIncompatible ||
              !checkVersionConstraint(localVer, op, version)
            ) {
              status = 'needs_update';
            } else if (!enabled) {
              status = 'installed_disabled';
            } else {
              status = 'installed_ok';
            }
          }
          requiredDeps.push({
            name: depName,
            title,
            kind: 'required',
            operator: op,
            version,
            local_version: localVer,
            is_builtin: false,
            status,
          });
        } else {
          optionalDeps.push({
            name: depName,
            title,
            kind: 'optional',
            operator: op,
            version,
            local_version: localVer,
            is_builtin: false,
            status: localVer
              ? enabled
                ? 'installed_ok'
                : 'installed_disabled'
              : 'not_installed',
          });
        }
      }

      if (hasSel && modListMap.size <= 60) {
        const selfNorm = normalizeModListName(details.name);
        const activeConflictNorms = new Set(
          activeConflicts.map((c) => normalizeModListName(c.name)),
        );
        for (const [normKey, mlRow] of modListMap.entries()) {
          if (!mlRow.enabled || normKey === 'base' || normKey === selfNorm) {
            continue;
          }
          if (
            isBuiltinModName(mlRow.name) ||
            activeConflictNorms.has(normKey)
          ) {
            continue;
          }
          const vers = installedModVersions(sel.pm.modsDir, mlRow.name);
          const ver =
            (mlRow.pinned && vers.includes(mlRow.pinned) ? mlRow.pinned : '') ||
            latestVersion(vers);
          if (!ver) continue;
          const zipPath = join(sel.pm.modsDir, `${mlRow.name}_${ver}.zip`);
          const manifest = existsSync(zipPath)
            ? readModManifest(zipPath)
            : null;
          if (!manifest) continue;
          const revConflicts = manifestConflictNames(manifest);
          if (
            revConflicts.some((rc) => normalizeModListName(rc) === selfNorm)
          ) {
            activeConflictNorms.add(normKey);
            activeConflicts.push({
              name: mlRow.name,
              title: lookupTitle(mlRow.name),
              kind: 'conflict',
              operator: '',
              version: '',
              local_version: ver,
              is_builtin: false,
              status: 'conflict_active',
            });
          }
        }
      }

      optionalDeps.sort((a, b) => {
        const aInst =
          a.status === 'installed_ok'
            ? 0
            : a.status === 'installed_disabled'
              ? 1
              : 2;
        const bInst =
          b.status === 'installed_ok'
            ? 0
            : b.status === 'installed_disabled'
              ? 1
              : 2;
        return aInst - bInst || a.title.localeCompare(b.title);
      });

      return {
        ok: true,
        mod: {
          ...details,
          installed_version: installedVersion,
          bookmarked,
          dependencies_info: {
            target_release_version: details.target_release_version,
            missing_dlc: missingDlc,
            active_conflicts: activeConflicts,
            required: requiredDeps,
            optional: optionalDeps,
            conflicts: inactiveConflicts,
          },
        },
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message || 'fetch_failed' };
    }
  }

  async togglePortalBookmark(
    rawModName: string,
    bookmarked: boolean,
  ): Promise<OpResult> {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    const creds = this.deps.portal.loadCredentials(
      sel.pm,
      this.deps.config.webPanel?.global_username,
      this.deps.config.webPanel?.global_token,
    );
    if (!creds) {
      return { ok: false, error: 'missing_credentials' };
    }
    try {
      const res = await this.deps.portal.toggleBookmark(
        creds.user,
        creds.token,
        rawModName,
        bookmarked,
      );
      return {
        ok: true,
        mod: safeTrim(rawModName),
        bookmarked: res.bookmarked,
        bookmarks_count: res.bookmarks.length,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message || 'fetch_failed' };
    }
  }

  async portalThumbnails(names: unknown): Promise<OpResult> {
    const list = Array.isArray(names)
      ? names.map((x) => safeTrim(x)).filter(Boolean)
      : [];
    if (list.length === 0) {
      return { ok: true, thumbnails: {} };
    }
    const thumbnails = await this.deps.portal.fetchThumbnails(list);
    return { ok: true, thumbnails };
  }

  async portalReleases(rawName: string): Promise<OpResult> {
    const sel = selectedInstance(this.deps.instances);
    if (isErrorResult(sel)) return sel;
    const modId = this.deps.portal.modIdFromInput(rawName);
    if (!modId || this.deps.portal.isBuiltin(modId)) {
      return { ok: false, error: 'invalid_mod_id' };
    }
    try {
      const meta = await this.deps.portal.fetchFull(modId);
      const serverPath = sel.item.serverPath;
      const gv = gameVersion(serverPath);
      const releases = this.deps.portal.listReleasesSummary(meta, serverPath);
      const resolved =
        typeof this.deps.modPlan?.portalVersionsForMod === 'function'
          ? await Promise.resolve(
              this.deps.modPlan.portalVersionsForMod(modId, {
                serverPath,
                gameVersion: gv,
              }),
            ).then((r) => (r?.ok ? r.release : null))
          : null;
      const fallbackResolved =
        resolved ||
        this.deps.portal.resolveRelease(meta, {
          serverPath,
          gameVersion: gv,
        });
      const installedVersions = installedModVersions(sel.pm.modsDir, modId);
      for (const iv of installedVersions) {
        if (!releases.some((r) => r.version === iv)) {
          releases.unshift({
            version: iv,
            factorio_version:
              this.deps.portal.factorioMajorMinor(gv) || gv || '',
            released_at: '',
            is_compatible: true,
          });
        }
      }
      const modList = readModList(sel.pm);
      const modRow = modList.mods.find(
        (r) => safeTrim(r.name).toLowerCase() === modId.toLowerCase(),
      );
      const pinned = safeTrim(modRow?.version);
      const currentInstalled =
        (pinned && installedVersions.includes(pinned) ? pinned : '') ||
        latestVersion(installedVersions) ||
        '';
      return {
        ok: true,
        name: modId,
        title: typeof meta.title === 'string' ? meta.title : modId,
        game_version: gv,
        factorio_version: this.deps.portal.factorioMajorMinor(gv),
        recommended_version: fallbackResolved
          ? safeStr(fallbackResolved.version)
          : '',
        installed_version: currentInstalled,
        available_versions: installedVersions,
        releases,
      };
    } catch (err: unknown) {
      const installedVersions = installedModVersions(sel.pm.modsDir, modId);
      if (installedVersions.length > 0) {
        const serverPath = sel.item.serverPath;
        const gv = gameVersion(serverPath);
        const modList = readModList(sel.pm);
        const modRow = modList.mods.find(
          (r) => safeTrim(r.name).toLowerCase() === modId.toLowerCase(),
        );
        const pinned = safeTrim(modRow?.version);
        const currentInstalled =
          (pinned && installedVersions.includes(pinned) ? pinned : '') ||
          latestVersion(installedVersions) ||
          '';
        return {
          ok: true,
          name: modId,
          title: modId,
          game_version: gv,
          factorio_version: this.deps.portal.factorioMajorMinor(gv),
          recommended_version: '',
          installed_version: currentInstalled,
          available_versions: installedVersions,
          releases: installedVersions.map((v) => ({
            version: v,
            factorio_version:
              this.deps.portal.factorioMajorMinor(gv) || gv || '',
            released_at: '',
            is_compatible: true,
          })),
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message };
    }
  }

  private checkStatusPayload(): Record<string, unknown> {
    return {
      ok: true,
      running: this.checkState.running,
      started_at: this.checkState.started_at,
      finished_at: this.checkState.finished_at,
      total: this.checkState.total,
      done: this.checkState.done,
      failed: this.checkState.failed,
      error: this.checkState.error,
      generation: this.checkState.generation,
      results: { ...this.checkState.results },
    };
  }

  private async checkUpdatesWorker(names: string[]): Promise<void> {
    const workers = Math.max(1, Math.min(PORTAL_CHECK_WORKERS, names.length));
    let index = 0;

    const worker = async (): Promise<void> => {
      while (true) {
        const i = index;
        index += 1;
        if (i >= names.length) return;
        const modName = names[i];
        const pv = await this.portalVersionsForMod(modName);
        this.portalVersionCache.set(modName, {
          ts: Date.now() / 1000,
          data: pv,
        });
        this.checkState.done += 1;
        if (pv.ok) {
          this.checkState.ok_count += 1;
        } else if (isPortalMissingMod(pv.error)) {
          // Mod does not exist on portal or has no portal release - do not treat as failure
        } else {
          this.checkState.failed += 1;
        }
        this.checkState.results[modName] = pv;
      }
    };

    try {
      await Promise.all(Array.from({ length: workers }, () => worker()));
    } catch (err: unknown) {
      this.checkState.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.checkState.running = false;
      this.checkState.finished_at = Date.now() / 1000;
    }
  }

  private async portalVersionsForMod(
    modName: string,
  ): Promise<ModPortalCheckResult> {
    const cached = this.portalVersionFromCache(modName);
    if (cached.cached) return cached;

    let lastErr = 'unknown';
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const meta = await this.deps.portal.fetchFull(modName);
        const sel = selectedInstance(this.deps.instances);
        const serverPath = !isErrorResult(sel)
          ? sel.item.serverPath
          : undefined;
        const rel = this.deps.portal.resolveRelease(meta, {
          serverPath,
          gameVersion: this.currentGameVersion(),
        });
        const version = safeTrim(rel?.version);
        if (!version) {
          const out = { ok: false, version: '', error: 'no_release' };
          this.portalVersionCache.set(modName, {
            ts: Date.now() / 1000,
            data: out,
          });
          return out;
        }
        const out = { ok: true, version, error: '' };
        this.portalVersionCache.set(modName, {
          ts: Date.now() / 1000,
          data: out,
        });
        return out;
      } catch (err: unknown) {
        lastErr = err instanceof Error ? err.message : String(err);
        const transient =
          /^(http_408|http_425|http_429|http_5\d\d|timeout|fetch)/i.test(
            lastErr,
          );
        if (!transient && attempt >= 1) break;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
    const out = { ok: false, version: '', error: lastErr || 'unknown' };
    this.portalVersionCache.set(modName, { ts: Date.now() / 1000, data: out });
    return out;
  }

  private currentGameVersion(): string {
    const sel = selectedInstance(this.deps.instances);
    return isErrorResult(sel) ? '' : gameVersion(sel.item.serverPath);
  }
}
