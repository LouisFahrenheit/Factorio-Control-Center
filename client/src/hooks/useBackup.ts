import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, getToken } from '../api/client';
import { notifyOk } from '../lib/notify';
import { notifyApiError } from '../lib/networkErrors';
import { useUploadProgress } from '../context/UploadProgressContext';
import { uploadWithProgress } from '../api/uploadWithProgress';
import type {
  BackupCloudReplicaSummaryDto,
  BackupDeleteScope,
} from '../types/cloudBackup';

export interface BackupEntry {
  id: string;
  filename: string;
  createdAt: string;
  sizeBytes: number;
  sections: string[];
  fccVersion: string;
  type?: 'manual' | 'auto' | 'uploaded';
  pinned?: boolean;
  pinNote?: string;
  hasLocalFiles?: boolean;
  cloudReplicas?: BackupCloudReplicaSummaryDto[];
}

export interface BackupCreateOptions {
  includeMetrics: boolean;
  includeLogs: boolean;
  type?: 'manual' | 'auto' | 'uploaded';
  storageTargetIds?: string[];
}

export interface AutoBackupSettings {
  enabled: boolean;
  intervalHours: number;
  maxCount: number;
  includeMetrics: boolean;
  includeLogs: boolean;
  lastRunAt: string;
  nextRunAt: string;
}

export type RestoreMode = 'all' | 'db_only' | 'files_only';

export function useBackup(
  enabled: boolean,
  t: (key: string, ...args: (string | number)[]) => string,
) {
  const qc = useQueryClient();
  const { startUploadBatch } = useUploadProgress();
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<BackupEntry | null>(null);
  const [restoreMode, setRestoreMode] = useState<RestoreMode>('all');
  const [restoreEnv, setRestoreEnv] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);

  const listQuery = useQuery({
    queryKey: ['backup', 'list'],
    queryFn: () =>
      api<{ ok: boolean; items: BackupEntry[] }>('/api/backup/list'),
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

  const settingsQuery = useQuery({
    queryKey: ['backup', 'settings'],
    queryFn: () =>
      api<{ ok: boolean; settings: AutoBackupSettings }>(
        '/api/backup/settings',
      ),
    enabled,
    staleTime: 30_000,
  });

  const reload = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['backup'] });
    void qc.invalidateQueries({ queryKey: ['backup-storages'] });
  }, [qc]);

  const createBackup = useCallback(
    async (opts: BackupCreateOptions) => {
      setCreating(true);
      try {
        const res = await api<{ ok?: boolean; entry?: BackupEntry }>(
          '/api/backup/create',
          {
            method: 'POST',
            body: JSON.stringify(opts),
          },
        );
        notifyOk(t('backup_created_ok'), res?.entry?.filename);
        reload();
      } catch (e) {
        notifyApiError(t('backup_create_err'), e, t);
      } finally {
        setCreating(false);
      }
    },
    [reload, t],
  );

  const downloadBackup = useCallback(
    async (entry: BackupEntry) => {
      try {
        const token = getToken();
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(
          `/api/backup/${encodeURIComponent(entry.id)}/download`,
          { headers },
        );
        if (!res.ok) {
          throw new Error((await res.text()) || res.statusText);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = entry.filename;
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

  const deleteBackup = useCallback(
    async (entry: BackupEntry, scope: BackupDeleteScope = 'everywhere') => {
      try {
        const qs = scope === 'local_only' ? '?scope=local_only' : '';
        await api(`/api/backup/${encodeURIComponent(entry.id)}${qs}`, {
          method: 'DELETE',
        });
        notifyOk(t('backup_deleted_ok'), entry.filename);
        reload();
      } catch (e) {
        notifyApiError(t('backup_delete_err'), e, t);
      }
    },
    [reload, t],
  );

  const setPin = useCallback(
    async (
      entry: BackupEntry,
      pinned: boolean,
      pinNote?: string,
    ): Promise<boolean> => {
      try {
        await api(`/api/backup/${encodeURIComponent(entry.id)}/pin`, {
          method: 'PATCH',
          body: JSON.stringify({ pinned, pinNote }),
        });
        notifyOk(
          pinned ? t('srv_backup_pinned_ok') : t('srv_backup_unpinned_ok'),
          entry.filename,
        );
        reload();
        return true;
      } catch (e) {
        notifyApiError(t('srv_backup_pin_err'), e, t);
        return false;
      }
    },
    [reload, t],
  );

  const openRestoreConfirm = useCallback((entry: BackupEntry) => {
    setRestoreTarget(entry);
    setRestoreMode('all');
    setRestoreEnv(false);
    setRestoreConfirmOpen(true);
  }, []);

  const closeRestoreConfirm = useCallback(() => {
    setRestoreConfirmOpen(false);
    setRestoreTarget(null);
  }, []);

  const confirmRestore = useCallback(async () => {
    if (!restoreTarget) return;
    const target = restoreTarget;
    setRestoring(true);
    closeRestoreConfirm();
    try {
      await api(`/api/backup/${encodeURIComponent(target.id)}/restore`, {
        method: 'POST',
        body: JSON.stringify({ mode: restoreMode, restoreEnv }),
      });
      notifyOk(t('backup_restore_ok'), t('backup_restore_restarting'));

      // Wait for server to actually exit before polling (exit timer is 1500ms)
      let attempts = 0;
      const maxAttempts = 30; // 60 seconds max
      const startPolling = () => {
        const checkInterval = setInterval(async () => {
          attempts++;
          try {
            const check = await fetch('/api/health');
            if (check.ok) {
              clearInterval(checkInterval);
              window.location.reload();
            }
          } catch {
            // server still restarting — expected
          }
          if (attempts >= maxAttempts) {
            clearInterval(checkInterval);
            window.location.reload();
          }
        }, 2000);
      };
      setTimeout(startPolling, 3000);
    } catch (e) {
      notifyApiError(t('backup_restore_err'), e, t);
      setRestoring(false);
    }
  }, [restoreTarget, restoreMode, restoreEnv, closeRestoreConfirm, t]);

  const saveAutoSettings = useCallback(
    async (patch: Partial<AutoBackupSettings>) => {
      setSettingsBusy(true);
      try {
        await api('/api/backup/settings', {
          method: 'PUT',
          body: JSON.stringify(patch),
        });
        notifyOk(t('backup_settings_saved_ok'));
        void qc.invalidateQueries({ queryKey: ['backup', 'settings'] });
      } catch (e) {
        notifyApiError(t('backup_settings_err'), e, t);
      } finally {
        setSettingsBusy(false);
      }
    },
    [qc, t],
  );

  const [uploading, setUploading] = useState(false);

  const uploadBackup = useCallback(
    async (file: File) => {
      setUploading(true);
      const title = t('upload_progress_title_backup');
      try {
        const batchRes = await startUploadBatch(
          title,
          [file],
          async (f, signal, onProgress) => {
            const formData = new FormData();
            formData.append('file', f);
            return await uploadWithProgress('/api/backup/upload', formData, {
              signal,
              onProgress,
            });
          },
        );

        if (batchRes.cancelled) {
          return;
        }

        if (batchRes.errors.length) {
          throw batchRes.errors[0].error;
        }

        notifyOk(t('backup_upload_ok'), file.name);
        reload();
      } catch (e) {
        notifyApiError(t('backup_upload_err'), e, t);
      } finally {
        setUploading(false);
      }
    },
    [reload, startUploadBatch, t],
  );

  return {
    items: listQuery.data?.items ?? [],
    loading: listQuery.isLoading,
    creating,
    uploading,
    restoring,
    restoreConfirmOpen,
    restoreTarget,
    restoreMode,
    setRestoreMode,
    restoreEnv,
    setRestoreEnv,
    autoSettings: settingsQuery.data?.settings ?? null,
    settingsBusy,
    createBackup,
    uploadBackup,
    downloadBackup,
    deleteBackup,
    setPin,
    openRestoreConfirm,
    closeRestoreConfirm,
    confirmRestore,
    saveAutoSettings,
    reload,
  };
}
