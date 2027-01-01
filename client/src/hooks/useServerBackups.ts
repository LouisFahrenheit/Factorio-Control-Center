import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, getToken } from '../api/client';
import { notifyOk } from '../lib/notify';
import { notifyApiError } from '../lib/networkErrors';
import { useUploadProgress } from '../context/UploadProgressContext';
import { uploadWithProgress } from '../api/uploadWithProgress';
import type { BackupDeleteScope } from '../types/cloudBackup';
import type {
  InstanceBackupCheckState,
  ServerBackupInspectResponse,
  ServerBackupManualRunPayload,
  ServerBackupPolicy,
  ServerBackupPolicyPayload,
  ServerBackupRecord,
  ServerBackupRestorePayload,
  ServerBackupUploadPayload,
} from '../types/serverBackup';

interface ServerBackupsListResponse {
  ok: boolean;
  items: ServerBackupRecord[];
  totalVaultBytes: number;
  pinnedCount: number;
  checkStates: Record<string, InstanceBackupCheckState>;
}

interface RunBackupResultItem {
  instanceId: string;
  instanceName: string;
  status: 'backed_up' | 'skipped_unchanged' | 'failed';
  error?: string;
}

export function useServerBackups(
  enabled: boolean,
  t: (key: string, ...args: (string | number)[]) => string,
) {
  const qc = useQueryClient();
  const { startUploadBatch } = useUploadProgress();
  const [runningManual, setRunningManual] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [runningPolicyId, setRunningPolicyId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  const recordsQuery = useQuery({
    queryKey: ['server-backups', 'records'],
    queryFn: () => api<ServerBackupsListResponse>('/api/server-backups'),
    enabled,
    staleTime: 10_000,
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      const anyPending = items.some((it) =>
        it.cloudReplicas?.some(
          (r) => r.status === 'pending' || r.status === 'uploading',
        ),
      );
      return anyPending ? 3500 : false;
    },
  });

  const policiesQuery = useQuery({
    queryKey: ['server-backups', 'policies'],
    queryFn: () =>
      api<{ ok: boolean; items: ServerBackupPolicy[] }>(
        '/api/server-backups/policies',
      ),
    enabled,
    staleTime: 15_000,
  });

  const invalidateAll = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['server-backups'] });
    void qc.invalidateQueries({ queryKey: ['backup', 'list'] });
    void qc.invalidateQueries({ queryKey: ['backup-storages'] });
  }, [qc]);

  const reload = useCallback(async () => {
    try {
      await api('/api/server-backups/reconcile', { method: 'POST' });
    } catch {
      /* ignore reconcile errors on refresh */
    }
    invalidateAll();
  }, [invalidateAll]);

  const runManualBackup = useCallback(
    async (payload: ServerBackupManualRunPayload): Promise<boolean> => {
      setRunningManual(true);
      try {
        const res = await api<{ ok: boolean; results: RunBackupResultItem[] }>(
          '/api/server-backups/run',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          },
        );
        const list = res.results ?? [];
        const created = list.filter((r) => r.status === 'backed_up').length;
        const skipped = list.filter(
          (r) => r.status === 'skipped_unchanged',
        ).length;
        const failed = list.filter((r) => r.status === 'failed');

        if (failed.length > 0 && created === 0) {
          throw new Error(failed[0].error || 'backup_failed');
        }
        if (created > 0) {
          notifyOk(t('srv_backup_run_done_ok', created));
        } else if (skipped > 0) {
          notifyOk(t('srv_backup_run_skipped_unchanged'));
        }
        invalidateAll();
        return true;
      } catch (e) {
        notifyApiError(t('srv_backup_run_err'), e, t);
        return false;
      } finally {
        setRunningManual(false);
      }
    },
    [invalidateAll, t],
  );

  const uploadBackup = useCallback(
    async (payload: ServerBackupUploadPayload): Promise<boolean> => {
      if (payload.files.length === 0) return false;
      setUploading(true);
      const title = t('upload_progress_title_backup');
      try {
        const displayFile =
          payload.files.length === 1
            ? payload.files[0]
            : new File([], payload.files.map((f) => f.name).join(' + '));

        const batchRes = await startUploadBatch(
          title,
          [displayFile],
          async (_placeholder, signal, onProgress) => {
            const formData = new FormData();
            formData.append('instanceId', payload.instanceId);
            formData.append('pinned', payload.pinned ? '1' : '0');
            if (payload.customLabel) {
              formData.append('customLabel', payload.customLabel);
            }
            for (const f of payload.files) {
              formData.append('files', f);
            }
            return await uploadWithProgress(
              '/api/server-backups/upload',
              formData,
              {
                signal,
                onProgress,
              },
            );
          },
        );

        if (batchRes.cancelled) {
          return false;
        }
        if (batchRes.errors.length) {
          throw batchRes.errors[0].error;
        }

        notifyOk(
          t('backup_upload_ok'),
          payload.customLabel || payload.files.map((f) => f.name).join(', '),
        );
        invalidateAll();
        return true;
      } catch (e) {
        notifyApiError(t('backup_upload_err'), e, t);
        return false;
      } finally {
        setUploading(false);
      }
    },
    [invalidateAll, startUploadBatch, t],
  );

  const setPin = useCallback(
    async (
      record: ServerBackupRecord,
      pinned: boolean,
      pinNote?: string,
    ): Promise<boolean> => {
      try {
        await api(`/api/server-backups/${encodeURIComponent(record.id)}/pin`, {
          method: 'PATCH',
          body: JSON.stringify({ pinned, pinNote }),
        });
        notifyOk(
          pinned ? t('srv_backup_pinned_ok') : t('srv_backup_unpinned_ok'),
          record.displayName,
        );
        invalidateAll();
        return true;
      } catch (e) {
        notifyApiError(t('srv_backup_pin_err'), e, t);
        return false;
      }
    },
    [invalidateAll, t],
  );

  const renameBackup = useCallback(
    async (id: string, displayName: string): Promise<boolean> => {
      try {
        await api(`/api/server-backups/${encodeURIComponent(id)}/rename`, {
          method: 'PATCH',
          body: JSON.stringify({ displayName }),
        });
        notifyOk(t('srv_backup_renamed_ok'), displayName);
        invalidateAll();
        return true;
      } catch (e) {
        notifyApiError(t('srv_backup_rename_err'), e, t);
        return false;
      }
    },
    [invalidateAll, t],
  );

  const deleteBackup = useCallback(
    async (
      record: ServerBackupRecord,
      scope: BackupDeleteScope = 'everywhere',
    ): Promise<boolean> => {
      try {
        const params = new URLSearchParams();
        if (record.pinned) params.set('confirm_pinned', '1');
        if (scope === 'local_only') params.set('scope', 'local_only');
        const qs = params.toString() ? `?${params.toString()}` : '';
        await api(`/api/server-backups/${encodeURIComponent(record.id)}${qs}`, {
          method: 'DELETE',
        });
        notifyOk(t('backup_deleted_ok'), record.displayName);
        invalidateAll();
        return true;
      } catch (e) {
        notifyApiError(t('backup_delete_err'), e, t);
        return false;
      }
    },
    [invalidateAll, t],
  );

  const downloadPart = useCallback(
    async (record: ServerBackupRecord, kind: 'save' | 'configs' | 'mods') => {
      try {
        const token = getToken();
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        const endpoint =
          kind === 'save'
            ? 'download-save'
            : kind === 'mods'
              ? 'download-mods'
              : 'download-configs';
        const res = await fetch(
          `/api/server-backups/${encodeURIComponent(record.id)}/${endpoint}`,
          { headers },
        );
        if (!res.ok) {
          throw new Error((await res.text()) || res.statusText);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const safeStem =
          record.displayName.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'backup';
        a.href = url;
        a.download =
          kind === 'save'
            ? `${safeStem}.zip`
            : kind === 'mods'
              ? `${safeStem}.mods.zip`
              : `${safeStem}.configs.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (e) {
        notifyApiError(t('backup_download_err'), e, t);
      }
    },
    [t],
  );

  const inspectForTarget = useCallback(
    async (
      backupId: string,
      targetInstanceId: string,
    ): Promise<ServerBackupInspectResponse> => {
      const qs = new URLSearchParams({
        target_instance_id: targetInstanceId,
      });
      return api<ServerBackupInspectResponse>(
        `/api/server-backups/${encodeURIComponent(backupId)}/inspect?${qs.toString()}`,
      );
    },
    [],
  );

  const restoreBackup = useCallback(
    async (
      backupId: string,
      payload: ServerBackupRestorePayload,
    ): Promise<boolean> => {
      setRestoring(true);
      const refreshTimer = window.setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ['instances'] });
      }, 250);
      try {
        const res = await api<{
          ok: boolean;
          targetServerName: string;
          downloadedMods: string[];
        }>(`/api/server-backups/${encodeURIComponent(backupId)}/restore`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        notifyOk(t('srv_backup_restored_ok', res.targetServerName));
        invalidateAll();
        void qc.invalidateQueries({ queryKey: ['instances'] });
        void qc.invalidateQueries({ queryKey: ['saves'] });
        void qc.invalidateQueries({ queryKey: ['mods'] });
        void qc.invalidateQueries({ queryKey: ['players'] });
        void qc.invalidateQueries({ queryKey: ['logs'] });
        return true;
      } catch (e) {
        notifyApiError(t('srv_backup_restore_err'), e, t);
        void qc.invalidateQueries({ queryKey: ['players'] });
        void qc.invalidateQueries({ queryKey: ['logs'] });
        return false;
      } finally {
        window.clearTimeout(refreshTimer);
        setRestoring(false);
        void qc.invalidateQueries({ queryKey: ['instances'] });
      }
    },
    [invalidateAll, qc, t],
  );

  const savePolicy = useCallback(
    async (
      payload: ServerBackupPolicyPayload,
      editId?: string | null,
    ): Promise<boolean> => {
      setPolicyBusy(true);
      try {
        if (editId) {
          await api(
            `/api/server-backups/policies/${encodeURIComponent(editId)}`,
            {
              method: 'PUT',
              body: JSON.stringify(payload),
            },
          );
        } else {
          await api('/api/server-backups/policies', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
        }
        notifyOk(t('srv_backup_policy_saved_ok'), payload.name);
        invalidateAll();
        return true;
      } catch (e) {
        notifyApiError(t('srv_backup_policy_save_err'), e, t);
        return false;
      } finally {
        setPolicyBusy(false);
      }
    },
    [invalidateAll, t],
  );

  const togglePolicyEnabled = useCallback(
    async (policy: ServerBackupPolicy, nextEnabled: boolean) => {
      try {
        await api(
          `/api/server-backups/policies/${encodeURIComponent(policy.id)}`,
          {
            method: 'PUT',
            body: JSON.stringify({ enabled: nextEnabled }),
          },
        );
        invalidateAll();
      } catch (e) {
        notifyApiError(t('srv_backup_policy_save_err'), e, t);
      }
    },
    [invalidateAll, t],
  );

  const toggleAllPoliciesEnabled = useCallback(
    async (policiesToToggle: ServerBackupPolicy[], nextEnabled: boolean) => {
      if (policiesToToggle.length === 0) return;
      setPolicyBusy(true);
      try {
        const results = await Promise.allSettled(
          policiesToToggle.map((p) =>
            api(`/api/server-backups/policies/${encodeURIComponent(p.id)}`, {
              method: 'PUT',
              body: JSON.stringify({ enabled: nextEnabled }),
            }),
          ),
        );
        const failed = results.find(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );
        if (failed) {
          notifyApiError(t('srv_backup_policy_save_err'), failed.reason, t);
        } else {
          notifyOk(
            t(
              nextEnabled
                ? 'srv_backup_policies_enabled_all_ok'
                : 'srv_backup_policies_paused_all_ok',
            ),
            String(policiesToToggle.length),
          );
        }
        invalidateAll();
      } finally {
        setPolicyBusy(false);
      }
    },
    [invalidateAll, t],
  );

  const deletePolicy = useCallback(
    async (policy: ServerBackupPolicy): Promise<boolean> => {
      try {
        await api(
          `/api/server-backups/policies/${encodeURIComponent(policy.id)}`,
          { method: 'DELETE' },
        );
        notifyOk(t('srv_backup_policy_deleted_ok'), policy.name);
        invalidateAll();
        return true;
      } catch (e) {
        notifyApiError(t('srv_backup_policy_delete_err'), e, t);
        return false;
      }
    },
    [invalidateAll, t],
  );

  const runPolicyNow = useCallback(
    async (policy: ServerBackupPolicy) => {
      setRunningPolicyId(policy.id);
      try {
        const res = await api<{
          ok: boolean;
          results: RunBackupResultItem[];
        }>(
          `/api/server-backups/policies/${encodeURIComponent(policy.id)}/run-now`,
          { method: 'POST' },
        );
        const created = (res.results ?? []).filter(
          (r) => r.status === 'backed_up',
        ).length;
        if (created > 0) {
          notifyOk(t('srv_backup_run_done_ok', created), policy.name);
        } else {
          notifyOk(t('srv_backup_run_skipped_unchanged'), policy.name);
        }
        invalidateAll();
      } catch (e) {
        notifyApiError(t('srv_backup_run_err'), e, t);
      } finally {
        setRunningPolicyId(null);
      }
    },
    [invalidateAll, t],
  );

  return {
    records: recordsQuery.data?.items ?? [],
    totalVaultBytes: recordsQuery.data?.totalVaultBytes ?? 0,
    pinnedCount: recordsQuery.data?.pinnedCount ?? 0,
    checkStates: recordsQuery.data?.checkStates ?? {},
    policies: policiesQuery.data?.items ?? [],
    loading: recordsQuery.isLoading || policiesQuery.isLoading,
    runningManual,
    uploading,
    policyBusy,
    runningPolicyId,
    restoring,
    reload,
    runManualBackup,
    uploadBackup,
    setPin,
    renameBackup,
    deleteBackup,
    downloadPart,
    inspectForTarget,
    restoreBackup,
    savePolicy,
    togglePolicyEnabled,
    toggleAllPoliciesEnabled,
    deletePolicy,
    runPolicyNow,
  };
}

export type ServerBackupsApi = ReturnType<typeof useServerBackups>;
