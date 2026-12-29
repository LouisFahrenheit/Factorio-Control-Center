import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, getToken } from '../api/client';
import type { ModJobApi } from './useModJob';
import {
  filterModRows,
  modsDefaultAscForColumn,
  parseModInput,
  sortModRows,
} from '../lib/modUtils';
import {
  localizeModError,
  modConfirm,
  modsNeedingGameLinesFromPlan,
  normalizeFactorioDisplayVersion,
} from '../lib/modErrorUtils';
import { openModGameVersionConfirm } from '../lib/modGameVersionConfirm';
import { modDepsConfirm, modDepsUploadChoice } from '../lib/modDepsConfirm';
import { openModUpdateAllFlow } from '../lib/modUpdateAllFlow';
import {
  installConflictsFromPlan,
  mergeInstallConflicts,
} from '../lib/modConflictUtils';
import { openFccConfirmModal } from '../lib/fccConfirmModal';
import { feedbackMsg } from '../lib/apiFeedback';
import {
  modsArchiveDownloadName,
  parseContentDispositionFilename,
} from '../lib/downloadFilename';
import { useUploadProgress } from '../context/UploadProgressContext';
import {
  uploadWithProgress,
  type UploadProgressInfo,
} from '../api/uploadWithProgress';
import { downloadWithProgress } from '../api/downloadWithProgress';
import {
  invalidateSpaceAgeDependentQueries,
  modAffectsSpaceAgeMode,
} from '../lib/spaceAgeQuery';
import { resolveStatusKind, type PanelStatus } from '../types/panel';
import type { ModRollbackPoint, ModRow, ModSortColumn } from '../types/mods';
import type { ModInstallConflictInfo } from '../types/modConflict';

export type ModCardTab = 'description' | 'dependencies' | 'changelog' | 'faq';

/** Request to open the install modal directly on a specific mod card tab. */
export interface ModCardRequest {
  name: string;
  title: string;
  tab: ModCardTab;
  nonce: number;
}
import type {
  ModCheckResultEntry,
  ModInstallPlan,
  ModSavePreview,
  ModSavePreviewMod,
  ModUploadResponse,
} from '../types/modJob';

interface ModsResponse {
  ok?: boolean;
  error?: string;
  mods?: ModRow[];
  game_version?: string;
  remove_old_zips?: boolean;
  active_modpack?: string;
  portal_username?: string;
  portal_username_source?: string;
  rollback_count?: number;
  rollbacks_enabled?: boolean;
}

export type SaveSyncMode = 'add' | 'match';
export type ModVersionDownloadMode = 'latest' | 'exact';

interface FromSaveState {
  filename: string;
  factorio: string;
  mods: ModSavePreviewMod[];
  missingCount: number;
  hasServerMods: boolean;
  syncMode: SaveSyncMode;
  versionMode: ModVersionDownloadMode;
  error: string;
  preparing: boolean;
}

export function isSaveModInstalledForMode(
  mod: ModSavePreviewMod,
  versionMode: ModVersionDownloadMode,
): boolean {
  if (versionMode === 'exact') {
    const ver = String(mod.version || '').trim();
    if (ver && Array.isArray(mod.installed_versions)) {
      return mod.installed_versions.includes(ver);
    }
  }
  return Boolean(mod.installed);
}

async function downloadBlob(
  url: string,
  fallbackName: string,
): Promise<string> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(await r.text());
  let outName = fallbackName;
  const cd = r.headers.get('Content-Disposition') || '';
  outName = parseContentDispositionFilename(cd, fallbackName);
  const blob = await r.blob();
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = outName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(blobUrl);
  return outName;
}

function modListHasPortalMods(rows: ModRow[]): boolean {
  return rows.some((m) => m && !m.is_builtin);
}

export function useMods(
  enabled: boolean,
  status: PanelStatus | null | undefined,
  blockUpdates: boolean,
  instanceId: string,
  instanceName: string,
  t: (key: string, ...args: (string | number)[]) => string,
  modJob: ModJobApi,
) {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [selectedMod, setSelectedMod] = useState('');
  const [sortColumn, setSortColumn] = useState<ModSortColumn | ''>('');
  const [sortAsc, setSortAsc] = useState(true);
  const [removeOldZips, setRemoveOldZips] = useState(true);
  const [installInput, setInstallInput] = useState('');
  const [installBlink, setInstallBlink] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [modCardRequest, setModCardRequest] = useState<ModCardRequest | null>(
    null,
  );
  /** Pending request to toggle updates-only mode when opening the install modal. */
  const [updatesModeRequest, setUpdatesModeRequest] = useState<{
    onlyUpdates: boolean;
    ts: number;
  } | null>(null);
  const [portalVersionsModalOpen, setPortalVersionsModalOpen] = useState(false);
  const [portalVersionsModalMod, setPortalVersionsModalMod] = useState('');
  const [checkResults, setCheckResults] = useState<
    Record<string, ModCheckResultEntry>
  >({});
  const [fromSaveState, setFromSaveState] = useState<FromSaveState | null>(
    null,
  );

  const openVersionPicker = useCallback(
    (modName?: string) => {
      const target = (modName ?? installInput).trim();
      const parsed = parseModInput(target);
      if (!parsed.modName) {
        setInstallBlink(false);
        requestAnimationFrame(() => setInstallBlink(true));
        window.setTimeout(() => setInstallBlink(false), 1200);
        return;
      }
      setPortalVersionsModalMod(parsed.modName);
      setPortalVersionsModalOpen(true);
    },
    [installInput],
  );

  const closeVersionPicker = useCallback(() => {
    setPortalVersionsModalOpen(false);
    setPortalVersionsModalMod('');
  }, []);

  const openInstallModal = useCallback(() => {
    setUpdatesModeRequest({ onlyUpdates: false, ts: Date.now() });
    setInstallModalOpen(true);
  }, []);

  const closeInstallModal = useCallback(() => {
    setInstallModalOpen(false);
    setModCardRequest(null);
    setUpdatesModeRequest(null);
  }, []);

  const kind = resolveStatusKind(status);
  const serverProcessBusy =
    kind === 'running' ||
    kind === 'starting' ||
    kind === 'stopping' ||
    kind === 'auto_restarting';
  const serverBusy = serverProcessBusy || kind === 'maintenance';
  const { startUploadBatch, startDownload } = useUploadProgress();
  const [downloadAllConfirmOpen, setDownloadAllConfirmOpen] = useState(false);
  const [downloadAllIncludeDisabled, setDownloadAllIncludeDisabled] =
    useState(true);
  const [downloadAllIncludeSettings, setDownloadAllIncludeSettings] =
    useState(true);
  const [rollbackModalOpen, setRollbackModalOpen] = useState(false);
  const [rollbackPoints, setRollbackPoints] = useState<ModRollbackPoint[]>([]);
  const [rollbackLoading, setRollbackLoading] = useState(false);
  const [rollbackRestoring, setRollbackRestoring] = useState(false);
  const [rollbackClearing, setRollbackClearing] = useState(false);

  const query = useQuery({
    queryKey: ['mods', 'list', instanceId],
    queryFn: () => api<ModsResponse>('/api/mods'),
    enabled: enabled && !!instanceId,
  });

  const rawRows = useMemo(
    () => (Array.isArray(query.data?.mods) ? query.data.mods : []),
    [query.data],
  );
  const gameVersion = useMemo(() => {
    const raw = String(
      query.data?.game_version || status?.game_version || '',
    ).trim();
    const m = /(\d+\.\d+)/.exec(raw);
    return m ? m[1] : raw;
  }, [query.data?.game_version, status?.game_version]);
  const incompatibleEnabledMods = useMemo(
    () =>
      rawRows.filter(
        (m) => m && !m.is_builtin && m.enabled && m.incompatible_game_version,
      ),
    [rawRows],
  );
  const hasPortalMods = useMemo(() => modListHasPortalMods(rawRows), [rawRows]);
  const allNonBuiltinDisabled = useMemo(() => {
    const nonBuiltin = rawRows.filter((m) => m && !m.is_builtin);
    return nonBuiltin.length > 0 && nonBuiltin.every((m) => !m.enabled);
  }, [rawRows]);

  const displayRows = useMemo(() => {
    if (!Object.keys(checkResults).length) return rawRows;
    return rawRows.map((m) => {
      const r = checkResults[m.name];
      if (!r) return m;
      let next: string;
      if (r.ok && r.version) next = String(r.version);
      else if (r.error === 'no_release') next = '—';
      else next = '-';
      return m.portal_version !== next ? { ...m, portal_version: next } : m;
    });
  }, [checkResults, rawRows]);

  const listOrder = useMemo(() => rawRows.map((x) => x.name), [rawRows]);
  const activeModpack = String(query.data?.active_modpack || '').trim();
  const portalUsername = String(query.data?.portal_username || '').trim();
  const portalUsernameSource = String(
    query.data?.portal_username_source || '',
  ).trim();
  const rollbackCount = Math.max(
    0,
    Number(query.data?.rollback_count || 0) || 0,
  );
  const rollbacksEnabled = query.data?.rollbacks_enabled !== false;

  useEffect(() => {
    if (typeof query.data?.remove_old_zips === 'boolean') {
      setRemoveOldZips(query.data.remove_old_zips);
    }
  }, [query.data?.remove_old_zips]);

  useEffect(() => {
    if (!rawRows.length) {
      setSelectedMod('');
      return;
    }
    if (selectedMod && !rawRows.some((x) => x.name === selectedMod)) {
      setSelectedMod('');
    }
  }, [rawRows, selectedMod]);

  const rows = useMemo(() => {
    const sorted = sortModRows(displayRows, listOrder, sortColumn, sortAsc);
    return filterModRows(sorted, search);
  }, [displayRows, listOrder, sortColumn, sortAsc, search]);

  const setModsMsg = useCallback(
    (text: string, isErr = false) => {
      feedbackMsg(t('mods_btn'), text, isErr, false, t);
    },
    [t],
  );

  const reload = useCallback(async () => {
    await qc.invalidateQueries({ queryKey: ['mods'] });
    void qc.invalidateQueries({ queryKey: ['map-gen', 'schema'] });
    void qc.invalidateQueries({ queryKey: ['global-chat-config'] });
    await qc.refetchQueries({ queryKey: ['mods', 'list', instanceId] });
  }, [qc, instanceId]);

  const toggleSort = useCallback(
    (column: ModSortColumn) => {
      const defaultAsc = modsDefaultAscForColumn(column);
      if (sortColumn !== column) {
        setSortColumn(column);
        setSortAsc(defaultAsc);
      } else if (sortAsc === defaultAsc) {
        setSortAsc(!defaultAsc);
      } else {
        setSortColumn('');
        setSortAsc(true);
      }
    },
    [sortColumn, sortAsc],
  );

  const confirmPortalGameVersion = useCallback(
    async (
      modNames: string[],
    ): Promise<{ ok: boolean; allow_requires_game_update: boolean }> => {
      const mods = Array.from(
        new Set(modNames.map((x) => String(x || '').trim()).filter(Boolean)),
      );
      if (!mods.length) return { ok: true, allow_requires_game_update: false };
      try {
        const batch = await api<ModInstallPlan>(
          '/api/mods/install-plan-batch',
          {
            method: 'POST',
            body: JSON.stringify({ mods }),
          },
        );
        if (!batch || batch.ok === false)
          return { ok: true, allow_requires_game_update: false };
        if (!batch.requires_game_update_confirmation)
          return { ok: true, allow_requires_game_update: false };
        const flow = await openModGameVersionConfirm(t, {
          title: t('mod_install_requires_newer_game_title'),
          gameVersion: String(batch.game_version || '').trim() || '—',
          modLines: modsNeedingGameLinesFromPlan(batch),
        });
        if (!flow.ok) return { ok: false, allow_requires_game_update: false };
        return {
          ok: true,
          allow_requires_game_update: flow.allow_requires_game_update,
        };
      } catch {
        return { ok: true, allow_requires_game_update: false };
      }
    },
    [t],
  );

  const applyPortalVersions = useCallback(
    (versions: Record<string, string>) => {
      const entries = Object.entries(versions);
      if (!entries.length) return;
      setCheckResults((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [name, version] of entries) {
          if (name && version && prev[name]?.version !== version) {
            next[name] = { ok: true, version };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [],
  );

  const installFromUrl = useCallback(
    async (rawModUrl?: string, overrideVersion?: string) => {
      if (serverBusy) {
        setModsMsg(t('server_running_mutate_blocked'), true);
        return;
      }
      if (blockUpdates) {
        setModsMsg(t('updates_blocked_by_instance_setting'), true);
        return;
      }
      const raw = (rawModUrl ?? installInput).trim();
      const parsed = parseModInput(raw);
      const mod = parsed.modName;
      const targetVersion = overrideVersion || parsed.version;
      if (!mod) {
        setInstallBlink(false);
        requestAnimationFrame(() => setInstallBlink(true));
        window.setTimeout(() => setInstallBlink(false), 1200);
        return;
      }
      modJob.openPreparing(t('mod_job_phase_collecting_deps'));
      try {
        const plan = await api<ModInstallPlan>('/api/mods/install-plan', {
          method: 'POST',
          body: JSON.stringify({ mod, version: targetVersion }),
        });
        if (plan?.ok === false) {
          modJob.close();
          const code = String(plan.error || 'install_plan_failed');
          if (code === 'requires_space_age') {
            setModsMsg(
              t('mod_requires_space_age', String(plan.mod || '').trim() || '?'),
              true,
            );
            return;
          }
          throw new Error(code);
        }
        const deps = Array.isArray(plan?.dependencies) ? plan.dependencies : [];
        const conflicts = installConflictsFromPlan(plan);
        const recommended = Array.isArray(plan?.recommended)
          ? plan.recommended
          : [];
        const titles = plan?.titles;
        let checkedRecommended: string[] = [];
        if (deps.length || conflicts.length || recommended.length) {
          modJob.close();
          const res = await modDepsConfirm(deps, 'install', t, {
            conflicts,
            recommended,
            titles,
          });
          if (!res.confirmed) return;
          checkedRecommended = res.recommendedToInstall || [];
        }
        let allowRg = false;
        if (plan?.requires_game_update_confirmation) {
          modJob.close();
          const flow = await openModGameVersionConfirm(t, {
            title: t('mod_install_requires_newer_game_title'),
            gameVersion: String(plan.game_version || '').trim() || '—',
            modLines: modsNeedingGameLinesFromPlan(plan),
          });
          if (!flow.ok) return;
          allowRg = flow.allow_requires_game_update;
        }
        setInstallInput('');
        if (checkedRecommended.length > 0) {
          await modJob.start('/api/mods/job/start-install-save', {
            mods: [
              targetVersion ? `${mod}@${targetVersion}` : mod,
              ...checkedRecommended,
            ],
            remove_old_zips: removeOldZips,
            allow_requires_game_update: allowRg,
          });
        } else {
          await modJob.start('/api/mods/job/start-install', {
            mod,
            version: targetVersion,
            remove_old_zips: removeOldZips,
            allow_requires_game_update: allowRg,
          });
        }
      } catch (e) {
        modJob.close();
        setModsMsg(
          localizeModError(
            e instanceof Error ? e.message : String(e),
            undefined,
            t,
          ),
          true,
        );
      }
    },
    [
      blockUpdates,
      installInput,
      modJob,
      removeOldZips,
      serverBusy,
      setModsMsg,
      t,
    ],
  );

  const uploadArchives = useCallback(
    async (fileList: FileList | null) => {
      if (blockUpdates) {
        setModsMsg(t('updates_blocked_by_instance_setting'), true);
        return;
      }
      if (!fileList?.length) {
        setModsMsg(t('mod_list_upload_select_file'), true);
        return;
      }
      const files = Array.from(fileList);
      const prepared: { f: File; isSettings: boolean }[] = [];
      const skipped: string[] = [];
      for (const f of files) {
        const lowerName = String(f.name || '').toLowerCase();
        const isSettings =
          lowerName === 'mod-settings.dat' || lowerName.endsWith('.dat');
        const isZip = lowerName.endsWith('.zip');
        if (!isSettings && !isZip) {
          skipped.push(f.name || '—');
          continue;
        }
        prepared.push({ f, isSettings });
      }
      if (!prepared.length) {
        setModsMsg(t('mod_list_upload_unknown_kind'), true);
        return;
      }

      async function sendOne(
        entry: { f: File; isSettings: boolean },
        confirmReplace: boolean,
        signal: AbortSignal,
        onProgress: (p: UploadProgressInfo) => void,
      ) {
        const fd = new FormData();
        fd.append(
          'file',
          entry.f,
          entry.f.name || (entry.isSettings ? 'mod-settings.dat' : 'mod.zip'),
        );
        if (confirmReplace) fd.append('confirm_replace', '1');
        const res = await uploadWithProgress<ModUploadResponse>(
          '/api/mods/upload',
          fd,
          { signal, onProgress },
        );
        if (res && res.ok === false) {
          const err = new Error(
            String(res.error || 'mod_upload_failed'),
          ) as Error & {
            code?: string;
            requiresSpaceAgeMod?: string;
          };
          err.code = String(res.error || '');
          if (res.mod_name) {
            err.requiresSpaceAgeMod = String(res.mod_name);
          }
          throw err;
        }
        return res;
      }

      let settingsBatchReplace = false;
      let anyZipOk = false;
      const uploadedModNames = new Set<string>();
      const uploadedDeps = new Set<string>();
      const uploadedConflicts = new Map<string, ModInstallConflictInfo>();
      const multi = prepared.length > 1;
      let lastUploadResult: ModUploadResponse | null = null;

      const title = multi
        ? t('upload_progress_title_mods_plural')
        : t('upload_progress_title_mods');

      try {
        const batchRes = await startUploadBatch<ModUploadResponse>(
          title,
          prepared.map((p) => p.f),
          async (_file, signal, onProgress, index) => {
            const entry = prepared[index];
            let j: ModUploadResponse;
            try {
              j = await sendOne(
                entry,
                !!(entry.isSettings && settingsBatchReplace),
                signal,
                onProgress,
              );
            } catch (e) {
              const err = e as Error & {
                code?: string;
                requiresSpaceAgeMod?: string;
              };
              if (
                err.code === 'mod_settings_exists' &&
                entry.isSettings &&
                !settingsBatchReplace
              ) {
                if (
                  !(await modConfirm(
                    t('mod_list_upload_settings_replace_confirm'),
                    t,
                  ))
                ) {
                  throw err;
                }
                settingsBatchReplace = true;
                j = await sendOne(entry, true, signal, onProgress);
              } else {
                throw e;
              }
            }
            lastUploadResult = j;
            if (j.kind !== 'mod_settings') {
              anyZipOk = true;
              const uploadedName = String(j.mod_name || '').trim();
              if (uploadedName) uploadedModNames.add(uploadedName);
              for (const dep of j.required_dependencies || []) {
                const d = String(dep || '').trim();
                if (d) uploadedDeps.add(d);
              }
              mergeInstallConflicts(j.install_conflicts, uploadedConflicts);
            }
            return j;
          },
        );

        if (batchRes.cancelled) {
          setModsMsg(t('upload_progress_cancelled'), false);
          await reload();
          return;
        }

        if (anyZipOk) {
          await reload();
          const existingNames = new Set(
            rawRows.map((m) => String(m.name || '').trim()).filter(Boolean),
          );
          const missingDeps = Array.from(uploadedDeps)
            .map((d) => String(d || '').trim())
            .filter(
              (d) => d && !uploadedModNames.has(d) && !existingNames.has(d),
            );
          const conflictList = Array.from(uploadedConflicts.values());
          if (missingDeps.length || conflictList.length) {
            const choice = await modDepsUploadChoice(
              missingDeps,
              t,
              conflictList,
            );
            if (choice !== 'download' && choice !== 'as_is') {
              for (const name of uploadedModNames) {
                try {
                  await api('/api/mods/remove', {
                    method: 'POST',
                    body: JSON.stringify({ name }),
                  });
                } catch {
                  /* ignore per-mod remove errors */
                }
              }
              await reload();
              setModsMsg(t('mod_list_upload_missing_deps_cancelled'), false);
              return;
            }
            const conflictsToDisable = conflictList
              .map((c) => c.name)
              .filter(Boolean);
            if (conflictsToDisable.length) {
              await api('/api/mods/disable-conflicts', {
                method: 'POST',
                body: JSON.stringify({ names: conflictsToDisable }),
              });
              await reload();
            }
            if (choice === 'download') {
              const gvOk = await confirmPortalGameVersion(missingDeps);
              if (!gvOk.ok) return;
              await modJob.start('/api/mods/job/start-install-save', {
                mods: missingDeps,
                remove_old_zips: removeOldZips,
                allow_requires_game_update: gvOk.allow_requires_game_update,
              });
            }
          }
        }

        const tail = skipped.length
          ? ' ' + t('mod_list_upload_skipped_warn', skipped.join(', '))
          : '';
        if (batchRes.errors.length) {
          // Errors are displayed directly in the upload progress modal window (UploadProgressModal),
          // which remains open upon error. Avoid spamming redundant toasts.
          if (skipped.length) {
            setModsMsg(
              t('mod_list_upload_skipped_warn', skipped.join(', ')),
              true,
            );
          }
          return;
        }
        if (multi) {
          setModsMsg(
            t('mod_list_upload_batch_all_ok', String(prepared.length)) + tail,
            false,
          );
        } else {
          const only = prepared[0];
          const uploadRes = lastUploadResult as ModUploadResponse | null;
          if (only.isSettings || uploadRes?.kind === 'mod_settings') {
            setModsMsg(t('mod_list_upload_settings_ok') + tail, false);
          } else {
            const disp = uploadRes?.name || only.f.name || '';
            setModsMsg(t('mod_list_upload_ok', disp) + tail, false);
          }
        }
      } catch (e) {
        setModsMsg(
          localizeModError(
            e instanceof Error ? e.message : String(e),
            undefined,
            t,
          ),
          true,
        );
      }
    },
    [
      blockUpdates,
      confirmPortalGameVersion,
      modJob,
      rawRows,
      reload,
      removeOldZips,
      setModsMsg,
      startUploadBatch,
      t,
    ],
  );

  const previewFromSave = useCallback(
    async (file: File) => {
      const title = t('upload_progress_title_save_preview');
      try {
        const batchRes = await startUploadBatch(
          title,
          [file],
          async (f, signal, onProgress) => {
            const fd = new FormData();
            fd.append('file', f, f.name || 'save.zip');
            return await uploadWithProgress<ModSavePreview>(
              '/api/mods/import-save/preview',
              fd,
              {
                signal,
                onProgress,
              },
            );
          },
        );

        if (batchRes.cancelled || !batchRes.results.length) return;
        const j = batchRes.results[0];
        const mods = Array.isArray(j?.mods) ? j.mods : [];
        const fvRaw = String(j?.factorio_version || '').trim();
        const fvDisp = normalizeFactorioDisplayVersion(fvRaw);
        const initialSyncMode: SaveSyncMode = hasPortalMods ? 'match' : 'add';
        const initialVersionMode: ModVersionDownloadMode = 'latest';
        setFromSaveState({
          filename: file.name || '',
          factorio: fvDisp || fvRaw,
          mods,
          missingCount: mods.filter(
            (m) => !isSaveModInstalledForMode(m, initialVersionMode),
          ).length,
          hasServerMods: hasPortalMods,
          syncMode: initialSyncMode,
          versionMode: initialVersionMode,
          error: '',
          preparing: false,
        });
      } catch (e) {
        setModsMsg(
          localizeModError(
            e instanceof Error ? e.message : String(e),
            undefined,
            t,
          ),
          true,
        );
      }
    },
    [hasPortalMods, setModsMsg, startUploadBatch, t],
  );

  const setFromSaveSyncMode = useCallback((syncMode: SaveSyncMode) => {
    setFromSaveState((prev) =>
      prev ? { ...prev, syncMode, error: '' } : null,
    );
  }, []);

  const setFromSaveVersionMode = useCallback(
    (versionMode: ModVersionDownloadMode) => {
      setFromSaveState((prev) =>
        prev
          ? {
              ...prev,
              versionMode,
              missingCount: prev.mods.filter(
                (m) => !isSaveModInstalledForMode(m, versionMode),
              ).length,
              error: '',
            }
          : null,
      );
    },
    [],
  );

  const closeFromSaveDialog = useCallback(() => {
    setFromSaveState(null);
  }, []);

  const confirmFromSaveDialog = useCallback(async () => {
    const st = fromSaveState;
    if (!st) return;
    if (blockUpdates) {
      setModsMsg(t('updates_blocked_by_instance_setting'), true);
      return;
    }
    const missingMods = st.mods.filter(
      (m) => m?.name && !isSaveModInstalledForMode(m, st.versionMode),
    );
    const names = missingMods
      .map((m) => {
        const n = String(m.name || '').trim();
        const v = String(m.version || '').trim();
        if (!n) return '';
        return st.versionMode === 'exact' && v ? `${n}@${v}` : n;
      })
      .filter(Boolean);
    const allSaveNames = st.mods
      .map((m) => String(m?.name || '').trim())
      .filter(Boolean);

    if (!names.length && st.syncMode !== 'match') {
      setFromSaveState({
        ...st,
        error: t('mods_from_save_nothing_to_download'),
      });
      return;
    }
    let gvOk = { ok: true, allow_requires_game_update: false };
    if (names.length > 0) {
      setFromSaveState({ ...st, preparing: true, error: '' });
      try {
        gvOk = await confirmPortalGameVersion(names);
      } finally {
        setFromSaveState((prev) =>
          prev ? { ...prev, preparing: false } : null,
        );
      }
      if (!gvOk.ok) return;
    }
    closeFromSaveDialog();
    await modJob.start('/api/mods/job/start-install-save', {
      mods: names,
      sync_mode: st.syncMode,
      match_mods: st.syncMode === 'match' ? allSaveNames : undefined,
      remove_old_zips: removeOldZips,
      allow_requires_game_update: gvOk.allow_requires_game_update,
    });
  }, [
    blockUpdates,
    closeFromSaveDialog,
    confirmPortalGameVersion,
    fromSaveState,
    modJob,
    removeOldZips,
    setModsMsg,
    t,
  ]);

  const updateSelected = useCallback(
    async (name: string, overrideVersion?: string) => {
      if (serverBusy) {
        setModsMsg(t('server_running_mutate_blocked'), true);
        return;
      }
      if (blockUpdates) {
        setModsMsg(t('updates_blocked_by_instance_setting'), true);
        return;
      }
      if (!name) return;
      modJob.openPreparing(t('mod_job_phase_collecting_deps'));
      try {
        const plan = await api<ModInstallPlan>('/api/mods/install-plan', {
          method: 'POST',
          body: JSON.stringify({ mod: name, version: overrideVersion }),
        });
        if (plan?.ok === false) {
          modJob.close();
          const code = String(plan.error || 'install_plan_failed');
          if (code === 'requires_space_age') {
            setModsMsg(
              t('mod_requires_space_age', String(plan.mod || '').trim() || '?'),
              true,
            );
            return;
          }
          throw new Error(code);
        }
        const rootMod = String(plan?.mod || name).trim();
        const toInstall = Array.isArray(plan?.to_install)
          ? plan.to_install
          : [];
        const depsToInstall = toInstall.filter((x) => {
          const n = String(x?.name || '').trim();
          return n && n !== rootMod;
        });
        const titles = plan?.titles;
        if (depsToInstall.length) {
          const depNames = depsToInstall
            .map((x) => String(x?.name || '').trim())
            .filter(Boolean);
          const conflicts = installConflictsFromPlan(plan);
          modJob.close();
          if (
            !(
              await modDepsConfirm(depNames, 'update', t, { conflicts, titles })
            ).confirmed
          )
            return;
        } else {
          const conflicts = installConflictsFromPlan(plan);
          if (conflicts.length) {
            modJob.close();
            if (
              !(await modDepsConfirm([], 'update', t, { conflicts, titles }))
                .confirmed
            )
              return;
          }
        }
        let allowRg = false;
        if (plan?.requires_game_update_confirmation) {
          modJob.close();
          const flow = await openModGameVersionConfirm(t, {
            title: t('mod_update_requires_newer_game_title'),
            gameVersion: String(plan.game_version || '').trim() || '—',
            modLines: modsNeedingGameLinesFromPlan(plan),
          });
          if (!flow.ok) return;
          allowRg = flow.allow_requires_game_update;
        }
        await modJob.start('/api/mods/job/start-update', {
          name,
          version: overrideVersion,
          remove_old_zips: removeOldZips,
          allow_requires_game_update: allowRg,
        });
      } catch (e) {
        modJob.close();
        setModsMsg(
          localizeModError(
            e instanceof Error ? e.message : String(e),
            undefined,
            t,
          ),
          true,
        );
      }
    },
    [blockUpdates, modJob, removeOldZips, serverBusy, setModsMsg, t],
  );

  /** Updates several mods in one job; a single name goes through the regular update flow. */
  const updateMany = useCallback(
    async (names: string[]) => {
      const list = Array.from(
        new Set(names.map((n) => n.trim()).filter(Boolean)),
      );
      if (list.length === 0) return;
      if (list.length === 1) {
        await updateSelected(list[0] as string);
        return;
      }
      if (serverBusy) {
        setModsMsg(t('server_running_mutate_blocked'), true);
        return;
      }
      if (blockUpdates) {
        setModsMsg(t('updates_blocked_by_instance_setting'), true);
        return;
      }
      modJob.openPreparing(t('mod_job_phase_collecting_deps'));
      try {
        const plan = await api<ModInstallPlan>('/api/mods/install-plan-batch', {
          method: 'POST',
          body: JSON.stringify({ mods: list }),
        });
        if (plan?.ok === false) {
          throw new Error(String(plan.error || 'install_plan_failed'));
        }
        let allowRg = false;
        if (plan?.requires_game_update_confirmation) {
          modJob.close();
          const flow = await openModGameVersionConfirm(t, {
            title: t('mod_update_requires_newer_game_title'),
            gameVersion: String(plan.game_version || '').trim() || '—',
            modLines: modsNeedingGameLinesFromPlan(plan),
          });
          if (!flow.ok) return;
          allowRg = flow.allow_requires_game_update;
        }
        await modJob.start('/api/mods/job/start-install-save', {
          mods: list,
          remove_old_zips: removeOldZips,
          allow_requires_game_update: allowRg,
        });
      } catch (e) {
        modJob.close();
        setModsMsg(
          localizeModError(
            e instanceof Error ? e.message : String(e),
            undefined,
            t,
          ),
          true,
        );
      }
    },
    [
      blockUpdates,
      modJob,
      removeOldZips,
      serverBusy,
      setModsMsg,
      t,
      updateSelected,
    ],
  );

  const updateAll = useCallback(async () => {
    if (serverBusy) {
      setModsMsg(t('server_running_mutate_blocked'), true);
      return;
    }
    if (blockUpdates) {
      setModsMsg(t('updates_blocked_by_instance_setting'), true);
      return;
    }
    try {
      const flow = await openModUpdateAllFlow(t, () =>
        api<ModInstallPlan>('/api/mods/update-all-plan'),
      );
      if (!flow.ok) return;
      await modJob.start('/api/mods/job/start-update-all', {
        remove_old_zips: removeOldZips,
        allow_requires_game_update: flow.allow_requires_game_update,
      });
    } catch (e) {
      setModsMsg(
        localizeModError(
          e instanceof Error ? e.message : String(e),
          undefined,
          t,
        ),
        true,
      );
    }
  }, [blockUpdates, modJob, removeOldZips, serverBusy, setModsMsg, t]);

  const toggleEnabled = useCallback(
    async (name: string, enabledNext: boolean) => {
      if (serverProcessBusy) {
        setModsMsg(t('server_running_mutate_blocked'), true);
        return;
      }
      const queryKey = ['mods', 'list', instanceId] as const;
      const prev = qc.getQueryData<ModsResponse>(queryKey);
      const toggleKey = String(name || '')
        .trim()
        .toLowerCase()
        .replace(/_/g, '-');
      qc.setQueryData<ModsResponse>(queryKey, (old) => {
        if (!old?.mods) return old;
        return {
          ...old,
          mods: old.mods.map((m) => {
            const key = String(m.name || '')
              .trim()
              .toLowerCase()
              .replace(/_/g, '-');
            return key === toggleKey ? { ...m, enabled: enabledNext } : m;
          }),
        };
      });
      try {
        const j = await api<{ ok?: boolean; error?: string }>(
          '/api/mods/toggle',
          {
            method: 'POST',
            body: JSON.stringify({ name, enabled: enabledNext }),
          },
        );
        if (!j?.ok) throw new Error(String(j?.error || 'toggle_failed'));
        await reload();
        void qc.invalidateQueries({ queryKey: ['players'] });
        if (modAffectsSpaceAgeMode(name)) {
          await invalidateSpaceAgeDependentQueries(qc);
        }
      } catch (e) {
        if (prev) qc.setQueryData(queryKey, prev);
        else await reload();
        setModsMsg(
          localizeModError(
            e instanceof Error ? e.message : String(e),
            undefined,
            t,
          ),
          true,
        );
      }
    },
    [instanceId, qc, reload, serverProcessBusy, setModsMsg, t],
  );

  const toggleAllEnabled = useCallback(async () => {
    if (serverProcessBusy) {
      setModsMsg(t('server_running_mutate_blocked'), true);
      return;
    }
    if (!hasPortalMods) return;
    const enabledNext = allNonBuiltinDisabled;
    const queryKey = ['mods', 'list', instanceId] as const;
    const prev = qc.getQueryData<ModsResponse>(queryKey);
    qc.setQueryData<ModsResponse>(queryKey, (old) => {
      if (!old?.mods) return old;
      return {
        ...old,
        mods: old.mods.map((m) =>
          m.is_builtin ? m : { ...m, enabled: enabledNext },
        ),
      };
    });
    try {
      const j = await api<{ ok?: boolean; error?: string; changed?: number }>(
        '/api/mods/toggle-all',
        {
          method: 'POST',
          body: JSON.stringify({ enabled: enabledNext }),
        },
      );
      if (!j?.ok) throw new Error(String(j?.error || 'toggle_all_failed'));
      await reload();
      void qc.invalidateQueries({ queryKey: ['players'] });
      const changed = Number(j.changed || 0);
      if (changed > 0) {
        setModsMsg(
          enabledNext
            ? t('mod_list_enable_all_ok', changed)
            : t('mod_list_disable_all_ok', changed),
          false,
        );
      }
    } catch (e) {
      if (prev) qc.setQueryData(queryKey, prev);
      else await reload();
      setModsMsg(
        localizeModError(
          e instanceof Error ? e.message : String(e),
          undefined,
          t,
        ),
        true,
      );
    }
  }, [
    allNonBuiltinDisabled,
    hasPortalMods,
    instanceId,
    qc,
    reload,
    serverProcessBusy,
    setModsMsg,
    t,
  ]);

  const disableIncompatibleMods = useCallback(
    async (explicitNames?: string[]) => {
      if (serverProcessBusy) {
        setModsMsg(t('server_running_mutate_blocked'), true);
        return false;
      }
      const names = (
        explicitNames?.length
          ? explicitNames
          : incompatibleEnabledMods.map((m) => m.name)
      )
        .map((n) => String(n || '').trim())
        .filter(Boolean);
      if (!names.length) return false;

      const labels = names.map((name) => {
        const hit = rawRows.find(
          (r) => r.name.toLowerCase() === name.toLowerCase(),
        );
        const title = hit?.display_name || name;
        return hit?.factorio_version
          ? `${title} (Factorio ${hit.factorio_version})`
          : title;
      });

      const confirmed = await new Promise<boolean>((resolve) => {
        let settled = false;
        const done = (val: boolean) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        openFccConfirmModal({
          title: t('mod_list_disable_incompatible_confirm_title'),
          message: [
            t(
              'mod_list_disable_incompatible_confirm_lead',
              names.length,
              gameVersion || '?',
            ),
            labels.join('\n'),
            t('mod_list_disable_incompatible_save_warning'),
          ].join('\n\n'),
          confirmLabel: t('mod_list_disable_incompatible_btn'),
          cancelLabel: t('common_cancel'),
          variant: 'danger',
          confirmIconName: 'mode_off_on',
          onConfirm: () => done(true),
          onCancel: () => done(false),
        });
      });

      if (!confirmed) return false;

      try {
        const j = await api<{
          ok?: boolean;
          error?: string;
          disabled?: string[];
        }>('/api/mods/disable-conflicts', {
          method: 'POST',
          body: JSON.stringify({ names }),
        });
        if (!j?.ok) {
          throw new Error(String(j?.error || 'disable_incompatible_failed'));
        }
        await reload();
        void qc.invalidateQueries({ queryKey: ['status'] });
        void qc.invalidateQueries({ queryKey: ['players'] });
        const count = Array.isArray(j.disabled)
          ? j.disabled.length
          : names.length;
        if (count > 0) {
          setModsMsg(t('mod_list_disable_incompatible_ok', count), false);
        }
        return true;
      } catch (e) {
        setModsMsg(
          localizeModError(
            e instanceof Error ? e.message : String(e),
            undefined,
            t,
          ),
          true,
        );
        return false;
      }
    },
    [
      gameVersion,
      incompatibleEnabledMods,
      qc,
      rawRows,
      reload,
      serverProcessBusy,
      setModsMsg,
      t,
    ],
  );

  const setVersion = useCallback(
    async (name: string, version: string) => {
      if (serverProcessBusy) {
        setModsMsg(t('server_running_mutate_blocked'), true);
        await reload();
        return;
      }
      if (blockUpdates) {
        setModsMsg(t('updates_blocked_by_instance_setting'), true);
        await reload();
        return;
      }
      await api('/api/mods/version', {
        method: 'POST',
        body: JSON.stringify({ name, version }),
      });
      setModsMsg(t('updated_successfully'), false);
      await reload();
    },
    [blockUpdates, reload, serverProcessBusy, setModsMsg, t],
  );

  const setRemoveOldZipsPref = useCallback(async (checked: boolean) => {
    setRemoveOldZips(checked);
    await api('/api/mods/prefs', {
      method: 'PUT',
      body: JSON.stringify({ remove_old_zips: checked }),
    });
  }, []);

  const downloadMod = useCallback(
    async (name: string) => {
      const row = rawRows.find((x) => x.name === name);
      if (row?.is_builtin) {
        setModsMsg(t('mod_list_cannot_download_builtin'), true);
        return;
      }
      await downloadBlob(
        `/api/mods/${encodeURIComponent(name)}/download`,
        `${name}.zip`,
      );
      setModsMsg(t('mod_list_download_ok', name), false);
    },
    [rawRows, setModsMsg, t],
  );

  const downloadAllArchiveName = useMemo(
    () => modsArchiveDownloadName(instanceName),
    [instanceName],
  );

  const downloadAllModsCount = useMemo(
    () =>
      rawRows.filter(
        (r) =>
          !r.is_builtin && (downloadAllIncludeDisabled || r.enabled !== false),
      ).length,
    [downloadAllIncludeDisabled, rawRows],
  );

  const openDownloadAllDialog = useCallback(() => {
    setDownloadAllConfirmOpen(true);
  }, []);

  const closeDownloadAllDialog = useCallback(() => {
    setDownloadAllConfirmOpen(false);
  }, []);

  const downloadAll = useCallback(async () => {
    setDownloadAllConfirmOpen(false);
    const defaultFilename = downloadAllArchiveName;
    const title = t('mod_list_download_all_progress_title');
    const url =
      `/api/mods/download-all?include_disabled=${downloadAllIncludeDisabled ? '1' : '0'}` +
      `&include_settings=${downloadAllIncludeSettings ? '1' : '0'}`;
    setModsMsg(t('mod_list_download_preparing'), false);
    const res = await startDownload(
      title,
      defaultFilename,
      async (signal, onProgress) => {
        const headers: Record<string, string> = {};
        const token = getToken();
        if (token) headers.Authorization = `Bearer ${token}`;
        const dlRes = await downloadWithProgress(url, {
          headers,
          signal,
          onProgress,
          defaultFilename,
        });
        return dlRes.filename;
      },
    );
    if (!res.cancelled) {
      setModsMsg(t('mod_list_download_all_ok'), false);
    }
  }, [
    downloadAllArchiveName,
    downloadAllIncludeDisabled,
    downloadAllIncludeSettings,
    setModsMsg,
    startDownload,
    t,
  ]);

  const removeMod = useCallback(
    async (name: string) => {
      const row = rawRows.find((x) => x.name === name);
      if (!row) return;
      if (row.is_builtin) {
        setModsMsg(t('mod_list_cannot_remove_builtin'), true);
        return;
      }
      if (serverProcessBusy) {
        setModsMsg(t('server_running_mutate_blocked'), true);
        return;
      }
      const versions = (row.available_versions || []).filter(Boolean);
      if (versions.length > 1) {
        openVersionPicker(name);
        return;
      }
      openFccConfirmModal({
        title: t('mod_list_remove_mod_btn'),
        message: t(
          'mod_list_remove_confirm',
          row.display_name || row.name || name,
        ),
        confirmLabel: t('mod_list_remove_mod_btn'),
        cancelLabel: t('common_cancel'),
        variant: 'danger',
        onConfirm: async () => {
          try {
            const res = await api<{ ok?: boolean; error?: string }>(
              '/api/mods/remove',
              {
                method: 'POST',
                body: JSON.stringify({ name }),
              },
            );
            if (res?.ok === false) {
              throw new Error(res.error || 'remove_failed');
            }
            setModsMsg(t('updated_successfully'), false);
            await reload();
          } catch (err: unknown) {
            const text = err instanceof Error ? err.message : String(err);
            setModsMsg(text, true);
          }
        },
      });
    },
    [rawRows, reload, serverProcessBusy, setModsMsg, t, openVersionPicker],
  );

  const openModCard = useCallback(
    (
      row: { name: string; display_name?: string; is_builtin?: boolean },
      tab: ModCardTab = 'description',
    ) => {
      if (!row.name || row.is_builtin) return;
      setModCardRequest({
        name: row.name,
        title: row.display_name || row.name,
        tab,
        nonce: Date.now(),
      });
      setInstallModalOpen(true);
    },
    [],
  );

  const clearModCardRequest = useCallback(() => {
    setModCardRequest(null);
  }, []);

  const openUpdatesModal = useCallback(() => {
    setUpdatesModeRequest({ onlyUpdates: true, ts: Date.now() });
    setInstallModalOpen(true);
  }, []);

  const clearUpdatesModeRequest = useCallback(() => {
    setUpdatesModeRequest(null);
  }, []);

  const loadRollbackPoints = useCallback(async () => {
    setRollbackLoading(true);
    try {
      const res = await api<{
        ok?: boolean;
        error?: string;
        items?: ModRollbackPoint[];
      }>('/api/mods/rollbacks');
      if (res?.ok === false) {
        throw new Error(
          localizeModError(String(res.error || 'load_failed'), undefined, t),
        );
      }
      setRollbackPoints(Array.isArray(res?.items) ? res.items : []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setModsMsg(localizeModError(msg, undefined, t), true);
    } finally {
      setRollbackLoading(false);
    }
  }, [setModsMsg, t]);

  const openRollbackModal = useCallback(() => {
    if (serverBusy) return;
    setRollbackModalOpen(true);
    void loadRollbackPoints();
  }, [loadRollbackPoints, serverBusy]);

  const closeRollbackModal = useCallback(() => {
    if (rollbackRestoring || rollbackClearing) return;
    setRollbackModalOpen(false);
  }, [rollbackClearing, rollbackRestoring]);

  const clearRollbackPoints = useCallback(async () => {
    if (rollbackRestoring || rollbackClearing) return;
    setRollbackClearing(true);
    try {
      const res = await api<{
        ok?: boolean;
        error?: string;
      }>('/api/mods/rollbacks/clear', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (res?.ok === false) {
        throw new Error(String(res.error || 'rollback_clear_failed'));
      }
      setRollbackPoints([]);
      setRollbackModalOpen(false);
      setModsMsg(t('mod_rollback_cleared_ok'), false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['mods'] }),
        qc.invalidateQueries({ queryKey: ['instances'] }),
      ]);
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : String(err);
      setModsMsg(localizeModError(raw, undefined, t), true);
    } finally {
      setRollbackClearing(false);
    }
  }, [qc, rollbackClearing, rollbackRestoring, setModsMsg, t]);

  const restoreRollbackPoint = useCallback(
    async (id: string) => {
      if (!id || serverBusy || rollbackRestoring) return;
      setRollbackRestoring(true);
      try {
        const res = await api<{
          ok?: boolean;
          error?: string;
        }>('/api/mods/rollbacks/restore', {
          method: 'POST',
          body: JSON.stringify({ id }),
        });
        if (res?.ok === false) {
          throw new Error(String(res.error || 'rollback_failed'));
        }
        setRollbackModalOpen(false);
        setModsMsg(t('mod_rollback_restored_ok'), false);
        await Promise.all([
          qc.invalidateQueries({ queryKey: ['mods'] }),
          qc.invalidateQueries({ queryKey: ['modpacks'] }),
          qc.invalidateQueries({ queryKey: ['mod-settings'] }),
        ]);
        invalidateSpaceAgeDependentQueries(qc);
      } catch (err: unknown) {
        const raw = err instanceof Error ? err.message : String(err);
        setModsMsg(localizeModError(raw, undefined, t), true);
      } finally {
        setRollbackRestoring(false);
      }
    },
    [qc, rollbackRestoring, serverBusy, setModsMsg, t],
  );

  const handleError = useCallback(
    (e: unknown) => {
      const text = e instanceof Error ? e.message : String(e);
      setModsMsg(text, true);
    },
    [setModsMsg],
  );

  return {
    rows,
    rawRows: displayRows,
    loading: query.isLoading,
    search,
    setSearch,
    selectedMod,
    setSelectedMod,
    sortColumn,
    sortAsc,
    toggleSort,
    serverBusy,
    serverProcessBusy,
    blockUpdates,
    hasPortalMods,
    portalUsername,
    portalUsernameSource,
    allNonBuiltinDisabled,
    removeOldZips,
    setRemoveOldZipsPref,
    activeModpack,
    gameVersion,
    incompatibleEnabledMods,
    reload,
    toggleEnabled,
    toggleAllEnabled,
    disableIncompatibleMods,
    setVersion,
    downloadMod,
    downloadAll,
    downloadAllConfirmOpen,
    downloadAllArchiveName,
    downloadAllModsCount,
    downloadAllIncludeDisabled,
    setDownloadAllIncludeDisabled,
    downloadAllIncludeSettings,
    setDownloadAllIncludeSettings,
    openDownloadAllDialog,
    closeDownloadAllDialog,
    removeMod,
    openModCard,
    modCardRequest,
    clearModCardRequest,
    openUpdatesModal,
    updatesModeRequest,
    clearUpdatesModeRequest,
    handleError,
    modJob,
    instanceId,
    installModalOpen,
    openInstallModal,
    closeInstallModal,
    installInput,
    setInstallInput,
    installBlink,
    installFromUrl,
    uploadArchives,
    previewFromSave,
    fromSaveState,
    setFromSaveSyncMode,
    setFromSaveVersionMode,
    closeFromSaveDialog,
    confirmFromSaveDialog,
    updateSelected,
    updateMany,
    updateAll,
    applyPortalVersions,
    portalVersionsModalOpen,
    portalVersionsModalMod,
    openVersionPicker,
    closeVersionPicker,
    rollbackCount,
    rollbacksEnabled,
    rollbackModalOpen,
    rollbackPoints,
    rollbackLoading,
    rollbackRestoring,
    rollbackClearing,
    openRollbackModal,
    closeRollbackModal,
    restoreRollbackPoint,
    clearRollbackPoints,
  };
}

export type ModsApi = ReturnType<typeof useMods>;
