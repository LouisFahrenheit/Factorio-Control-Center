import {
  useState,
  useEffect,
  useRef,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { Modal } from '@mantine/core';
import { CancelButton } from '../../CancelButton';
import { IconUpload, IconFileZip, IconX } from '@tabler/icons-react';
import { FccSwitch } from '../../FccSwitch';
import type { InstanceItem } from '../../../types/instance';
import type { ServerBackupUploadPayload } from '../../../types/serverBackup';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

interface ServerBackupUploadModalProps {
  opened: boolean;
  onClose: () => void;
  instances: InstanceItem[];
  defaultInstanceId?: string;
  initialFiles?: File[];
  uploading: boolean;
  onSubmit: (payload: ServerBackupUploadPayload) => Promise<boolean>;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ServerBackupUploadModal({
  opened,
  onClose,
  instances,
  defaultInstanceId,
  initialFiles,
  uploading,
  onSubmit,
  t,
}: ServerBackupUploadModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [instanceId, setInstanceId] = useState('');
  const [customLabel, setCustomLabel] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [pinned, setPinned] = useState(true);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    if (!opened) return;
    const preferred =
      defaultInstanceId &&
      defaultInstanceId !== 'all' &&
      instances.some((i) => String(i.id) === defaultInstanceId)
        ? defaultInstanceId
        : instances.length > 0
          ? String(instances[0].id || '')
          : '';
    setInstanceId(preferred);
    setCustomLabel('');
    setFiles(
      (initialFiles ?? [])
        .filter((f) => f.name.toLowerCase().endsWith('.zip'))
        .slice(0, 3),
    );
    setPinned(true);
    setDragOver(false);
  }, [opened, instances, defaultInstanceId, initialFiles]);

  const addFiles = (incoming: FileList | File[]) => {
    const valid = Array.from(incoming).filter((f) =>
      f.name.toLowerCase().endsWith('.zip'),
    );
    if (valid.length === 0) return;
    setFiles((prev) => {
      const merged = [...prev];
      for (const f of valid) {
        if (!merged.some((x) => x.name === f.name && x.size === f.size)) {
          merged.push(f);
        }
      }
      return merged.slice(-3);
    });
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      addFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files?.length) {
      addFiles(e.dataTransfer.files);
    }
  };

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const canSubmit = !uploading && Boolean(instanceId) && files.length > 0;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    const ok = await onSubmit({
      instanceId,
      files,
      customLabel: customLabel.trim() || undefined,
      pinned,
    });
    if (ok) onClose();
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      centered
      size={740}
      withCloseButton={false}
      closeOnClickOutside={false}
      title={
        <span className="backup-modal-title">
          <IconUpload size={21} className="backup-modal-title__icon" />
          <span>{t('srv_backup_upload_title')}</span>
        </span>
      }
      classNames={{
        content: 'fcc-modal',
        header: 'backup-modal__header',
        body: 'backup-modal__body',
        close: 'backup-modal__close',
      }}
    >
      <div className="srv-bkp-modal-shell">
        <p className="backup-modal__desc">{t('srv_backup_upload_desc')}</p>

        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,application/zip"
          multiple
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />

        <div className="srv-bkp-card">
          <div className="srv-bkp-upload-top">
            <div className="srv-bkp-field">
              <span className="srv-bkp-field__label">
                {t('srv_backup_upload_server_label')}
              </span>
              <select
                className="access-users-bar__select"
                style={{ width: '100%', height: 36 }}
                value={instanceId}
                onChange={(e) => setInstanceId(e.target.value)}
              >
                {instances.map((inst) => {
                  const iid = String(inst.id || '');
                  return (
                    <option key={iid} value={iid}>
                      {inst.name || iid}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="srv-bkp-field">
              <span className="srv-bkp-field__label">
                {t('srv_backup_custom_name_label')}
              </span>
              <input
                type="text"
                className="input"
                style={{ width: '100%' }}
                maxLength={120}
                placeholder={t('srv_backup_custom_name_placeholder')}
                value={customLabel}
                onChange={(e) => setCustomLabel(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="srv-bkp-card">
          <div className="srv-bkp-card__head">
            <span className="srv-bkp-card__title">
              {t('srv_backup_upload_files_label')} ({files.length}/3)
            </span>
          </div>

          <div
            role="button"
            tabIndex={0}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: '18px 14px',
              borderRadius: 9,
              border: `1px dashed ${dragOver ? 'var(--accent, #e67e22)' : 'color-mix(in srgb, var(--border-dark) 95%, transparent)'}`,
              background: dragOver
                ? 'color-mix(in srgb, var(--accent, #e67e22) 10%, transparent)'
                : 'rgba(0, 0, 0, 0.16)',
              cursor: 'pointer',
              textAlign: 'center',
            }}
          >
            <IconUpload size={22} style={{ opacity: 0.78 }} />
            <span style={{ fontSize: '0.85rem', opacity: 0.88 }}>
              {t('srv_backup_upload_pick_hint')}
            </span>
          </div>

          {files.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {files.map((f, idx) => (
                <div
                  key={`${f.name}-${f.size}-${idx}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '6px 10px',
                    borderRadius: 7,
                    background: 'rgba(255, 255, 255, 0.035)',
                    border:
                      '1px solid color-mix(in srgb, var(--border-dark) 80%, transparent)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      minWidth: 0,
                    }}
                  >
                    <IconFileZip
                      size={16}
                      style={{ flexShrink: 0, color: 'var(--accent, #e67e22)' }}
                    />
                    <span
                      style={{
                        fontSize: '0.84rem',
                        fontWeight: 500,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {f.name}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      flexShrink: 0,
                    }}
                  >
                    <span className="backup-tab__size-badge">
                      {formatBytes(f.size)}
                    </span>
                    <button
                      type="button"
                      className="btn btn--compact"
                      style={{ padding: '2px 6px', minHeight: 26 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeFile(idx);
                      }}
                    >
                      <IconX size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <FccSwitch
            id="uploadBkpPinSwitch"
            checked={pinned}
            onChange={setPinned}
            label={t('srv_backup_upload_pin_label')}
          />
        </div>

        <div className="backup-modal__footer" style={{ marginTop: 0 }}>
          <CancelButton
            className="btn--secondary"
            onClick={onClose}
            disabled={uploading}
            t={t}
          />
          <button
            type="button"
            className="btn btn--primary btn--with-icon"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {uploading ? (
              <>
                <div className="spinner spinner--sm" />
                <span>{t('backup_uploading_label')}</span>
              </>
            ) : (
              <>
                <IconUpload size={16} />
                <span>{t('srv_backup_upload_submit')}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </Modal>
  );
}
