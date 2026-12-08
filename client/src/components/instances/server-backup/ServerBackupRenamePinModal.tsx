import { useState, useEffect } from 'react';
import { Modal } from '@mantine/core';
import { CancelButton } from '../../CancelButton';
import { IconDeviceFloppy, IconPencil, IconPin } from '@tabler/icons-react';
import { FccSwitch } from '../../FccSwitch';
import type { ServerBackupRecord } from '../../../types/serverBackup';

interface ServerBackupRenameModalProps {
  opened: boolean;
  record: ServerBackupRecord | null;
  onClose: () => void;
  onSave: (id: string, displayName: string) => Promise<boolean>;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ServerBackupRenameModal({
  opened,
  record,
  onClose,
  onSave,
  t,
}: ServerBackupRenameModalProps) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (opened && record) {
      setName(record.displayName);
    }
  }, [opened, record]);

  const handleSubmit = async () => {
    if (!record || !name.trim() || busy) return;
    setBusy(true);
    const ok = await onSave(record.id, name.trim());
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Modal
      opened={opened && Boolean(record)}
      onClose={onClose}
      centered
      size={440}
      withCloseButton={false}
      title={
        <span className="backup-modal-title">
          <IconPencil size={20} className="backup-modal-title__icon" />
          <span>{t('srv_backup_rename_title')}</span>
        </span>
      }
      classNames={{
        content: 'fcc-modal',
        header: 'backup-modal__header',
        body: 'backup-modal__body',
        close: 'backup-modal__close',
      }}
    >
      <div className="backup-modal__content">
        <div className="backup-create-section">
          <span className="backup-create-section__title">
            {t('backup_col_name')}
          </span>
          <input
            type="text"
            className="input"
            style={{ width: '100%' }}
            maxLength={120}
            value={name}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSubmit();
            }}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="backup-modal__footer">
          <CancelButton
            className="btn--secondary"
            onClick={onClose}
            disabled={busy}
            t={t}
          />
          <button
            type="button"
            className="btn btn--primary btn--with-icon"
            disabled={busy || !name.trim()}
            onClick={() => void handleSubmit()}
          >
            <IconDeviceFloppy size={16} />
            <span>{t('srv_backup_save_btn')}</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}

interface PinnableBackupItem {
  pinned?: boolean;
  pinNote?: string;
}

interface ServerBackupPinModalProps<T extends PinnableBackupItem> {
  opened: boolean;
  record: T | null;
  onClose: () => void;
  onSave: (record: T, pinned: boolean, pinNote: string) => Promise<boolean>;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ServerBackupPinModal<T extends PinnableBackupItem>({
  opened,
  record,
  onClose,
  onSave,
  t,
}: ServerBackupPinModalProps<T>) {
  const [pinned, setPinned] = useState(true);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (opened && record) {
      setPinned(record.pinned ? record.pinned : true);
      setNote(record.pinNote || '');
    }
  }, [opened, record]);

  const handleSubmit = async () => {
    if (!record || busy) return;
    setBusy(true);
    const ok = await onSave(record, pinned, pinned ? note.trim() : '');
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Modal
      opened={opened && Boolean(record)}
      onClose={onClose}
      centered
      size={460}
      withCloseButton={false}
      title={
        <span className="backup-modal-title">
          <IconPin size={20} className="backup-modal-title__icon" />
          <span>{t('srv_backup_pin_modal_title')}</span>
        </span>
      }
      classNames={{
        content: 'fcc-modal',
        header: 'backup-modal__header',
        body: 'backup-modal__body',
        close: 'backup-modal__close',
      }}
    >
      <div className="backup-modal__content">
        <p className="backup-modal__desc">{t('srv_backup_pin_modal_desc')}</p>

        <div className="backup-create-section">
          <FccSwitch
            id="modalSrvBackupPinned"
            checked={pinned}
            onChange={setPinned}
            label={t('srv_backup_pin_enable_label')}
          />
        </div>

        {pinned && (
          <div className="backup-create-section">
            <span className="backup-create-section__title">
              {t('srv_backup_pin_note_label')}
            </span>
            <input
              type="text"
              className="input"
              style={{ width: '100%' }}
              maxLength={200}
              placeholder={t('srv_backup_pin_note_placeholder')}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        )}

        <div className="backup-modal__footer">
          <CancelButton
            className="btn--secondary"
            onClick={onClose}
            disabled={busy}
            t={t}
          />
          <button
            type="button"
            className="btn btn--primary btn--with-icon"
            disabled={busy}
            onClick={() => void handleSubmit()}
          >
            <IconDeviceFloppy size={16} />
            <span>{t('srv_backup_save_btn')}</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
