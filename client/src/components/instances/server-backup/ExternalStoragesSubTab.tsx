import { useState, type ReactNode } from 'react';
import {
  IconCheck,
  IconCloud,
  IconCloudDownload,
  IconLock,
  IconPencil,
  IconPlugConnected,
  IconPlus,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { FccSwitch } from '../../FccSwitch';
import { RefreshButton } from '../../RefreshButton';
import { openFccConfirmModal } from '../../../lib/fccConfirmModal';
import type { CloudStoragesApi } from '../../../hooks/useCloudStorages';
import {
  providerShortLabel,
  type BackupStorageTargetDto,
} from '../../../types/cloudBackup';
import { ProviderGlyph } from './CloudReplicaBadges';
import { ExternalStorageModal } from './ExternalStorageModal';

interface ExternalStoragesSubTabProps {
  cloud: CloudStoragesApi;
  headerTabs: ReactNode;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ExternalStoragesSubTab({
  cloud,
  headerTabs,
  t,
}: ExternalStoragesSubTabProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<BackupStorageTargetDto | null>(null);

  const openAdd = () => {
    setEditing(null);
    setModalOpen(true);
  };

  const openEdit = (target: BackupStorageTargetDto) => {
    setEditing(target);
    setModalOpen(true);
  };

  const confirmDelete = (target: BackupStorageTargetDto) => {
    openFccConfirmModal({
      title: t('cloud_storage_delete_confirm_title'),
      message: `${t('cloud_storage_delete_confirm_msg')}\n\n${target.name}`,
      confirmLabel: t('backup_delete_btn'),
      cancelLabel: t('common_cancel'),
      variant: 'danger',
      onConfirm: () => {
        void cloud.deleteTarget(target);
      },
    });
  };

  const describeEndpoint = (target: BackupStorageTargetDto): string => {
    if (target.provider === 'webdav' && target.webdav) {
      return [target.webdav.url, target.webdav.basePath]
        .filter(Boolean)
        .join(' / ');
    }
    if (target.provider === 's3' && target.s3) {
      return [target.s3.endpoint, target.s3.bucket, target.s3.prefix]
        .filter(Boolean)
        .join(' / ');
    }
    if (target.provider === 'telegram' && target.telegram) {
      const topic = target.telegram.topicId
        ? ` · #${target.telegram.topicId}`
        : '';
      return `Chat ${target.telegram.chatId}${topic}`;
    }
    return '';
  };

  return (
    <div className="access-layout backup-tab-layout">
      <ExternalStorageModal
        opened={modalOpen}
        editing={editing}
        saving={cloud.saving}
        testing={cloud.testingDraft}
        onClose={() => setModalOpen(false)}
        onTestDraft={cloud.testDraft}
        onSave={cloud.saveTarget}
        t={t}
      />

      <div className="maintenance-tab__header backup-tab__header">
        {headerTabs}
        <div className="access-users-bar backup-bar" role="toolbar">
          <div className="access-users-bar__actions">
            <RefreshButton
              onClick={cloud.reload}
              title={t('update_list_btn')}
              aria-label={t('update_list_btn')}
            />
            <button
              type="button"
              className="btn access-users-bar__create-btn"
              id="btnAddExternalStorage"
              onClick={openAdd}
            >
              <IconPlus size={17} />
              <span>{t('cloud_storage_add_btn')}</span>
            </button>
          </div>
        </div>
      </div>

      <div className="access-card backup-tab__main-card">
        {cloud.targets.length === 0 ? (
          <div className="backup-tab__empty-state">
            <div className="backup-tab__empty-icon-wrap">
              <IconCloud size={36} />
            </div>
            <span className="backup-tab__empty-title">
              {t('cloud_storage_empty_title')}
            </span>
            <span
              style={{
                maxWidth: 460,
                fontSize: '0.84rem',
                opacity: 0.72,
                textAlign: 'center',
              }}
            >
              {t('cloud_storage_empty_desc')}
            </span>
            <button
              type="button"
              className="btn btn--primary btn--with-icon"
              style={{ marginTop: 8 }}
              onClick={openAdd}
            >
              <IconPlus size={16} />
              <span>{t('cloud_storage_add_btn')}</span>
            </button>
          </div>
        ) : (
          <div className="cloud-bkp-targets-grid">
            {cloud.targets.map((target) => {
              const isTesting = cloud.testingId === target.id;
              const isDiscovering = cloud.discoveringId === target.id;

              return (
                <div
                  key={target.id}
                  className={`cloud-bkp-target-card ${!target.enabled ? 'cloud-bkp-target-card--disabled' : ''}`}
                >
                  <div className="cloud-bkp-target-card__head">
                    <div className="cloud-bkp-target-card__title-row">
                      <span className="cloud-bkp-target-card__icon">
                        <ProviderGlyph provider={target.provider} size={18} />
                      </span>
                      <div>
                        <div className="cloud-bkp-target-card__name">
                          {target.name}
                        </div>
                        <div className="cloud-bkp-target-card__endpoint">
                          {describeEndpoint(target)}
                        </div>
                      </div>
                    </div>

                    <FccSwitch
                      id={`cloudTargetToggle-${target.id}`}
                      checked={target.enabled}
                      onChange={(checked) =>
                        void cloud.toggleTargetEnabled(target, checked)
                      }
                    />
                  </div>

                  <div className="cloud-bkp-target-card__badges">
                    <span className="cloud-bkp-pill cloud-bkp-pill--provider">
                      {providerShortLabel(target.provider)}
                    </span>
                    {target.encryptionEnabled && (
                      <span className="cloud-bkp-pill cloud-bkp-pill--synced">
                        <IconLock size={11} />
                        <span>AES-256</span>
                      </span>
                    )}
                    <span className="cloud-bkp-pill">
                      {target.provider === 'telegram'
                        ? t('cloud_storage_mode_push_archive')
                        : target.maxCount !== null
                          ? t('cloud_storage_retention_badge', target.maxCount)
                          : t('cloud_storage_retention_unlimited')}
                    </span>
                    {target.lastTestOk !== null && (
                      <span
                        className={`cloud-bkp-pill ${target.lastTestOk ? 'cloud-bkp-pill--synced' : 'cloud-bkp-pill--failed'}`}
                        title={target.lastTestError || ''}
                      >
                        {target.lastTestOk ? (
                          <IconCheck size={11} />
                        ) : (
                          <IconX size={11} />
                        )}
                        <span>
                          {target.lastTestOk
                            ? t('cloud_storage_status_connected')
                            : t('cloud_storage_status_error')}
                        </span>
                      </span>
                    )}
                  </div>

                  <div className="cloud-bkp-target-card__stats">
                    <span>
                      {t('cloud_storage_stat_synced', target.syncedCount)}
                    </span>
                    {target.pendingCount > 0 && (
                      <span>
                        {t('cloud_storage_stat_pending', target.pendingCount)}
                      </span>
                    )}
                    {target.failedCount > 0 && (
                      <span style={{ color: 'var(--error, #ef4444)' }}>
                        {t('cloud_storage_stat_failed', target.failedCount)}
                      </span>
                    )}
                  </div>

                  <div className="cloud-bkp-target-card__actions">
                    <button
                      type="button"
                      className="btn cloud-bkp-card-btn"
                      disabled={isTesting || isDiscovering}
                      onClick={() => void cloud.testSaved(target)}
                    >
                      {isTesting ? (
                        <span className="spinner spinner--xs" />
                      ) : (
                        <IconPlugConnected size={14} />
                      )}
                      <span>{t('cloud_storage_test_btn')}</span>
                    </button>

                    <button
                      type="button"
                      className="btn cloud-bkp-card-btn"
                      onClick={() => openEdit(target)}
                    >
                      <IconPencil size={14} />
                      <span>{t('instances_edit_btn')}</span>
                    </button>

                    <div className="cloud-bkp-target-card__icon-actions">
                      {target.bidirectional && (
                        <button
                          type="button"
                          className="btn btn--toolbar-icon cloud-bkp-card-icon-btn"
                          disabled={isDiscovering || isTesting}
                          onClick={() => void cloud.discoverFromCloud(target)}
                          title={`${t('cloud_storage_discover_btn')} — ${t('cloud_storage_discover_tip')}`}
                          aria-label={t('cloud_storage_discover_btn')}
                        >
                          {isDiscovering ? (
                            <span className="spinner spinner--xs" />
                          ) : (
                            <IconCloudDownload size={15} />
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        className="btn btn--toolbar-icon cloud-bkp-card-icon-btn cloud-bkp-card-icon-btn--danger"
                        onClick={() => confirmDelete(target)}
                        title={t('backup_delete_btn')}
                        aria-label={t('backup_delete_btn')}
                      >
                        <IconTrash size={15} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
