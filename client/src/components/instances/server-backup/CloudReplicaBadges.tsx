import { Modal } from '@mantine/core';
import {
  IconAlertTriangle,
  IconBrandTelegram,
  IconCheck,
  IconCloud,
  IconCloudDownload,
  IconDatabase,
  IconLock,
  IconRefresh,
  IconServer,
  IconTrash,
} from '@tabler/icons-react';
import { CancelButton } from '../../CancelButton';
import {
  providerShortLabel,
  type BackupCloudReplicaSummaryDto,
  type BackupDeleteScope,
  type BackupStorageProviderType,
  type PublicStorageTargetOption,
} from '../../../types/cloudBackup';

export function ProviderGlyph({
  provider,
  size = 13,
}: {
  provider: BackupStorageProviderType;
  size?: number;
}) {
  if (provider === 'telegram') return <IconBrandTelegram size={size} />;
  if (provider === 's3') return <IconDatabase size={size} />;
  return <IconCloud size={size} />;
}

export function CloudReplicaBadges({
  hasLocalFiles,
  replicas,
  retryingId,
  onRetry,
  t,
}: {
  hasLocalFiles?: boolean;
  replicas?: BackupCloudReplicaSummaryDto[];
  retryingId?: string | null;
  onRetry?: (replicaId: string) => void;
  t: (key: string, ...args: (string | number)[]) => string;
}) {
  const list = Array.isArray(replicas) ? replicas : [];
  const cloudOnly = hasLocalFiles === false;
  if (!cloudOnly && list.length === 0) return null;

  return (
    <span className="cloud-bkp-badges">
      {cloudOnly && (
        <span
          className="cloud-bkp-pill cloud-bkp-pill--cloud-only"
          title={t('cloud_backup_badge_cloud_only_tip')}
        >
          <IconCloudDownload size={12} />
          <span>{t('cloud_backup_badge_cloud_only')}</span>
        </span>
      )}
      {list.map((rep) => {
        const isPending =
          rep.status === 'pending' || rep.status === 'uploading';
        const isFailed = rep.status === 'failed';
        const statusText =
          rep.status === 'synced'
            ? t('cloud_replica_status_synced')
            : isFailed
              ? `${t('cloud_replica_status_failed')}${rep.error ? `: ${rep.error}` : ''}`
              : t('cloud_replica_status_uploading');

        return (
          <span
            key={rep.replicaId}
            className={`cloud-bkp-pill cloud-bkp-pill--${rep.status}`}
            title={`${rep.targetName} (${providerShortLabel(rep.provider)}) — ${statusText}`}
          >
            <ProviderGlyph provider={rep.provider} size={12} />
            <span>{rep.targetName}</span>
            {rep.encrypted && <IconLock size={11} />}
            {rep.status === 'synced' && <IconCheck size={11} />}
            {isPending && <span className="spinner spinner--xs" />}
            {isFailed && onRetry && (
              <button
                type="button"
                className="cloud-bkp-pill__retry"
                title={t('cloud_replica_retry_btn')}
                disabled={retryingId === rep.replicaId}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onRetry(rep.replicaId);
                }}
              >
                <IconRefresh size={11} />
              </button>
            )}
          </span>
        );
      })}
    </span>
  );
}

export function CloudStorageSelector({
  options,
  selectedIds,
  onChange,
  inline = false,
  t,
}: {
  options: PublicStorageTargetOption[];
  selectedIds: string[];
  onChange: (next: string[]) => void;
  inline?: boolean;
  t: (key: string, ...args: (string | number)[]) => string;
}) {
  const enabledOptions = options.filter((o) => o.enabled);
  if (enabledOptions.length === 0) return null;

  const toggle = (id: string) => {
    if (selectedIds.includes(id)) {
      onChange(selectedIds.filter((x) => x !== id));
    } else {
      onChange([...selectedIds, id]);
    }
  };

  return (
    <div
      className={`srv-bkp-card cloud-bkp-selector-card ${inline ? 'cloud-bkp-selector-card--inline' : ''}`}
    >
      <div className="srv-bkp-card__head">
        <span className="srv-bkp-card__title">
          {t('cloud_storage_targets_select_title')}
        </span>
      </div>
      <div className="cloud-bkp-selector-grid">
        {enabledOptions.map((opt) => {
          const active = selectedIds.includes(opt.id);
          return (
            <button
              key={opt.id}
              type="button"
              className={`cloud-bkp-target-chip ${active ? 'cloud-bkp-target-chip--active' : ''}`}
              onClick={() => toggle(opt.id)}
            >
              <ProviderGlyph provider={opt.provider} size={14} />
              <span className="cloud-bkp-target-chip__name">{opt.name}</span>
              <span className="cloud-bkp-target-chip__type">
                {providerShortLabel(opt.provider)}
              </span>
              {opt.encryptionEnabled && (
                <IconLock size={12} title="AES-256-GCM" />
              )}
              {active && <IconCheck size={13} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CloudBackupDeleteModal({
  opened,
  backupLabel,
  pinned,
  busy,
  onClose,
  onConfirm,
  t,
}: {
  opened: boolean;
  backupLabel: string;
  pinned?: boolean;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (scope: BackupDeleteScope) => void;
  t: (key: string, ...args: (string | number)[]) => string;
}) {
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      centered
      size={520}
      withCloseButton={false}
      closeOnClickOutside={!busy}
      title={
        <span className="backup-modal-title">
          <IconTrash size={20} className="backup-modal-title__icon" />
          <span>{t('backup_delete_confirm_title')}</span>
        </span>
      }
      classNames={{
        content: 'fcc-modal',
        header: 'backup-modal__header',
        body: 'backup-modal__body',
      }}
    >
      <div className="backup-modal__content">
        {pinned && (
          <div className="cloud-bkp-delete-warn">
            <IconAlertTriangle size={16} />
            <span>{t('srv_backup_delete_pinned_warn')}</span>
          </div>
        )}
        <p className="backup-modal__desc">
          {t('cloud_backup_delete_scope_desc')}
        </p>
        <div className="cloud-bkp-delete-name">{backupLabel}</div>

        <div className="cloud-bkp-delete-actions">
          <button
            type="button"
            className="btn btn--secondary btn--with-icon cloud-bkp-delete-choice"
            disabled={busy}
            onClick={() => onConfirm('local_only')}
          >
            <IconServer size={16} />
            <div className="cloud-bkp-delete-choice__text">
              <span className="cloud-bkp-delete-choice__title">
                {t('cloud_backup_delete_local_only_btn')}
              </span>
              <span className="cloud-bkp-delete-choice__hint">
                {t('cloud_backup_delete_local_only_hint')}
              </span>
            </div>
          </button>

          <button
            type="button"
            className="btn btn--danger btn--with-icon cloud-bkp-delete-choice"
            disabled={busy}
            onClick={() => onConfirm('everywhere')}
          >
            <IconTrash size={16} />
            <div className="cloud-bkp-delete-choice__text">
              <span className="cloud-bkp-delete-choice__title">
                {t('cloud_backup_delete_everywhere_btn')}
              </span>
              <span className="cloud-bkp-delete-choice__hint">
                {t('cloud_backup_delete_everywhere_hint')}
              </span>
            </div>
          </button>
        </div>

        <div className="backup-modal__footer">
          <CancelButton
            className="btn--secondary"
            onClick={onClose}
            disabled={busy}
            t={t}
          />
        </div>
      </div>
    </Modal>
  );
}
