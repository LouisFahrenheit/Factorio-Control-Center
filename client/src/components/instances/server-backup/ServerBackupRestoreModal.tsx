import { useState, useEffect, useMemo } from 'react';
import { Modal } from '@mantine/core';
import { CancelButton } from '../../CancelButton';
import {
  IconRotateClockwise,
  IconAlertTriangle,
  IconCheck,
  IconPuzzle,
} from '@tabler/icons-react';
import { FccSwitch } from '../../FccSwitch';
import type { InstanceItem } from '../../../types/instance';
import type {
  RestorePostAction,
  ServerBackupInspectResponse,
  ServerBackupRecord,
  ServerBackupRestorePayload,
} from '../../../types/serverBackup';

interface ServerBackupRestoreModalProps {
  opened: boolean;
  record: ServerBackupRecord | null;
  instances: InstanceItem[];
  restoring: boolean;
  onInspect: (
    backupId: string,
    targetInstanceId: string,
  ) => Promise<ServerBackupInspectResponse>;
  onRestore: (
    backupId: string,
    payload: ServerBackupRestorePayload,
  ) => Promise<boolean>;
  onClose: () => void;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ServerBackupRestoreModal({
  opened,
  record,
  instances,
  restoring,
  onInspect,
  onRestore,
  onClose,
  t,
}: ServerBackupRestoreModalProps) {
  const [targetInstanceId, setTargetInstanceId] = useState('');
  const [restoreSave, setRestoreSave] = useState(true);
  const [restoreModConfig, setRestoreModConfig] = useState(true);
  const [restoreServerConfig, setRestoreServerConfig] = useState(true);
  const [targetSaveName, setTargetSaveName] = useState('');
  const [overwriteSave, setOverwriteSave] = useState(false);
  const [createPreRestoreBackup, setCreatePreRestoreBackup] = useState(true);
  const [restoreFullModsFolder, setRestoreFullModsFolder] = useState(true);
  const [clearExistingMods, setClearExistingMods] = useState(true);
  const [downloadMissingMods, setDownloadMissingMods] = useState(true);
  const [preserveTargetIdentity, setPreserveTargetIdentity] = useState(true);
  const [postAction, setPostAction] = useState<RestorePostAction>('set_launch');

  const [inspectData, setInspectData] =
    useState<ServerBackupInspectResponse | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [modFilterMode, setModFilterMode] = useState<'all' | 'diff'>('all');
  const [modSearch, setModSearch] = useState('');

  const hasSave = Boolean(record?.sections.includes('save'));
  const hasFullMods = Boolean(
    record?.sections.includes('mods_full') && record?.modsFileName,
  );
  const hasModCfg = Boolean(
    record?.sections.includes('mod_config') || hasFullMods,
  );
  const hasSrvCfg = Boolean(record?.sections.includes('server_config'));

  useEffect(() => {
    if (!opened || !record) return;
    const defaultTarget = instances.some(
      (i) => String(i.id) === record.sourceInstanceId,
    )
      ? record.sourceInstanceId
      : String(instances[0]?.id || '');
    const recHasFullMods = Boolean(
      record.sections.includes('mods_full') && record.modsFileName,
    );

    setTargetInstanceId(defaultTarget);
    setRestoreSave(record.sections.includes('save'));
    setRestoreModConfig(
      record.sections.includes('mod_config') || recHasFullMods,
    );
    setRestoreFullModsFolder(recHasFullMods);
    setClearExistingMods(true);
    setRestoreServerConfig(
      record.sections.includes('server_config') &&
        defaultTarget === record.sourceInstanceId,
    );
    setTargetSaveName(
      record.originalSaveName ||
        `${record.displayName.replace(/[^a-zA-Z0-9._-]+/g, '_')}.zip`,
    );
    setOverwriteSave(false);
    setCreatePreRestoreBackup(true);
    setDownloadMissingMods(true);
    setPreserveTargetIdentity(true);
    setPostAction(record.sections.includes('save') ? 'set_launch' : 'none');
    setModFilterMode('all');
    setModSearch('');
  }, [opened, record, instances]);

  useEffect(() => {
    if (!opened || !record || !targetInstanceId) {
      setInspectData(null);
      return;
    }
    let cancelled = false;
    setInspectLoading(true);
    void onInspect(record.id, targetInstanceId)
      .then((res) => {
        if (!cancelled) setInspectData(res);
      })
      .catch(() => {
        if (!cancelled) setInspectData(null);
      })
      .finally(() => {
        if (!cancelled) setInspectLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [opened, record, targetInstanceId, onInspect]);

  const isCrossServer = Boolean(
    record && targetInstanceId && targetInstanceId !== record.sourceInstanceId,
  );

  const targetRunning = Boolean(inspectData?.targetRunning);
  const overwritingActiveSave =
    targetRunning &&
    restoreSave &&
    overwriteSave &&
    Boolean(inspectData?.targetActiveSave) &&
    inspectData?.targetActiveSave === targetSaveName.trim();

  const restartRequired =
    targetRunning &&
    (restoreModConfig || restoreServerConfig || overwritingActiveSave);

  const effectivePostAction: RestorePostAction = restartRequired
    ? 'restart_server'
    : (!hasSave || !restoreSave) && postAction === 'set_launch'
      ? 'none'
      : postAction;

  useEffect(() => {
    if (restartRequired && postAction !== 'restart_server') {
      setPostAction('restart_server');
    } else if ((!hasSave || !restoreSave) && postAction === 'set_launch') {
      setPostAction('none');
    }
  }, [restartRequired, hasSave, restoreSave, postAction]);

  const visibleMods = useMemo(() => {
    const all = inspectData?.mods ?? [];
    const q = modSearch.trim().toLowerCase();
    return all.filter((m) => {
      if (modFilterMode === 'diff' && m.status === 'exact_match') return false;
      if (q) {
        const hay =
          `${m.displayName} ${m.name} ${m.backupVersion}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [inspectData, modFilterMode, modSearch]);

  const canSubmit =
    !restoring &&
    Boolean(record && targetInstanceId) &&
    ((hasSave && restoreSave) ||
      (hasModCfg && restoreModConfig) ||
      (hasSrvCfg && restoreServerConfig));

  const handleSubmit = async () => {
    if (!record || !canSubmit) return;
    const ok = await onRestore(record.id, {
      targetInstanceId,
      restoreSave: hasSave && restoreSave,
      restoreModConfig: hasModCfg && restoreModConfig,
      restoreServerConfig: hasSrvCfg && restoreServerConfig,
      targetSaveName: targetSaveName.trim() || undefined,
      overwriteSave,
      createPreRestoreBackup,
      restoreFullModsFolder: hasFullMods && restoreFullModsFolder,
      clearExistingMods,
      downloadMissingMods:
        hasFullMods && restoreFullModsFolder ? false : downloadMissingMods,
      preserveTargetIdentity: isCrossServer ? preserveTargetIdentity : false,
      postAction: effectivePostAction,
    });
    if (ok) onClose();
  };

  return (
    <Modal
      opened={opened && Boolean(record)}
      onClose={onClose}
      centered
      size={1040}
      withCloseButton={false}
      closeOnClickOutside={false}
      title={
        <span className="backup-modal-title">
          <IconRotateClockwise size={21} className="backup-modal-title__icon" />
          <span>{t('srv_backup_restore_modal_title')}</span>
        </span>
      }
      classNames={{
        content: 'fcc-modal',
        header: 'backup-modal__header',
        body: 'backup-modal__body',
        close: 'backup-modal__close',
      }}
    >
      {record && (
        <div className="srv-bkp-modal-shell">
          <div className="srv-bkp-restore-split">
            {/* ЛЕВАЯ ЧАСТЬ: Целевой сервер, секции и режим применения */}
            <div className="srv-bkp-restore-left">
              <div className="srv-bkp-restore-top">
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontWeight: 600,
                      fontSize: '0.95rem',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={record.displayName}
                  >
                    {record.displayName}
                  </div>
                  <div style={{ fontSize: '0.79rem', opacity: 0.72 }}>
                    {t(
                      'srv_backup_restore_source_hint',
                      record.sourceServerName,
                    )}
                  </div>
                </div>

                <div className="srv-bkp-field">
                  <span style={{ fontSize: '0.78rem', opacity: 0.82 }}>
                    {t('srv_backup_restore_target_label')}
                  </span>
                  <select
                    className="access-users-bar__select"
                    style={{ width: '100%' }}
                    value={targetInstanceId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setTargetInstanceId(nextId);
                      setRestoreServerConfig(
                        hasSrvCfg && nextId === record.sourceInstanceId,
                      );
                    }}
                  >
                    {instances.map((inst) => (
                      <option key={String(inst.id)} value={String(inst.id)}>
                        {inst.name || inst.id}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Секции восстановления */}
              <div className="srv-bkp-card">
                <div className="srv-bkp-card__head">
                  <span className="srv-bkp-card__title">
                    {t('srv_backup_restore_sections_title')}
                  </span>
                </div>

                <div className="srv-bkp-switches-list">
                  {hasSave && (
                    <div
                      className="backup-auto-param-card"
                      style={{ padding: '10px 12px' }}
                    >
                      <FccSwitch
                        id="restSecSave"
                        checked={restoreSave}
                        onChange={(checked) => {
                          setRestoreSave(checked);
                          if (!checked && postAction === 'set_launch') {
                            setPostAction('none');
                          }
                        }}
                        label={t('srv_backup_sec_save')}
                      />
                      {restoreSave && (
                        <div
                          style={{
                            marginTop: 8,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          }}
                        >
                          <div className="srv-bkp-field">
                            <span style={{ fontSize: '0.78rem', opacity: 0.8 }}>
                              {t('srv_backup_restore_save_filename')}
                            </span>
                            <input
                              type="text"
                              className="input"
                              style={{ width: '100%' }}
                              value={targetSaveName}
                              onChange={(e) =>
                                setTargetSaveName(e.target.value)
                              }
                            />
                          </div>
                          <FccSwitch
                            id="restOverwriteSave"
                            checked={overwriteSave}
                            onChange={setOverwriteSave}
                            label={t('srv_backup_restore_overwrite_save')}
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {hasModCfg && (
                    <div
                      className="backup-auto-param-card"
                      style={{ padding: '10px 12px' }}
                    >
                      <FccSwitch
                        id="restSecMods"
                        checked={restoreModConfig}
                        onChange={setRestoreModConfig}
                        label={t('srv_backup_sec_mods')}
                      />
                      {restoreModConfig && (
                        <div
                          style={{
                            marginTop: 8,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          }}
                        >
                          {hasFullMods && (
                            <>
                              <FccSwitch
                                id="restFullModsFolder"
                                checked={restoreFullModsFolder}
                                onChange={setRestoreFullModsFolder}
                                label={t('srv_backup_restore_full_mods_folder')}
                              />
                              {restoreFullModsFolder && (
                                <FccSwitch
                                  id="restClearExistingMods"
                                  checked={clearExistingMods}
                                  onChange={setClearExistingMods}
                                  label={t('srv_backup_restore_clear_mods_dir')}
                                />
                              )}
                            </>
                          )}
                          {(!hasFullMods || !restoreFullModsFolder) && (
                            <>
                              <FccSwitch
                                id="restDownloadMods"
                                checked={downloadMissingMods}
                                onChange={setDownloadMissingMods}
                                label={t('srv_backup_restore_download_mods')}
                              />
                              {downloadMissingMods &&
                                inspectData &&
                                inspectData.missingOrMismatchCount > 0 &&
                                !inspectData.hasPortalCredentials && (
                                  <div
                                    style={{
                                      fontSize: '0.78rem',
                                      color: 'var(--status-err, #e74c3c)',
                                      marginTop: 2,
                                    }}
                                  >
                                    {t(
                                      'srv_backup_restore_no_portal_creds_warn',
                                    )}
                                  </div>
                                )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {hasSrvCfg && (
                    <div
                      className="backup-auto-param-card"
                      style={{ padding: '10px 12px' }}
                    >
                      <FccSwitch
                        id="restSecSrv"
                        checked={restoreServerConfig}
                        onChange={setRestoreServerConfig}
                        label={t('srv_backup_sec_server')}
                      />
                      {restoreServerConfig && isCrossServer && (
                        <div style={{ marginTop: 8 }}>
                          <FccSwitch
                            id="restPreserveIdentity"
                            checked={preserveTargetIdentity}
                            onChange={setPreserveTargetIdentity}
                            label={t('srv_backup_restore_preserve_identity')}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Защита и режим после восстановления */}
              <div className="srv-bkp-card">
                <FccSwitch
                  id="restPreBackup"
                  checked={createPreRestoreBackup}
                  onChange={setCreatePreRestoreBackup}
                  label={t('srv_backup_restore_pre_backup')}
                />

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ fontSize: '0.84rem', opacity: 0.9 }}>
                    {t('srv_backup_restore_post_action_label')}
                  </span>
                  <select
                    className="access-users-bar__select"
                    value={effectivePostAction}
                    disabled={restartRequired}
                    onChange={(e) =>
                      setPostAction(e.target.value as RestorePostAction)
                    }
                  >
                    <option value="none">
                      {t('srv_backup_post_copy_only')}
                    </option>
                    {hasSave && restoreSave && (
                      <option value="set_launch">
                        {t('srv_backup_post_set_launch')}
                      </option>
                    )}
                    <option value="restart_server">
                      {t('srv_backup_post_restart_server')}
                    </option>
                  </select>
                </div>

                {restartRequired && (
                  <div style={{ fontSize: '0.78rem', opacity: 0.82 }}>
                    {t('srv_backup_restore_restart_required_hint')}
                  </div>
                )}
              </div>
            </div>

            {/* ПРАВАЯ БОКОВАЯ ПАНЕЛЬ: Совместимость версии и полный список модов */}
            <aside className="srv-bkp-restore-sidebar">
              <div className="srv-bkp-card__head">
                <span className="srv-bkp-card__title">
                  {t('srv_backup_mods_sidebar_title')}
                </span>
              </div>

              {inspectLoading ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '16px 4px',
                  }}
                >
                  <div className="spinner spinner--sm" />
                  <span style={{ fontSize: '0.84rem' }}>
                    {t('srv_backup_inspect_loading')}
                  </span>
                </div>
              ) : inspectData ? (
                <>
                  {/* Версия Factorio */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '7px 10px',
                      borderRadius: 7,
                      background: 'rgba(255,255,255,0.03)',
                    }}
                  >
                    <span style={{ fontSize: '0.83rem' }}>
                      Factorio: <b>{inspectData.factorioVersion || '—'}</b> →{' '}
                      <b>{inspectData.targetFactorioVersion || '—'}</b>
                    </span>
                    {inspectData.versionCompatible ? (
                      <span
                        style={{
                          color: 'var(--status-ok, #2ecc71)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: '0.8rem',
                          fontWeight: 600,
                        }}
                      >
                        <IconCheck size={14} />
                        {t('srv_backup_compat_ok')}
                      </span>
                    ) : (
                      <span
                        style={{
                          color: 'var(--status-err, #e74c3c)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: '0.8rem',
                          fontWeight: 600,
                        }}
                      >
                        <IconAlertTriangle size={14} />
                        {t('srv_backup_compat_version_older')}
                      </span>
                    )}
                  </div>

                  {inspectData.mods.length > 0 ? (
                    <>
                      <div className="srv-bkp-mods-toolbar">
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            aria-pressed={modFilterMode === 'all'}
                            className={`srv-bkp-toggle-pill ${modFilterMode === 'all' ? 'srv-bkp-toggle-pill--active' : ''}`}
                            style={{ height: 30, fontSize: '0.79rem' }}
                            onClick={() => setModFilterMode('all')}
                          >
                            {t(
                              'srv_backup_mods_filter_all',
                              inspectData.mods.length,
                            )}
                          </button>
                          <button
                            type="button"
                            aria-pressed={modFilterMode === 'diff'}
                            className={`srv-bkp-toggle-pill ${modFilterMode === 'diff' ? 'srv-bkp-toggle-pill--active' : ''}`}
                            style={{ height: 30, fontSize: '0.79rem' }}
                            onClick={() => setModFilterMode('diff')}
                          >
                            {t(
                              'srv_backup_mods_filter_diff',
                              inspectData.missingOrMismatchCount,
                            )}
                          </button>
                        </div>

                        {inspectData.mods.length > 6 && (
                          <input
                            type="search"
                            className="input"
                            style={{
                              flex: '1 1 110px',
                              padding: '4px 8px',
                              fontSize: '0.8rem',
                            }}
                            placeholder={t('search_placeholder')}
                            value={modSearch}
                            onChange={(e) => setModSearch(e.target.value)}
                          />
                        )}
                      </div>

                      <div className="srv-bkp-mods-list">
                        {visibleMods.map((m) => {
                          const isDiff = m.status !== 'exact_match';
                          return (
                            <div
                              key={m.name}
                              className={`srv-bkp-mod-row ${isDiff && m.enabled ? 'srv-bkp-mod-row--diff' : ''}`}
                              style={{ opacity: m.enabled ? 1 : 0.55 }}
                              title={`${m.name} (${m.backupVersion})`}
                            >
                              <span className="srv-bkp-mod-row__name">
                                {m.displayName}
                              </span>
                              <span className="srv-bkp-mod-row__ver">
                                v{m.backupVersion}{' '}
                                {isDiff ? (
                                  <span
                                    style={{
                                      color: 'var(--accent, #e67e22)',
                                    }}
                                  >
                                    ⬇
                                  </span>
                                ) : (
                                  <span
                                    style={{
                                      color: 'var(--status-ok, #2ecc71)',
                                    }}
                                  >
                                    ✓
                                  </span>
                                )}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        opacity: 0.65,
                        textAlign: 'center',
                        fontSize: '0.83rem',
                      }}
                    >
                      <IconPuzzle size={26} />
                      <span>{t('srv_backup_mods_empty')}</span>
                    </div>
                  )}
                </>
              ) : null}
            </aside>
          </div>

          <div className="backup-modal__footer" style={{ marginTop: 0 }}>
            <CancelButton
              className="btn--secondary"
              onClick={onClose}
              disabled={restoring}
              t={t}
            />
            <button
              type="button"
              className="btn btn--primary btn--with-icon"
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
            >
              {restoring ? (
                <>
                  <div className="spinner spinner--sm" />
                  <span>{t('srv_backup_restoring_label')}</span>
                </>
              ) : (
                <>
                  <IconRotateClockwise size={16} />
                  <span>{t('backup_restore_btn')}</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
