import { useState, useEffect } from 'react';
import { Modal } from '@mantine/core';
import { CancelButton } from '../../CancelButton';
import {
  IconArchive,
  IconCheck,
  IconDeviceFloppy,
  IconFolder,
  IconMap,
  IconPuzzle,
  IconServerCog,
} from '@tabler/icons-react';
import { FccSwitch } from '../../FccSwitch';
import type { InstanceItem } from '../../../types/instance';
import type { PublicStorageTargetOption } from '../../../types/cloudBackup';
import type {
  ModBackupMode,
  ServerBackupManualRunPayload,
} from '../../../types/serverBackup';
import { CloudStorageSelector } from './CloudReplicaBadges';

interface ServerBackupCreateModalProps {
  opened: boolean;
  onClose: () => void;
  instances: InstanceItem[];
  storageOptions?: PublicStorageTargetOption[];
  running: boolean;
  onSubmit: (payload: ServerBackupManualRunPayload) => Promise<boolean>;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ServerBackupCreateModal({
  opened,
  onClose,
  instances,
  storageOptions = [],
  running,
  onSubmit,
  t,
}: ServerBackupCreateModalProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [customLabel, setCustomLabel] = useState('');
  const [includeSave, setIncludeSave] = useState(true);
  const [includeModConfig, setIncludeModConfig] = useState(true);
  const [modBackupMode, setModBackupMode] =
    useState<ModBackupMode>('config_only');
  const [includeServerConfig, setIncludeServerConfig] = useState(true);
  const [storageTargetIds, setStorageTargetIds] = useState<string[]>([]);

  useEffect(() => {
    if (!opened) return;
    setSelectedIds(instances.length > 0 ? [String(instances[0].id || '')] : []);
    setCustomLabel('');
    setIncludeSave(true);
    setIncludeModConfig(true);
    setModBackupMode('config_only');
    setIncludeServerConfig(true);
    setStorageTargetIds(
      storageOptions.filter((o) => o.enabled).map((o) => o.id),
    );
  }, [opened, instances, storageOptions]);

  const toggleServer = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const selectAll = () => {
    if (selectedIds.length === instances.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(instances.map((x) => String(x.id || '')).filter(Boolean));
    }
  };

  const canSubmit =
    !running &&
    selectedIds.length > 0 &&
    (includeSave || includeModConfig || includeServerConfig);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    const ok = await onSubmit({
      instanceIds: selectedIds,
      includeSave,
      includeModConfig,
      modBackupMode: includeModConfig ? modBackupMode : 'config_only',
      includeServerConfig,
      skipIfUnchanged: false,
      customLabel: customLabel.trim() || undefined,
      ...(storageTargetIds.length > 0 ? { storageTargetIds } : {}),
    });
    if (ok) onClose();
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      centered
      size={920}
      withCloseButton={false}
      closeOnClickOutside={false}
      title={
        <span className="backup-modal-title">
          <IconArchive size={21} className="backup-modal-title__icon" />
          <span>{t('srv_backup_create_title')}</span>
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
        <p className="backup-modal__desc">{t('srv_backup_create_desc')}</p>

        <div className="srv-bkp-grid-2col srv-bkp-grid-2col--stretch">
          {/* Левая колонка: Название наверху -> Список серверов до низа окна */}
          <div className="srv-bkp-col">
            <div className="srv-bkp-card">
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

            <div className="srv-bkp-card srv-bkp-card--fill">
              <div className="srv-bkp-card__head">
                <span className="srv-bkp-card__title">
                  {t('srv_backup_servers_select_label')} ({selectedIds.length}/
                  {instances.length})
                </span>
                {instances.length > 1 && (
                  <button
                    type="button"
                    className="btn btn--compact btn--secondary"
                    onClick={selectAll}
                  >
                    {selectedIds.length === instances.length
                      ? t('srv_backup_deselect_all')
                      : t('srv_backup_select_all')}
                  </button>
                )}
              </div>

              <div className="srv-bkp-server-grid srv-bkp-server-grid--2col srv-bkp-server-grid--fill">
                {instances.map((inst) => {
                  const iid = String(inst.id || '');
                  const checked = selectedIds.includes(iid);
                  return (
                    <button
                      key={iid}
                      type="button"
                      className={`srv-bkp-server-item ${checked ? 'srv-bkp-server-item--selected' : ''}`}
                      onClick={() => toggleServer(iid)}
                    >
                      {checked && (
                        <IconCheck
                          size={15}
                          className="srv-bkp-server-item__icon"
                        />
                      )}
                      <span className="srv-bkp-server-item__name">
                        {inst.name || iid}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Правая колонка: Карточки состава */}
          <div className="srv-bkp-col">
            <div className="srv-bkp-card">
              <div className="srv-bkp-card__head">
                <span className="srv-bkp-card__title">
                  {t('srv_backup_sections_title')}
                </span>
              </div>

              <div className="backup-optional-cards">
                <div
                  className={`backup-opt-card ${includeSave ? 'backup-opt-card--active' : ''}`}
                  style={{ padding: '10px 12px' }}
                  onClick={() => setIncludeSave(!includeSave)}
                >
                  <div className="backup-opt-card__icon">
                    <IconMap size={20} />
                  </div>
                  <div className="backup-opt-card__body">
                    <span className="backup-opt-card__title">
                      {t('srv_backup_sec_save')}
                    </span>
                    <span className="backup-opt-card__hint">
                      {t('srv_backup_sec_save_desc')}
                    </span>
                  </div>
                  <div
                    className="backup-opt-card__switch"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <FccSwitch
                      id="manualBkpSecSave"
                      checked={includeSave}
                      onChange={setIncludeSave}
                    />
                  </div>
                </div>

                {(() => {
                  const isModsConfig =
                    includeModConfig && modBackupMode === 'config_only';
                  const isModsFull =
                    includeModConfig && modBackupMode === 'full_folder';
                  const toggleModsMode = (mode: ModBackupMode) => {
                    if (includeModConfig && modBackupMode === mode) {
                      setIncludeModConfig(false);
                    } else {
                      setIncludeModConfig(true);
                      setModBackupMode(mode);
                    }
                  };
                  return (
                    <>
                      <div
                        className={`backup-opt-card ${isModsConfig ? 'backup-opt-card--active' : ''}`}
                        style={{ padding: '10px 12px' }}
                        onClick={() => toggleModsMode('config_only')}
                      >
                        <div className="backup-opt-card__icon">
                          <IconPuzzle size={20} />
                        </div>
                        <div className="backup-opt-card__body">
                          <span className="backup-opt-card__title">
                            {t('srv_backup_sec_mods')}
                          </span>
                          <span className="backup-opt-card__hint">
                            {t('srv_backup_sec_mods_desc')}
                          </span>
                        </div>
                        <div
                          className="backup-opt-card__switch"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <FccSwitch
                            id="manualBkpSecMods"
                            checked={isModsConfig}
                            onChange={(checked) => {
                              if (checked) {
                                setIncludeModConfig(true);
                                setModBackupMode('config_only');
                              } else {
                                setIncludeModConfig(false);
                              }
                            }}
                          />
                        </div>
                      </div>

                      <div
                        className={`backup-opt-card ${isModsFull ? 'backup-opt-card--active' : ''}`}
                        style={{ padding: '10px 12px' }}
                        onClick={() => toggleModsMode('full_folder')}
                      >
                        <div className="backup-opt-card__icon">
                          <IconFolder size={20} />
                        </div>
                        <div className="backup-opt-card__body">
                          <span className="backup-opt-card__title">
                            {t('srv_backup_sec_mods_full')}
                          </span>
                          <span className="backup-opt-card__hint">
                            {t('srv_backup_sec_mods_full_desc')}
                          </span>
                        </div>
                        <div
                          className="backup-opt-card__switch"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <FccSwitch
                            id="manualBkpSecModsFull"
                            checked={isModsFull}
                            onChange={(checked) => {
                              if (checked) {
                                setIncludeModConfig(true);
                                setModBackupMode('full_folder');
                              } else {
                                setIncludeModConfig(false);
                              }
                            }}
                          />
                        </div>
                      </div>
                    </>
                  );
                })()}

                <div
                  className={`backup-opt-card ${includeServerConfig ? 'backup-opt-card--active' : ''}`}
                  style={{ padding: '10px 12px' }}
                  onClick={() => setIncludeServerConfig(!includeServerConfig)}
                >
                  <div className="backup-opt-card__icon">
                    <IconServerCog size={20} />
                  </div>
                  <div className="backup-opt-card__body">
                    <span className="backup-opt-card__title">
                      {t('srv_backup_sec_server')}
                    </span>
                    <span className="backup-opt-card__hint">
                      {t('srv_backup_sec_server_desc')}
                    </span>
                  </div>
                  <div
                    className="backup-opt-card__switch"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <FccSwitch
                      id="manualBkpSecServer"
                      checked={includeServerConfig}
                      onChange={setIncludeServerConfig}
                    />
                  </div>
                </div>
              </div>
            </div>

            <CloudStorageSelector
              options={storageOptions}
              selectedIds={storageTargetIds}
              onChange={setStorageTargetIds}
              t={t}
            />
          </div>
        </div>

        <div className="backup-modal__footer" style={{ marginTop: 0 }}>
          <CancelButton
            className="btn--secondary"
            onClick={onClose}
            disabled={running}
            t={t}
          />
          <button
            type="button"
            className="btn btn--primary btn--with-icon"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {running ? (
              <>
                <div className="spinner spinner--sm" />
                <span>{t('backup_creating_label')}</span>
              </>
            ) : (
              <>
                <IconDeviceFloppy size={16} />
                <span>{t('srv_backup_create_submit')}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </Modal>
  );
}
