import { Injectable, Optional } from '@nestjs/common';
import { FccConfigService } from '../../config/fcc-config.service';
import { InstancesService } from '../../instances/instances.service';
import { ModPortalService } from '../mod-portal/mod-portal.service';
import { RuntimeService } from '../runtime.service';
import {
  OpResult,
  gameVersion,
  isErrorResult,
  readModList,
  selectedInstance,
} from '../ops-utils';
import type { ModInstallConflictInfo } from '../mod-deps';
import { ModsJobService } from './mods-job.service';
import { ModPlanService } from './mod-plan.service';
import {
  normalizeModUiLang,
  resolveModDisplayTitlesBatch,
} from '../mod-display-titles.util';
import { safeTrim } from '../../common/trim.util';
import { ModsLocalFilesOps } from './mods-local-files.service';
import { ModsPortalBrowseOps } from './mods-portal-browse.service';
import { ModsRollbackService } from './mods-rollback.service';

@Injectable()
export class ModsOpsService {
  private readonly portalBrowseOps: ModsPortalBrowseOps;
  private readonly localFilesOps: ModsLocalFilesOps;

  constructor(
    private readonly instances: InstancesService,
    private readonly runtime: RuntimeService,
    private readonly portal: ModPortalService,
    private readonly config: FccConfigService,
    private readonly jobs: ModsJobService,
    private readonly modPlan: ModPlanService,
    @Optional()
    private readonly modRollbacks?: ModsRollbackService,
  ) {
    this.portalBrowseOps = new ModsPortalBrowseOps({
      instances: this.instances,
      portal: this.portal,
      config: this.config,
      modPlan: this.modPlan,
    });
    this.localFilesOps = new ModsLocalFilesOps({
      instances: this.instances,
      runtime: this.runtime,
      portal: this.portal,
      config: this.config,
      modPlan: this.modPlan,
      portalVersionFromCache: (modName) =>
        this.portalBrowseOps.portalVersionFromCache(modName),
    });
  }

  async list(uiLangRaw?: string): Promise<OpResult> {
    const res = await this.localFilesOps.list(uiLangRaw);
    if (res.ok) {
      const inst = this.instances.getSelected();
      return {
        ...res,
        rollbacks_enabled: inst ? inst.modRollbacksEnabled !== false : true,
        ...(this.modRollbacks
          ? { rollback_count: this.modRollbacks.countForSelected() }
          : {}),
      };
    }
    return res;
  }

  setPrefs(removeOldZips: unknown): OpResult {
    return this.localFilesOps.setPrefs(removeOldZips);
  }

  checkUpdatesStart(kwargs: Record<string, unknown> = {}): OpResult {
    return this.portalBrowseOps.checkUpdatesStart(kwargs);
  }

  checkUpdatesStatus(): OpResult {
    return this.portalBrowseOps.checkUpdatesStatus();
  }

  setEnabled(name: string, enabled: boolean): OpResult {
    return this.localFilesOps.setEnabled(name, enabled);
  }

  setAllNonBuiltinEnabled(enabled: boolean): OpResult {
    return this.localFilesOps.setAllNonBuiltinEnabled(enabled);
  }

  getChangelog(name: string): OpResult {
    return this.localFilesOps.getChangelog(name);
  }

  setVersion(name: string, version: string): OpResult {
    return this.localFilesOps.setVersion(name, version);
  }

  remove(name: string, scope = 'all', version = ''): OpResult {
    return this.localFilesOps.remove(name, scope, version);
  }

  uploadArchive(tmpPath: string, name: string, actor = ''): OpResult {
    return this.localFilesOps.uploadArchive(tmpPath, name, actor);
  }

  disableConflicts(names: unknown): OpResult {
    return this.localFilesOps.disableConflicts(names);
  }

  downloadPath(name: string): OpResult {
    return this.localFilesOps.downloadPath(name);
  }

  buildArchive(options?: {
    includeDisabled?: boolean;
    includeSettings?: boolean;
  }): Promise<OpResult> {
    return this.localFilesOps.buildArchive(options);
  }

  async installPlan(
    mod: string,
    version?: string,
    uiLang?: string,
  ): Promise<OpResult> {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    const res = uiLang
      ? await this.modPlan.installPlanDetail(sel.pm, mod, version, uiLang)
      : await this.modPlan.installPlanDetail(sel.pm, mod, version);
    return res as unknown as OpResult;
  }

  searchPortal(
    query: string,
    limit = 40,
    onlyCompatible = true,
    extra?: Record<string, unknown>,
  ): Promise<OpResult> {
    return this.portalBrowseOps.searchPortal(
      query,
      limit,
      onlyCompatible,
      extra,
    );
  }

  portalDetails(modRaw: unknown): Promise<OpResult> {
    return this.portalBrowseOps.portalDetails(modRaw);
  }

  togglePortalBookmark(
    rawModName: string,
    bookmarked: boolean,
  ): Promise<OpResult> {
    return this.portalBrowseOps.togglePortalBookmark(rawModName, bookmarked);
  }

  portalThumbnails(names: unknown): Promise<OpResult> {
    return this.portalBrowseOps.portalThumbnails(names);
  }

  portalReleases(rawName: string): Promise<OpResult> {
    return this.portalBrowseOps.portalReleases(rawName);
  }

  async installPlanBatch(mods: unknown, uiLang?: string): Promise<OpResult> {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    const names = Array.isArray(mods)
      ? mods
          .map((m) => {
            const raw = String(m || '');
            if (typeof this.portal.parseModInput === 'function') {
              const parsed = this.portal.parseModInput(raw);
              if (!parsed.modName) return '';
              return parsed.version
                ? `${parsed.modName}@${parsed.version}`
                : parsed.modName;
            }
            return this.portal.modIdFromInput(raw);
          })
          .filter((m) => {
            const id = this.portal.modIdFromInput(m);
            return (
              id &&
              !id.startsWith('!') &&
              !this.portal.isBuiltin(id) &&
              this.portal.isValidPortalModId(id)
            );
          })
      : [];
    if (!names.length) return { ok: false, error: 'empty_name' };

    const mergedNeed = new Map<
      string,
      { current_factorio: string; required_factorio: string }
    >();
    const planErrors: { mod: string; error: string }[] = [];
    const conflictsMerged: string[] = [];
    const installConflictsMerged = new Map<string, ModInstallConflictInfo>();

    const titlesMerged: Record<string, string> = {};

    for (const mid of names) {
      const pr = uiLang
        ? await this.modPlan.installPlanDetail(sel.pm, mid, undefined, uiLang)
        : await this.modPlan.installPlanDetail(sel.pm, mid);
      if (pr.ok === false) {
        planErrors.push({ mod: mid, error: String(pr.error || 'plan_failed') });
        continue;
      }
      if (pr.titles) {
        Object.assign(titlesMerged, pr.titles);
      }
      for (const row of pr.mods_needing_game_update) {
        if (!mergedNeed.has(row.name)) {
          mergedNeed.set(row.name, {
            current_factorio: row.current_factorio,
            required_factorio: row.required_factorio,
          });
        }
      }
      for (const c of pr.conflicts_to_disable || []) {
        if (!conflictsMerged.some((x) => x.toLowerCase() === c.toLowerCase()))
          conflictsMerged.push(c);
      }
      for (const ic of pr.install_conflicts || []) {
        const key = ic.name.toLowerCase();
        if (!installConflictsMerged.has(key))
          installConflictsMerged.set(key, ic);
      }
    }

    const installConflicts = [...installConflictsMerged.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    const modsNeedGame = [...mergedNeed.entries()]
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const out: OpResult = {
      ok: true,
      mods: names,
      game_version: gameVersion(sel.item.serverPath),
      mods_needing_game_update: modsNeedGame,
      requires_game_update_confirmation: modsNeedGame.length > 0,
      conflicts_to_disable: conflictsMerged.sort((a, b) => a.localeCompare(b)),
      requires_conflict_confirmation: conflictsMerged.length > 0,
      install_conflicts: installConflicts,
      titles: titlesMerged,
    };
    if (planErrors.length) out.plan_errors = planErrors;
    return out;
  }

  async updateAllPlan(uiLangRaw?: string): Promise<OpResult> {
    const sel = selectedInstance(this.instances);
    if (isErrorResult(sel)) return sel;
    if (sel.item.blockUpdates)
      return { ok: false, error: 'updates_blocked_by_instance_setting' };

    const rootSet = new Set(
      readModList(sel.pm)
        .mods.map((r) => safeTrim(r.name))
        .filter((n) => n && !this.portal.isBuiltin(n)),
    );

    const modsNeedGame = await this.modPlan.scanUpdatesNeedingNewerGame(sel.pm);
    const depsExtra: string[] = [];
    let updatesCount = 0;

    try {
      const plan = await this.modPlan.planUpdateAll(sel.pm, true, true);
      updatesCount = plan.length;
      const seen = new Set<string>();
      for (const item of plan) {
        const n = String(item.name || '').trim();
        if (!n || rootSet.has(n) || seen.has(n)) continue;
        seen.add(n);
        depsExtra.push(n);
      }
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    depsExtra.sort((a, b) => a.localeCompare(b));
    const roots = await this.modPlan.updateRootModIds(sel.pm);
    const conflictMeta = await this.modPlan.installConflictMetaForRoots(
      sel.pm,
      roots,
    );
    const uiLang = normalizeModUiLang(uiLangRaw, this.config.langCode);
    const titles = resolveModDisplayTitlesBatch({
      serverPath: sel.item.serverPath,
      modsDir: sel.pm.modsDir,
      modNames: [...depsExtra, ...roots],
      uiLang,
      translateModNames: this.config.translateModNames ?? true,
    });
    return {
      ok: true,
      updates_count: updatesCount,
      has_updates: updatesCount > 0,
      dependencies: depsExtra,
      requires_confirmation:
        depsExtra.length > 0 || conflictMeta.conflicts_to_disable.length > 0,
      game_version: gameVersion(sel.item.serverPath),
      mods_needing_game_update: modsNeedGame,
      requires_game_update_confirmation: modsNeedGame.length > 0,
      conflicts_to_disable: conflictMeta.conflicts_to_disable,
      requires_conflict_confirmation:
        conflictMeta.conflicts_to_disable.length > 0,
      install_conflicts: conflictMeta.install_conflicts,
      titles,
    };
  }

  jobStart(mode: string, params: Record<string, unknown>): OpResult {
    return this.jobs.start(mode, params);
  }

  jobStatus(): OpResult {
    return this.jobs.status();
  }

  jobStop(): OpResult {
    return this.jobs.stop();
  }

  rollbacksList(): OpResult {
    if (!this.modRollbacks) return { ok: true, items: [] };
    return this.modRollbacks.list();
  }

  rollbackRestore(snapshotId: string, actor = 'Web'): OpResult {
    if (!this.modRollbacks) return { ok: false, error: 'not_found' };
    return this.modRollbacks.restore(snapshotId, actor, (iid) =>
      this.jobs.isRunningForInstance(iid),
    );
  }

  rollbacksClear(): OpResult {
    if (!this.modRollbacks) {
      return { ok: true, deleted_count: 0, rollback_count: 0 };
    }
    return this.modRollbacks.clear((iid) =>
      this.jobs.isRunningForInstance(iid),
    );
  }
}
