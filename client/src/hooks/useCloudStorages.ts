import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { localizeApiError } from '../lib/apiErrorUtils';
import { notifyErr, notifyOk } from '../lib/notify';
import { notifyApiError } from '../lib/networkErrors';
import type {
  BackupStorageTargetDto,
  BackupStorageTargetPayload,
  CloudDiscoveryResultDto,
  PublicStorageTargetOption,
} from '../types/cloudBackup';

export function useCloudStorages(
  enabled: boolean,
  isAdminUser: boolean,
  t: (key: string, ...args: (string | number)[]) => string,
) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testingDraft, setTestingDraft] = useState(false);
  const [discoveringId, setDiscoveringId] = useState<string | null>(null);
  const [retryingReplicaId, setRetryingReplicaId] = useState<string | null>(
    null,
  );

  const optionsQuery = useQuery({
    queryKey: ['backup-storages', 'options'],
    queryFn: () =>
      api<{ ok: boolean; items: PublicStorageTargetOption[] }>(
        '/api/backup-storages/options',
      ),
    enabled,
    staleTime: 15_000,
  });

  const targetsQuery = useQuery({
    queryKey: ['backup-storages', 'list'],
    queryFn: () =>
      api<{ ok: boolean; items: BackupStorageTargetDto[] }>(
        '/api/backup-storages',
      ),
    enabled: enabled && isAdminUser,
    staleTime: 10_000,
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((x) => x.pendingCount > 0) ? 3500 : false;
    },
  });

  const invalidateAll = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['backup-storages'] });
    void qc.invalidateQueries({ queryKey: ['server-backups'] });
    void qc.invalidateQueries({ queryKey: ['backup', 'list'] });
  }, [qc]);

  const saveTarget = useCallback(
    async (
      payload: BackupStorageTargetPayload,
      editId?: string | null,
    ): Promise<boolean> => {
      setSaving(true);
      try {
        if (editId) {
          await api(`/api/backup-storages/${encodeURIComponent(editId)}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          });
          notifyOk(t('cloud_storage_updated_ok'), payload.name);
        } else {
          await api('/api/backup-storages', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          notifyOk(t('cloud_storage_created_ok'), payload.name);
        }
        invalidateAll();
        return true;
      } catch (e) {
        notifyApiError(t('cloud_storage_save_err'), e, t);
        return false;
      } finally {
        setSaving(false);
      }
    },
    [invalidateAll, t],
  );

  const toggleTargetEnabled = useCallback(
    async (target: BackupStorageTargetDto, nextEnabled: boolean) => {
      try {
        await api(`/api/backup-storages/${encodeURIComponent(target.id)}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: target.name,
            provider: target.provider,
            enabled: nextEnabled,
          }),
        });
        invalidateAll();
      } catch (e) {
        notifyApiError(t('cloud_storage_save_err'), e, t);
      }
    },
    [invalidateAll, t],
  );

  const deleteTarget = useCallback(
    async (target: BackupStorageTargetDto): Promise<boolean> => {
      try {
        await api(`/api/backup-storages/${encodeURIComponent(target.id)}`, {
          method: 'DELETE',
        });
        notifyOk(t('cloud_storage_deleted_ok'), target.name);
        invalidateAll();
        return true;
      } catch (e) {
        notifyApiError(t('cloud_storage_delete_err'), e, t);
        return false;
      }
    },
    [invalidateAll, t],
  );

  const testDraft = useCallback(
    async (payload: BackupStorageTargetPayload): Promise<boolean> => {
      setTestingDraft(true);
      try {
        const res = await api<{ ok: boolean; error?: string }>(
          '/api/backup-storages/test-draft',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          },
        );
        if (!res.ok) {
          notifyErr(
            t('cloud_storage_test_fail'),
            localizeApiError(res.error || 'cloud_storage_test_fail', t),
          );
          return false;
        }
        notifyOk(t('cloud_storage_test_ok'));
        return true;
      } catch (e) {
        notifyApiError(t('cloud_storage_test_fail'), e, t);
        return false;
      } finally {
        setTestingDraft(false);
      }
    },
    [t],
  );

  const testSaved = useCallback(
    async (target: BackupStorageTargetDto): Promise<boolean> => {
      setTestingId(target.id);
      try {
        const res = await api<{ ok: boolean; error?: string }>(
          `/api/backup-storages/${encodeURIComponent(target.id)}/test`,
          { method: 'POST', body: JSON.stringify({}) },
        );
        invalidateAll();
        if (!res.ok) {
          notifyErr(
            t('cloud_storage_test_fail'),
            localizeApiError(res.error || 'cloud_storage_test_fail', t),
          );
          return false;
        }
        notifyOk(t('cloud_storage_test_ok'), target.name);
        return true;
      } catch (e) {
        notifyApiError(t('cloud_storage_test_fail'), e, t);
        return false;
      } finally {
        setTestingId(null);
      }
    },
    [invalidateAll, t],
  );

  const discoverFromCloud = useCallback(
    async (target: BackupStorageTargetDto): Promise<boolean> => {
      setDiscoveringId(target.id);
      try {
        const res = await api<CloudDiscoveryResultDto>(
          `/api/backup-storages/${encodeURIComponent(target.id)}/discover`,
          { method: 'POST', body: JSON.stringify({}) },
        );
        notifyOk(
          t(
            'cloud_storage_discover_ok',
            res.importedServerBackups,
            res.importedPanelBackups,
          ),
          target.name,
        );
        invalidateAll();
        return true;
      } catch (e) {
        notifyApiError(t('cloud_storage_discover_err'), e, t);
        return false;
      } finally {
        setDiscoveringId(null);
      }
    },
    [invalidateAll, t],
  );

  const retryReplica = useCallback(
    async (replicaId: string) => {
      setRetryingReplicaId(replicaId);
      try {
        await api(
          `/api/backup-storages/replicas/${encodeURIComponent(replicaId)}/retry`,
          { method: 'POST', body: JSON.stringify({}) },
        );
        notifyOk(t('cloud_replica_retry_queued'));
        invalidateAll();
      } catch (e) {
        notifyApiError(t('cloud_storage_save_err'), e, t);
      } finally {
        setRetryingReplicaId(null);
      }
    },
    [invalidateAll, t],
  );

  return {
    options: optionsQuery.data?.items ?? [],
    targets: targetsQuery.data?.items ?? [],
    loading: targetsQuery.isLoading,
    saving,
    testingId,
    testingDraft,
    discoveringId,
    retryingReplicaId,
    reload: invalidateAll,
    saveTarget,
    toggleTargetEnabled,
    deleteTarget,
    testDraft,
    testSaved,
    discoverFromCloud,
    retryReplica,
  };
}

export type CloudStoragesApi = ReturnType<typeof useCloudStorages>;
