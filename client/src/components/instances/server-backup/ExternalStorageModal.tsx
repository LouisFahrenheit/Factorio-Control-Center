import { useEffect, useState } from 'react';
import { Modal } from '@mantine/core';
import {
  IconBrandTelegram,
  IconCloud,
  IconDatabase,
  IconDeviceFloppy,
  IconLock,
  IconPlugConnected,
} from '@tabler/icons-react';
import { CancelButton } from '../../CancelButton';
import { FccSwitch } from '../../FccSwitch';
import type {
  BackupStorageProviderType,
  BackupStorageTargetDto,
  BackupStorageTargetPayload,
} from '../../../types/cloudBackup';

interface ExternalStorageModalProps {
  opened: boolean;
  editing: BackupStorageTargetDto | null;
  saving: boolean;
  testing: boolean;
  onClose: () => void;
  onTestDraft: (payload: BackupStorageTargetPayload) => Promise<boolean>;
  onSave: (
    payload: BackupStorageTargetPayload,
    editId?: string | null,
  ) => Promise<boolean>;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ExternalStorageModal({
  opened,
  editing,
  saving,
  testing,
  onClose,
  onTestDraft,
  onSave,
  t,
}: ExternalStorageModalProps) {
  const [name, setName] = useState('');
  const [provider, setProvider] =
    useState<BackupStorageProviderType>('telegram');
  const [enabled, setEnabled] = useState(true);
  const [maxCount, setMaxCount] = useState('20');

  // Encryption
  const [encryptionEnabled, setEncryptionEnabled] = useState(false);
  const [encryptionPassword, setEncryptionPassword] = useState('');

  // WebDAV
  const [webdavUrl, setWebdavUrl] = useState('');
  const [webdavUser, setWebdavUser] = useState('');
  const [webdavPassword, setWebdavPassword] = useState('');
  const [webdavBasePath, setWebdavBasePath] = useState('fcc-backups');

  // S3
  const [s3Endpoint, setS3Endpoint] = useState('');
  const [s3Region, setS3Region] = useState('auto');
  const [s3Bucket, setS3Bucket] = useState('');
  const [s3AccessKeyId, setS3AccessKeyId] = useState('');
  const [s3SecretAccessKey, setS3SecretAccessKey] = useState('');
  const [s3Prefix, setS3Prefix] = useState('fcc-backups');
  const [s3ForcePathStyle, setS3ForcePathStyle] = useState(false);

  // Telegram
  const [tgUseNotifBot, setTgUseNotifBot] = useState(true);
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [tgTopicId, setTgTopicId] = useState('');

  useEffect(() => {
    if (!opened) return;
    if (editing) {
      setName(editing.name);
      setProvider(editing.provider);
      setEnabled(editing.enabled);
      setMaxCount(editing.maxCount !== null ? String(editing.maxCount) : '');
      setEncryptionEnabled(editing.encryptionEnabled);
      setEncryptionPassword('');

      setWebdavUrl(editing.webdav?.url ?? '');
      setWebdavUser(editing.webdav?.username ?? '');
      setWebdavPassword('');
      setWebdavBasePath(editing.webdav?.basePath ?? '');

      setS3Endpoint(editing.s3?.endpoint ?? '');
      setS3Region(editing.s3?.region ?? 'auto');
      setS3Bucket(editing.s3?.bucket ?? '');
      setS3AccessKeyId(editing.s3?.accessKeyId ?? '');
      setS3SecretAccessKey('');
      setS3Prefix(editing.s3?.prefix ?? '');
      setS3ForcePathStyle(Boolean(editing.s3?.forcePathStyle));

      setTgUseNotifBot(editing.telegram?.useNotificationBot ?? true);
      setTgBotToken('');
      setTgChatId(editing.telegram?.chatId ?? '');
      setTgTopicId(
        editing.telegram?.topicId ? String(editing.telegram.topicId) : '',
      );
    } else {
      setName('');
      setProvider('telegram');
      setEnabled(true);
      setMaxCount('20');
      setEncryptionEnabled(false);
      setEncryptionPassword('');

      setWebdavUrl('');
      setWebdavUser('');
      setWebdavPassword('');
      setWebdavBasePath('fcc-backups');

      setS3Endpoint('');
      setS3Region('auto');
      setS3Bucket('');
      setS3AccessKeyId('');
      setS3SecretAccessKey('');
      setS3Prefix('fcc-backups');
      setS3ForcePathStyle(false);

      setTgUseNotifBot(true);
      setTgBotToken('');
      setTgChatId('');
      setTgTopicId('');
    }
  }, [opened, editing]);

  const buildPayload = (): BackupStorageTargetPayload => {
    const parsedMax = parseInt(maxCount, 10);
    const parsedTopic = parseInt(tgTopicId, 10);
    return {
      ...(editing ? { editId: editing.id } : {}),
      name: name.trim() || provider.toUpperCase(),
      provider,
      enabled,
      maxCount:
        provider === 'telegram'
          ? null
          : Number.isFinite(parsedMax) && parsedMax > 0
            ? parsedMax
            : null,
      ...(encryptionEnabled && encryptionPassword.trim()
        ? { encryptionPassword: encryptionPassword.trim() }
        : {}),
      ...(!encryptionEnabled && editing?.encryptionEnabled
        ? { clearEncryptionPassword: true }
        : {}),
      ...(provider === 'webdav'
        ? {
            webdav: {
              url: webdavUrl.trim(),
              username: webdavUser.trim(),
              ...(webdavPassword ? { password: webdavPassword } : {}),
              basePath: webdavBasePath.trim(),
            },
          }
        : {}),
      ...(provider === 's3'
        ? {
            s3: {
              endpoint: s3Endpoint.trim(),
              region: s3Region.trim() || 'auto',
              bucket: s3Bucket.trim(),
              accessKeyId: s3AccessKeyId.trim(),
              ...(s3SecretAccessKey
                ? { secretAccessKey: s3SecretAccessKey }
                : {}),
              prefix: s3Prefix.trim(),
              forcePathStyle: s3ForcePathStyle,
            },
          }
        : {}),
      ...(provider === 'telegram'
        ? {
            telegram: {
              useNotificationBot: tgUseNotifBot,
              ...(!tgUseNotifBot && tgBotToken.trim()
                ? { botToken: tgBotToken.trim() }
                : {}),
              chatId: tgChatId.trim(),
              topicId:
                Number.isFinite(parsedTopic) && parsedTopic > 0
                  ? parsedTopic
                  : null,
            },
          }
        : {}),
    };
  };

  const providerValid = (() => {
    if (provider === 'webdav') {
      return Boolean(webdavUrl.trim());
    }
    if (provider === 's3') {
      const hasSecret =
        Boolean(s3SecretAccessKey.trim()) ||
        Boolean(editing?.provider === 's3' && editing.s3?.hasSecretAccessKey);
      return Boolean(
        s3Endpoint.trim() &&
        s3Bucket.trim() &&
        s3AccessKeyId.trim() &&
        hasSecret,
      );
    }
    const hasTgToken =
      tgUseNotifBot ||
      Boolean(tgBotToken.trim()) ||
      Boolean(
        editing?.provider === 'telegram' && editing.telegram?.hasCustomBotToken,
      );
    return Boolean(tgChatId.trim() && hasTgToken);
  })();

  const encValid =
    !encryptionEnabled ||
    Boolean(encryptionPassword.trim()) ||
    Boolean(editing?.encryptionEnabled);

  const canSave = !saving && Boolean(name.trim()) && providerValid && encValid;

  const handleSave = async () => {
    if (!canSave) return;
    const ok = await onSave(buildPayload(), editing?.id);
    if (ok) onClose();
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      centered
      size={700}
      withCloseButton={false}
      closeOnClickOutside={!saving && !testing}
      title={
        <span className="backup-modal-title">
          <IconCloud size={21} className="backup-modal-title__icon" />
          <span>
            {editing
              ? t('cloud_storage_edit_title')
              : t('cloud_storage_add_title')}
          </span>
        </span>
      }
      classNames={{
        content: 'fcc-modal cloud-bkp-storage-modal',
        header: 'backup-modal__header',
        body: 'backup-modal__body',
      }}
    >
      <div className="srv-bkp-modal-shell">
        <div className="srv-bkp-card">
          <div className="cloud-bkp-inline-row">
            <div className="srv-bkp-field">
              <span className="srv-bkp-field__label">
                {t('cloud_storage_name_label')}
              </span>
              <input
                type="text"
                className="input"
                style={{ width: '100%' }}
                maxLength={80}
                placeholder={t('cloud_storage_name_placeholder')}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div
              className={`srv-bkp-active-pill cloud-bkp-switch-pill ${enabled ? 'srv-bkp-active-pill--on' : ''}`}
              onClick={() => setEnabled(!enabled)}
            >
              <span className="cloud-bkp-switch-pill__label">
                {t('cloud_storage_enabled_label')}
              </span>
              <div onClick={(e) => e.stopPropagation()}>
                <FccSwitch
                  id="cloudStorageEnabledSwitch"
                  checked={enabled}
                  onChange={setEnabled}
                  aria-label={t('cloud_storage_enabled_label')}
                />
              </div>
            </div>
          </div>

          <div className="srv-bkp-field">
            <span className="srv-bkp-field__label">
              {t('cloud_storage_provider_label')}
            </span>
            <div className="cloud-bkp-provider-tabs">
              <button
                type="button"
                className={`cloud-bkp-provider-btn ${provider === 'telegram' ? 'cloud-bkp-provider-btn--active' : ''}`}
                onClick={() => setProvider('telegram')}
              >
                <IconBrandTelegram size={16} />
                <span>Telegram</span>
              </button>
              <button
                type="button"
                className={`cloud-bkp-provider-btn ${provider === 's3' ? 'cloud-bkp-provider-btn--active' : ''}`}
                onClick={() => setProvider('s3')}
              >
                <IconDatabase size={16} />
                <span>S3</span>
              </button>
              <button
                type="button"
                className={`cloud-bkp-provider-btn ${provider === 'webdav' ? 'cloud-bkp-provider-btn--active' : ''}`}
                onClick={() => setProvider('webdav')}
              >
                <IconCloud size={16} />
                <span>WebDAV</span>
              </button>
            </div>
          </div>
        </div>

        {provider === 'webdav' && (
          <div className="srv-bkp-card">
            <div className="srv-bkp-grid-2col">
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">
                  {t('cloud_storage_webdav_url_label')}
                </span>
                <input
                  type="url"
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="https://webdav.example.com"
                  value={webdavUrl}
                  onChange={(e) => setWebdavUrl(e.target.value)}
                />
              </div>
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">
                  {t('cloud_storage_base_path_label')}
                </span>
                <input
                  type="text"
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="fcc-backups"
                  value={webdavBasePath}
                  onChange={(e) => setWebdavBasePath(e.target.value)}
                />
              </div>
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">
                  {t('cloud_storage_webdav_user_label')}
                </span>
                <input
                  type="text"
                  className="input"
                  style={{ width: '100%' }}
                  autoComplete="off"
                  value={webdavUser}
                  onChange={(e) => setWebdavUser(e.target.value)}
                />
              </div>
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">
                  {t('cloud_storage_webdav_pass_label')}
                </span>
                <input
                  type="password"
                  className="input"
                  style={{ width: '100%' }}
                  autoComplete="new-password"
                  placeholder={
                    editing?.webdav?.hasPassword
                      ? t('cloud_storage_secret_unchanged_placeholder')
                      : ''
                  }
                  value={webdavPassword}
                  onChange={(e) => setWebdavPassword(e.target.value)}
                />
              </div>
            </div>
          </div>
        )}

        {provider === 's3' && (
          <div className="srv-bkp-card">
            <div className="srv-bkp-grid-2col">
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">Endpoint</span>
                <input
                  type="text"
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="https://s3.example.com"
                  value={s3Endpoint}
                  onChange={(e) => setS3Endpoint(e.target.value)}
                />
              </div>
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">Bucket</span>
                <input
                  type="text"
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="factorio-backups"
                  value={s3Bucket}
                  onChange={(e) => setS3Bucket(e.target.value)}
                />
              </div>
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">Region</span>
                <input
                  type="text"
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="auto"
                  value={s3Region}
                  onChange={(e) => setS3Region(e.target.value)}
                />
              </div>
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">
                  {t('cloud_storage_base_path_label')}
                </span>
                <input
                  type="text"
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="fcc-backups"
                  value={s3Prefix}
                  onChange={(e) => setS3Prefix(e.target.value)}
                />
              </div>
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">Access Key ID</span>
                <input
                  type="text"
                  className="input"
                  style={{ width: '100%' }}
                  autoComplete="off"
                  value={s3AccessKeyId}
                  onChange={(e) => setS3AccessKeyId(e.target.value)}
                />
              </div>
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">Secret Access Key</span>
                <input
                  type="password"
                  className="input"
                  style={{ width: '100%' }}
                  autoComplete="new-password"
                  placeholder={
                    editing?.s3?.hasSecretAccessKey
                      ? t('cloud_storage_secret_unchanged_placeholder')
                      : ''
                  }
                  value={s3SecretAccessKey}
                  onChange={(e) => setS3SecretAccessKey(e.target.value)}
                />
              </div>
            </div>
            <div style={{ marginTop: 10 }}>
              <FccSwitch
                id="cloudStorageS3PathStyle"
                checked={s3ForcePathStyle}
                onChange={setS3ForcePathStyle}
                label={t('cloud_storage_s3_path_style_cb')}
              />
            </div>
          </div>
        )}

        {provider === 'telegram' && (
          <div className="srv-bkp-card">
            <FccSwitch
              id="cloudStorageTgUseNotifBot"
              checked={tgUseNotifBot}
              onChange={setTgUseNotifBot}
              label={t('cloud_storage_tg_use_notif_bot_cb')}
            />
            {!tgUseNotifBot && (
              <div className="srv-bkp-field" style={{ marginTop: 10 }}>
                <span className="srv-bkp-field__label">Bot Token</span>
                <input
                  type="password"
                  className="input"
                  style={{ width: '100%' }}
                  autoComplete="new-password"
                  placeholder={
                    editing?.telegram?.hasCustomBotToken
                      ? t('cloud_storage_secret_unchanged_placeholder')
                      : '123456:ABC-DEF...'
                  }
                  value={tgBotToken}
                  onChange={(e) => setTgBotToken(e.target.value)}
                />
              </div>
            )}
            <div className="srv-bkp-grid-2col" style={{ marginTop: 10 }}>
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">Chat ID</span>
                <input
                  type="text"
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="-1001234567890"
                  value={tgChatId}
                  onChange={(e) => setTgChatId(e.target.value)}
                />
              </div>
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">
                  {t('cloud_storage_tg_topic_label')}
                </span>
                <input
                  type="number"
                  className="input"
                  style={{ width: '100%' }}
                  min={1}
                  placeholder="—"
                  value={tgTopicId}
                  onChange={(e) => setTgTopicId(e.target.value)}
                />
              </div>
            </div>
            <div
              style={{
                marginTop: 8,
                fontSize: '0.78rem',
                opacity: 0.75,
                lineHeight: 1.4,
              }}
            >
              {t('cloud_storage_tg_volumes_hint')}
            </div>
          </div>
        )}

        <div className="srv-bkp-card">
          <div
            className={
              provider !== 'telegram' ? 'cloud-bkp-inline-row' : undefined
            }
          >
            {provider !== 'telegram' && (
              <div className="srv-bkp-field">
                <span className="srv-bkp-field__label">
                  {t('cloud_storage_max_count_label')}
                </span>
                <input
                  type="number"
                  className="input"
                  style={{ width: '100%' }}
                  min={0}
                  max={1000}
                  placeholder={t('cloud_storage_unlimited_placeholder')}
                  value={maxCount}
                  onChange={(e) => setMaxCount(e.target.value)}
                />
              </div>
            )}

            <div
              className={`srv-bkp-active-pill cloud-bkp-switch-pill ${encryptionEnabled ? 'srv-bkp-active-pill--on' : ''}`}
              onClick={() => setEncryptionEnabled(!encryptionEnabled)}
            >
              <span className="cloud-bkp-switch-pill__label">
                {t('cloud_storage_encrypt_cb')}
              </span>
              <div onClick={(e) => e.stopPropagation()}>
                <FccSwitch
                  id="cloudStorageEncryptSwitch"
                  checked={encryptionEnabled}
                  onChange={setEncryptionEnabled}
                  aria-label={t('cloud_storage_encrypt_cb')}
                />
              </div>
            </div>
          </div>

          {encryptionEnabled && (
            <div className="srv-bkp-field">
              <input
                type="password"
                className="input"
                style={{ width: '100%' }}
                autoComplete="new-password"
                placeholder={
                  editing?.encryptionEnabled
                    ? t('cloud_storage_secret_unchanged_placeholder')
                    : t('cloud_storage_encrypt_pass_placeholder')
                }
                value={encryptionPassword}
                onChange={(e) => setEncryptionPassword(e.target.value)}
              />
            </div>
          )}

          <div className="cloud-bkp-hint-row">
            <IconLock size={13} className="cloud-bkp-hint-row__icon" />
            <span>{t('cloud_storage_encrypt_hint')}</span>
          </div>
        </div>

        <div className="backup-modal__footer" style={{ marginTop: 0 }}>
          <button
            type="button"
            className="btn btn--secondary btn--with-icon"
            style={{ marginRight: 'auto' }}
            disabled={!providerValid || testing || saving}
            onClick={() => void onTestDraft(buildPayload())}
          >
            {testing ? (
              <span className="spinner spinner--sm" />
            ) : (
              <IconPlugConnected size={16} />
            )}
            <span>{t('cloud_storage_test_btn')}</span>
          </button>

          <CancelButton
            className="btn--secondary"
            onClick={onClose}
            disabled={saving || testing}
            t={t}
          />
          <button
            type="button"
            className="btn btn--primary btn--with-icon"
            disabled={!canSave}
            onClick={() => void handleSave()}
          >
            {saving ? (
              <span className="spinner spinner--sm" />
            ) : (
              <IconDeviceFloppy size={16} />
            )}
            <span>{t('srv_backup_save_btn')}</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
