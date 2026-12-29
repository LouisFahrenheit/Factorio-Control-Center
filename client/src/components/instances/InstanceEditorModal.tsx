import { useMemo, useRef } from 'react';
import { IconUpload } from '@tabler/icons-react';
import { AppIcon } from '../AppIcon';
import type { AppIconName } from '../../lib/appIcons';
import { CancelButton } from '../CancelButton';
import { FccSwitch } from '../FccSwitch';
import { RefreshButton } from '../RefreshButton';
import { ModalBackdrop } from '../modals/ModalBackdrop';
import { ServerIpCombobox } from '../ServerIpCombobox';
import type { InstanceEditorApi } from '../../hooks/useInstanceEditor';
import { notifyErr } from '../../lib/notify';

function formatExeSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

interface InstanceEditorModalProps {
  editor: InstanceEditorApi;
  t: (key: string, ...args: (string | number)[]) => string;
}

function InstanceEditorCardHeader({
  icon,
  title,
}: {
  icon?: AppIconName;
  title: string;
}) {
  return (
    <div className="instance-editor-card__header">
      {icon ? (
        <AppIcon
          name={icon}
          size={16}
          className="instance-editor-card__header-icon"
        />
      ) : null}
      <span className="instance-editor-card__title">{title}</span>
    </div>
  );
}

export function InstanceEditorModal({ editor, t }: InstanceEditorModalProps) {
  const { form, mode, setForm } = editor;
  const hybridExeInputRef = useRef<HTMLInputElement>(null);
  const isAdd = mode === 'add';

  const uniqueWindowsClients = useMemo(() => {
    const seen = new Set<string>();
    const out: InstanceEditorApi['windowsClients'] = [];
    for (const c of editor.windowsClients) {
      if (seen.has(c.version)) continue;
      seen.add(c.version);
      out.push(c);
    }
    return out;
  }, [editor.windowsClients]);

  const isOutsideDockerVolumes = useMemo(() => {
    if (!editor.isDocker) return false;
    const path = form.serverPath.trim();
    if (!path) return false;
    if (!editor.dockerVolumes || editor.dockerVolumes.length === 0) return true;
    return !editor.dockerVolumes.some((v) => path.startsWith(v));
  }, [editor.isDocker, form.serverPath, editor.dockerVolumes]);

  const isOutsideDockerPortRange = useMemo(() => {
    if (!editor.isDocker) return false;
    const port = Number(form.port);
    if (!Number.isFinite(port) || port < 1 || port > 65535) return false;
    return port < 34197 || port > 34207;
  }, [editor.isDocker, form.port]);

  return (
    <ModalBackdrop
      open={editor.open}
      id="instanceEditorBackdrop"
      onClose={editor.close}
    >
      <div
        className={
          'fu-modal instance-editor-modal' +
          (isAdd
            ? ' instance-editor-modal--add'
            : ' instance-editor-modal--edit')
        }
        role="dialog"
        aria-modal="true"
        aria-labelledby="instanceEditorHeading"
      >
        <div
          className="fu-modal__header instance-editor-modal__header"
          id="instanceEditorHeading"
        >
          <AppIcon
            name={isAdd ? 'add' : 'edit'}
            size={20}
            className="instance-editor-modal__header-icon"
          />
          <span className="instance-editor-modal__header-title">
            {isAdd
              ? t('instances_add_dialog_title')
              : t('instances_edit_dialog_title')}
          </span>
        </div>
        <div className="fu-modal__body instance-editor-modal__body">
          <form
            id="instanceEditorForm"
            className="instance-editor-form"
            method="get"
            action="#"
            autoComplete="off"
            noValidate
            data-fcc-no-credentials="1"
            onSubmit={(e) => e.preventDefault()}
          >
            <div className="instance-editor-layout">
              <div className="instance-editor-main">
                <section className="instance-editor-card">
                  <InstanceEditorCardHeader
                    icon="badge"
                    title={t('instances_editor_section_general')}
                  />
                  <div className="instance-editor-card__body">
                    <label
                      className="instance-editor-field instance-editor-field--compact"
                      htmlFor="instanceEditorName"
                    >
                      <span className="instance-editor-field__label">
                        {t('instances_col_name')}
                      </span>
                      <input
                        type="text"
                        id="instanceEditorName"
                        className="input instance-editor-field__input"
                        autoComplete="off"
                        spellCheck={false}
                        value={form.name}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, name: e.target.value }))
                        }
                      />
                    </label>
                  </div>
                </section>

                <section className="instance-editor-card instance-editor-card--net">
                  <InstanceEditorCardHeader
                    icon="lan"
                    title={t('instances_editor_section_network')}
                  />
                  <div className="instance-editor-card__body">
                    <div className="instance-editor-net-grid">
                      <label
                        className="instance-editor-field instance-editor-field--compact instance-editor-field--ip"
                        htmlFor="instanceEditorIp"
                      >
                        <span className="instance-editor-field__label">
                          {t('instances_server_ip_label')}
                        </span>
                        <ServerIpCombobox
                          id="instanceEditorIp"
                          className="input input--net-text instance-editor-field__input"
                          value={form.ip}
                          onChange={(val) =>
                            setForm((f) => ({ ...f, ip: val }))
                          }
                          t={t}
                        />
                      </label>
                      <label
                        className="instance-editor-field instance-editor-field--compact"
                        htmlFor="instanceEditorPort"
                      >
                        <span className="instance-editor-field__label">
                          {t('instances_col_server_port')}
                        </span>
                        <input
                          type="number"
                          id="instanceEditorPort"
                          className="input input--port instance-editor-field__input"
                          min={1}
                          max={65535}
                          step={1}
                          inputMode="numeric"
                          autoComplete="off"
                          value={form.port}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, port: e.target.value }))
                          }
                        />
                      </label>
                      {isOutsideDockerPortRange ? (
                        <div
                          className="instances-default-creds-banner instance-editor-docker-warning instance-editor-net-span"
                          role="alert"
                        >
                          <AppIcon name="info" size={20} />
                          <span>
                            {t('instances_docker_port_warning', form.port)}
                          </span>
                        </div>
                      ) : null}
                      <label
                        className="instance-editor-field instance-editor-field--compact fcc-rcon-secret-field"
                        htmlFor="instanceEditorRconPassword"
                      >
                        <input
                          type="text"
                          className="fcc-credential-pair-break"
                          tabIndex={-1}
                          autoComplete="off"
                          aria-hidden="true"
                          value=""
                          readOnly
                        />
                        <span className="instance-editor-field__label">
                          {t('instances_rcon_password_label')}
                        </span>
                        <input
                          type="text"
                          id="instanceEditorRconPassword"
                          className="input input--net-text instance-editor-field__input"
                          autoComplete="off"
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck={false}
                          data-lpignore="true"
                          data-1p-ignore="true"
                          data-bwignore="true"
                          value={form.rconPassword}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              rconPassword: e.target.value,
                            }))
                          }
                        />
                      </label>
                      <label
                        className="instance-editor-field instance-editor-field--compact"
                        htmlFor="instanceEditorRconPort"
                      >
                        <span className="instance-editor-field__label">
                          {t('instances_rcon_port_label')}
                        </span>
                        <input
                          type="number"
                          id="instanceEditorRconPort"
                          className="input input--port instance-editor-field__input"
                          min={1}
                          max={65535}
                          step={1}
                          inputMode="numeric"
                          autoComplete="off"
                          value={form.rconPort}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              rconPort: e.target.value,
                            }))
                          }
                        />
                      </label>
                    </div>
                  </div>
                </section>

                <section className="instance-editor-card instance-editor-card--path">
                  <InstanceEditorCardHeader
                    icon="folder_open"
                    title={t('instances_editor_section_path')}
                  />
                  <div className="instance-editor-card__body">
                    <label className="instance-editor-field instance-editor-field--compact">
                      <span className="instance-editor-field__label">
                        {t('instances_col_path')}
                      </span>
                      <span className="instance-path-edit instance-editor-path-edit">
                        <input
                          type="text"
                          id="instanceEditorPath"
                          className="input instance-editor-field__input"
                          autoComplete="off"
                          spellCheck={false}
                          value={form.serverPath}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              serverPath: e.target.value,
                            }))
                          }
                        />
                        <button
                          type="button"
                          className="btn btn--compact btn--with-icon instance-editor-path-edit__btn"
                          id="btnInstancePathBrowse"
                          onClick={editor.openPathBrowser}
                        >
                          <AppIcon name="folder_open" size={16} />
                          {t('instances_path_browse_btn')}
                        </button>
                      </span>
                      <span className="instance-editor-field__hint">
                        {t('instances_server_path_help')}
                      </span>
                      {isOutsideDockerVolumes ? (
                        <div
                          className="instances-default-creds-banner instance-editor-docker-warning"
                          role="alert"
                          style={{ marginTop: '8px' }}
                        >
                          <AppIcon name="info" size={20} />
                          <span>{t('instances_docker_volume_warning')}</span>
                        </div>
                      ) : null}
                    </label>
                  </div>
                </section>

                {isAdd ? (
                  <section className="instance-editor-card instance-editor-card--download">
                    <InstanceEditorCardHeader
                      icon="download"
                      title={t('instances_editor_section_download')}
                    />
                    <div className="instance-editor-card__body instance-editor-card__body--download">
                      <div className="instance-editor-option instance-editor-option--compact">
                        <FccSwitch
                          id="instanceEditorDownloadPackage"
                          className="instance-editor-option__switch"
                          checked={form.downloadServerPackage}
                          onChange={(checked) =>
                            setForm((f) => ({
                              ...f,
                              downloadServerPackage: checked,
                            }))
                          }
                          label={t('instances_download_package_cb')}
                        />
                        <span className="instance-editor-option__hint">
                          {t('instances_download_package_help')}
                        </span>
                      </div>
                      <div
                        id="instanceEditorDownloadOptions"
                        className={
                          'instance-editor-download-collapse' +
                          (editor.downloadOptionsExpanded ? ' is-expanded' : '')
                        }
                        aria-hidden={
                          editor.downloadOptionsExpanded ? 'false' : 'true'
                        }
                      >
                        <div
                          className="instance-editor-download-collapse__inner"
                          {...(!editor.downloadOptionsExpanded
                            ? { inert: true as const }
                            : {})}
                        >
                          <div className="instance-editor-download-group">
                            {editor.showPackageBuild ? (
                              <label
                                id="instanceEditorPackageBuildWrap"
                                className="instance-editor-download-row"
                                htmlFor="instanceEditorPackageBuild"
                              >
                                <span className="instance-editor-download-row__label">
                                  {t('instances_download_build_label')}
                                </span>
                                <select
                                  id="instanceEditorPackageBuild"
                                  className="input instance-editor-download-row__input"
                                  value={form.packageBuild}
                                  onChange={(e) =>
                                    setForm((f) => ({
                                      ...f,
                                      packageBuild: e.target.value,
                                    }))
                                  }
                                >
                                  <option value="hybrid_headless">
                                    {t(
                                      'instances_download_build_hybrid_headless',
                                    )}
                                  </option>
                                  <option value="alpha">
                                    {t('instances_download_build_alpha')}
                                  </option>
                                  <option value="expansion">
                                    {t('instances_download_build_expansion')}
                                  </option>
                                </select>
                              </label>
                            ) : null}
                            {editor.needsCredentialsForSelectedBuild ? (
                              <p className="instance-editor-download-note">
                                {t('instances_download_creds_settings_hint')}
                              </p>
                            ) : null}
                            {editor.isHybridBuild ? (
                              <>
                                <label
                                  className="instance-editor-download-row"
                                  htmlFor="instanceEditorHybridClient"
                                >
                                  <span className="instance-editor-download-row__label">
                                    {t(
                                      'instances_download_hybrid_client_label',
                                    )}
                                  </span>
                                  <span className="instance-path-edit instance-editor-path-edit">
                                    <select
                                      id="instanceEditorHybridClient"
                                      className="input instance-editor-field__input"
                                      value={
                                        form.hybridClientPath || '__custom__'
                                      }
                                      disabled={editor.windowsClientsLoading}
                                      onChange={(e) => {
                                        editor.setHybridExeFile(null);
                                        setForm((f) => ({
                                          ...f,
                                          hybridClientPath: e.target.value,
                                        }));
                                      }}
                                    >
                                      {uniqueWindowsClients.map((c) => {
                                        const srcLabel =
                                          c.source === 'steam'
                                            ? 'Steam'
                                            : c.source === 'instance'
                                              ? t(
                                                  'instances_download_hybrid_source_instance',
                                                )
                                              : t(
                                                  'instances_download_hybrid_source_system',
                                                );
                                        return (
                                          <option key={c.path} value={c.path}>
                                            {`v${c.version} (${srcLabel})`}
                                          </option>
                                        );
                                      })}
                                      <option value="__custom__">
                                        {t(
                                          'instances_download_hybrid_client_custom',
                                        )}
                                      </option>
                                    </select>
                                    <RefreshButton
                                      className="access-users-bar__refresh-btn instance-editor-path-edit__btn"
                                      size={18}
                                      loading={editor.windowsClientsLoading}
                                      title={t('update_list_btn')}
                                      aria-label={t('update_list_btn')}
                                      onClick={() =>
                                        void editor.refreshWindowsClients()
                                      }
                                    />
                                    <button
                                      type="button"
                                      className="btn btn--compact btn--with-icon instance-editor-path-edit__btn"
                                      onClick={() =>
                                        hybridExeInputRef.current?.click()
                                      }
                                    >
                                      <IconUpload
                                        size={16}
                                        aria-hidden="true"
                                      />
                                      {t('hybrid_rebuild_upload_exe_btn')}
                                    </button>
                                  </span>
                                </label>
                                <input
                                  ref={hybridExeInputRef}
                                  type="file"
                                  accept=".exe"
                                  style={{ display: 'none' }}
                                  onChange={(e) => {
                                    const f = e.target.files?.[0] ?? null;
                                    e.target.value = '';
                                    if (!f) return;
                                    if (
                                      !f.name.toLowerCase().endsWith('.exe')
                                    ) {
                                      notifyErr(
                                        t('instances_add_dialog_title'),
                                        t('hybrid_rebuild_upload_exe_only'),
                                      );
                                      return;
                                    }
                                    editor.setHybridExeFile(f);
                                  }}
                                />
                                {editor.hybridExeFile ? (
                                  <div
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'space-between',
                                      gap: '10px',
                                      padding: '8px 10px',
                                      borderRadius: '8px',
                                      border: '1px solid var(--accent)',
                                      background:
                                        'color-mix(in srgb, var(--accent) 12%, var(--bg-input))',
                                      fontSize: '0.82rem',
                                    }}
                                  >
                                    <div
                                      style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '8px',
                                        minWidth: 0,
                                      }}
                                    >
                                      <IconUpload
                                        size={16}
                                        style={{
                                          flexShrink: 0,
                                          color: 'var(--accent)',
                                        }}
                                        aria-hidden="true"
                                      />
                                      <span
                                        style={{
                                          fontWeight: 600,
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          whiteSpace: 'nowrap',
                                        }}
                                      >
                                        {editor.hybridExeFile.name}
                                      </span>
                                      {editor.hybridExeVersion ? (
                                        <span
                                          style={{
                                            fontFamily: 'monospace',
                                            fontSize: '0.78rem',
                                            fontWeight: 700,
                                            flexShrink: 0,
                                            color: 'var(--accent)',
                                          }}
                                        >
                                          v{editor.hybridExeVersion}
                                        </span>
                                      ) : null}
                                      <span
                                        className="muted"
                                        style={{
                                          flexShrink: 0,
                                          fontSize: '0.76rem',
                                        }}
                                      >
                                        (
                                        {formatExeSize(
                                          editor.hybridExeFile.size,
                                        )}
                                        )
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      className="instance-peek-modal__close-btn"
                                      aria-label={t('common_close')}
                                      onClick={() =>
                                        editor.setHybridExeFile(null)
                                      }
                                    >
                                      <AppIcon name="close" size={14} />
                                    </button>
                                  </div>
                                ) : form.hybridClientPath === '__custom__' ||
                                  !editor.windowsClients.length ? (
                                  <label
                                    className="instance-editor-field instance-editor-field--compact"
                                    htmlFor="instanceEditorHybridClientCustom"
                                  >
                                    <span className="instance-editor-field__label">
                                      {t(
                                        'instances_download_hybrid_client_path_label',
                                      )}
                                    </span>
                                    <span className="instance-path-edit instance-editor-path-edit">
                                      <input
                                        type="text"
                                        id="instanceEditorHybridClientCustom"
                                        className="input instance-editor-field__input"
                                        placeholder="C:\Program Files (x86)\Steam\steamapps\common\Factorio"
                                        autoComplete="off"
                                        spellCheck={false}
                                        value={form.hybridClientCustom}
                                        onChange={(e) => {
                                          editor.setHybridExeFile(null);
                                          setForm((f) => ({
                                            ...f,
                                            hybridClientCustom: e.target.value,
                                          }));
                                        }}
                                      />
                                      <button
                                        type="button"
                                        className="btn btn--compact btn--with-icon instance-editor-path-edit__btn"
                                        id="btnInstanceHybridClientBrowse"
                                        onClick={
                                          editor.openHybridClientPathBrowser
                                        }
                                      >
                                        <AppIcon name="folder_open" size={16} />
                                        {t('instances_path_browse_btn')}
                                      </button>
                                    </span>
                                  </label>
                                ) : null}
                              </>
                            ) : (
                              <>
                                <label
                                  className="instance-editor-download-row"
                                  htmlFor="instanceEditorPackageVersion"
                                >
                                  <span className="instance-editor-download-row__label">
                                    {t('instances_download_version_label')}
                                  </span>
                                  <select
                                    id="instanceEditorPackageVersion"
                                    className="input instance-editor-download-row__input"
                                    value={form.packageVersion}
                                    onChange={(e) =>
                                      setForm((f) => ({
                                        ...f,
                                        packageVersion: e.target.value,
                                      }))
                                    }
                                  >
                                    {editor.versionOptions.map((opt) => (
                                      <option key={opt.value} value={opt.value}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <div className="instance-editor-download-row instance-editor-download-row--switch">
                                  <FccSwitch
                                    id="instanceEditorShowExperimental"
                                    className="instance-editor-download-row__switch"
                                    checked={form.showExperimental}
                                    onChange={(checked) =>
                                      setForm((f) => ({
                                        ...f,
                                        showExperimental: checked,
                                      }))
                                    }
                                    label={t(
                                      'instances_download_show_experimental',
                                    )}
                                  />
                                </div>
                                {editor.showCustomVersion ? (
                                  <label
                                    id="instanceEditorPackageVersionCustomWrap"
                                    className="instance-editor-download-row"
                                    htmlFor="instanceEditorPackageVersionCustom"
                                  >
                                    <span className="instance-editor-download-row__label">
                                      {t(
                                        'instances_download_version_custom_label',
                                      )}
                                    </span>
                                    <input
                                      type="text"
                                      id="instanceEditorPackageVersionCustom"
                                      className="input instance-editor-download-row__input"
                                      placeholder="2.0.61"
                                      autoComplete="off"
                                      spellCheck={false}
                                      value={form.packageVersionCustom}
                                      onChange={(e) =>
                                        setForm((f) => ({
                                          ...f,
                                          packageVersionCustom: e.target.value,
                                        }))
                                      }
                                    />
                                  </label>
                                ) : null}
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </section>
                ) : null}
              </div>

              <div className="instance-editor-side">
                <section className="instance-editor-card instance-editor-card--toggles">
                  <InstanceEditorCardHeader
                    icon="settings"
                    title={t('instances_editor_section_behavior')}
                  />
                  <div className="instance-editor-card__body instance-editor-card__body--options">
                    <div className="instance-editor-option instance-editor-option--compact">
                      <FccSwitch
                        id="instanceEditorAutostart"
                        className="instance-editor-option__switch"
                        checked={form.autostartServer}
                        onChange={(checked) =>
                          setForm((f) => ({ ...f, autostartServer: checked }))
                        }
                        label={t('program_autostart_server_cb')}
                      />
                      <span className="instance-editor-option__hint">
                        {t('instances_autostart_help')}
                      </span>
                    </div>

                    <div className="instance-editor-option instance-editor-option--compact">
                      <FccSwitch
                        id="instanceEditorAutoEnter"
                        className="instance-editor-option__switch"
                        checked={form.autoEnterPanel}
                        onChange={(checked) =>
                          setForm((f) => ({ ...f, autoEnterPanel: checked }))
                        }
                        label={t('instances_auto_enter_cb')}
                      />
                      <span className="instance-editor-option__hint">
                        {t('instances_auto_enter_help')}
                      </span>
                    </div>

                    <div className="instance-editor-option instance-editor-option--compact">
                      <FccSwitch
                        id="instanceEditorCrashWatchdog"
                        className="instance-editor-option__switch"
                        checked={form.crashWatchdogEnabled}
                        onChange={(checked) =>
                          setForm((f) => ({
                            ...f,
                            crashWatchdogEnabled: checked,
                          }))
                        }
                        label={t('instances_crash_watchdog_cb')}
                      />
                      <span className="instance-editor-option__hint">
                        {t('instances_crash_watchdog_help')}
                      </span>
                      {form.crashWatchdogEnabled ? (
                        <div className="instance-editor-option__sub">
                          <FccSwitch
                            id="instanceEditorCrashWatchdogLatestSave"
                            className="instance-editor-option__sub-switch"
                            labelClassName="instance-editor-option__sub-label"
                            checked={form.crashWatchdogLatestSave}
                            onChange={(checked) =>
                              setForm((f) => ({
                                ...f,
                                crashWatchdogLatestSave: checked,
                              }))
                            }
                            label={t('instances_crash_watchdog_latest_save_cb')}
                          />
                        </div>
                      ) : null}
                    </div>

                    <div className="instance-editor-option instance-editor-option--compact">
                      <FccSwitch
                        id="instanceEditorModRollbacks"
                        className="instance-editor-option__switch"
                        checked={form.modRollbacksEnabled}
                        onChange={(checked) =>
                          setForm((f) => ({
                            ...f,
                            modRollbacksEnabled: checked,
                          }))
                        }
                        label={t('instances_mod_rollbacks_cb')}
                      />
                      <span className="instance-editor-option__hint">
                        {t('instances_mod_rollbacks_help')}
                      </span>
                      {!isAdd ? (
                        <div className="instance-editor-option__sub instance-editor-option__sub--action">
                          <span className="instance-editor-option__sub-meta">
                            {t(
                              'instances_mod_rollbacks_stored',
                              editor.editRollbackCount,
                            )}
                          </span>
                          <button
                            type="button"
                            className="btn btn--sm btn--with-icon instance-editor-option__sub-btn"
                            id="btnInstanceClearModRollbacks"
                            disabled={
                              editor.editRollbackCount <= 0 ||
                              editor.clearingRollbacks
                            }
                            onClick={() => void editor.clearRollbacks()}
                          >
                            <AppIcon name="delete" size={14} />
                            <span>{t('mod_rollback_clear_btn')}</span>
                          </button>
                        </div>
                      ) : null}
                    </div>

                    <div className="instance-editor-option instance-editor-option--compact">
                      <FccSwitch
                        id="instanceEditorBlockUpdates"
                        className="instance-editor-option__switch"
                        checked={form.blockUpdates}
                        onChange={(checked) =>
                          setForm((f) => ({ ...f, blockUpdates: checked }))
                        }
                        label={t('instances_block_updates_cb')}
                      />
                      <span className="instance-editor-option__hint">
                        {t('instances_block_updates_help')}
                      </span>
                    </div>

                    <div className="instance-editor-option instance-editor-option--compact">
                      <FccSwitch
                        id="instanceEditorExperimentalUpdates"
                        className="instance-editor-option__switch"
                        checked={form.experimentalUpdates}
                        onChange={(checked) =>
                          setForm((f) => ({
                            ...f,
                            experimentalUpdates: checked,
                          }))
                        }
                        label={t('instances_experimental_updates_cb')}
                      />
                      <span className="instance-editor-option__hint">
                        {t('instances_experimental_updates_help')}
                      </span>
                    </div>

                    <div className="instance-editor-option instance-editor-option--compact">
                      <FccSwitch
                        id="instanceEditorCollectGameMetrics"
                        className="instance-editor-option__switch"
                        checked={form.collectGameMetrics}
                        onChange={(checked) =>
                          setForm((f) => ({
                            ...f,
                            collectGameMetrics: checked,
                          }))
                        }
                        label={t('instances_collect_game_metrics_cb')}
                      />
                      <span className="instance-editor-option__hint">
                        {t('instances_collect_game_metrics_help')}
                      </span>
                    </div>
                  </div>
                </section>
              </div>
            </div>
          </form>
        </div>
        <div className="fu-modal__footer instance-editor-modal__footer">
          <CancelButton
            id="btnInstanceEditorCancel"
            onClick={editor.close}
            disabled={editor.saving}
            t={t}
          />
          <button
            type="button"
            className="btn btn--primary btn--with-icon"
            id="btnInstanceEditorSave"
            disabled={editor.saving || editor.needsCredentialsForSelectedBuild}
            onClick={() => void editor.save()}
          >
            <AppIcon name={isAdd ? 'add' : 'save'} size={16} />
            {isAdd ? t('instances_add_btn') : t('save_btn')}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
