import { AppIcon } from '../AppIcon';
import { CancelButton } from '../CancelButton';
import { ModalBackdrop } from '../modals/ModalBackdrop';
import type { ModpacksApi } from '../../hooks/useModpacks';

interface ModpackImportModalProps {
  modpacks: ModpacksApi;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ModpackImportModal({ modpacks, t }: ModpackImportModalProps) {
  const st = modpacks.importState;
  if (!modpacks.importOpen || !st) return null;

  const desc = String(st.payload.description || '').trim();
  const allMods = Array.isArray(st.payload.mods) ? st.payload.mods : [];
  const hasModList = allMods.length > 0;
  const instances = modpacks.importInstances || [];

  const controlsBlock = (
    <div className="modpack-import-panel__controls">
      {st.isZip ? (
        <div className="modpack-import-panel__file-pill" title={st.file.name}>
          <AppIcon name="upload" size={14} />
          <span className="modpack-import-panel__file-name">
            {st.file.name}
          </span>
        </div>
      ) : null}

      <label
        className="mods-from-save-dialog__option-group"
        htmlFor="modpackImportDlgTarget"
      >
        <span className="mods-from-save-dialog__option-label">
          {t('modpack_import_dialog_target_label')}
        </span>
        <input
          type="text"
          id="modpackImportDlgTarget"
          className="input"
          maxLength={80}
          autoComplete="off"
          spellCheck={false}
          value={modpacks.importTargetName}
          onChange={(e) => modpacks.setImportTargetName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void modpacks.submitImport();
            }
          }}
        />
      </label>

      {!st.isZip ? (
        <>
          <div className="mods-from-save-dialog__option-group">
            <span className="mods-from-save-dialog__option-label">
              {t('mods_import_version_mode_label')}
            </span>
            <div
              className="mods-from-save-dialog__segmented"
              role="radiogroup"
              aria-label={t('mods_import_version_mode_label')}
            >
              <button
                type="button"
                role="radio"
                aria-checked={modpacks.importVersionMode === 'latest'}
                className={
                  'fcc-mode-btn' +
                  (modpacks.importVersionMode === 'latest'
                    ? ' fcc-mode-btn--active'
                    : '')
                }
                onClick={() => modpacks.setImportVersionMode('latest')}
              >
                {t('mods_import_version_mode_latest')}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={modpacks.importVersionMode === 'exact'}
                className={
                  'fcc-mode-btn' +
                  (modpacks.importVersionMode === 'exact'
                    ? ' fcc-mode-btn--active'
                    : '')
                }
                onClick={() => modpacks.setImportVersionMode('exact')}
              >
                {t('mods_import_version_mode_exact')}
              </button>
            </div>
          </div>

          {modpacks.importVersionMode === 'latest' ? (
            <div className="modpack-import-panel__server-row">
              {instances.length > 0 ? (
                <label
                  className="mods-from-save-dialog__option-group"
                  htmlFor="modpackImportDlgServer"
                >
                  <span className="mods-from-save-dialog__option-label">
                    {t('modpack_import_dialog_target_server_label')}
                  </span>
                  <select
                    id="modpackImportDlgServer"
                    className="input"
                    value={modpacks.importTargetInstanceId}
                    onChange={(e) =>
                      modpacks.selectImportTargetInstance(e.target.value)
                    }
                  >
                    {instances.map((inst) => {
                      const label = String(inst.name || inst.id);
                      const gv = String(inst.gameVersion || '').trim();
                      return (
                        <option key={inst.id} value={inst.id}>
                          {gv ? `${label} (${gv})` : label}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : null}

              <label
                className="mods-from-save-dialog__option-group"
                htmlFor="modpackImportDlgGameVer"
              >
                <span className="mods-from-save-dialog__option-label">
                  {t('modpack_import_dialog_target_version_label')}
                </span>
                <input
                  type="text"
                  id="modpackImportDlgGameVer"
                  className="input"
                  maxLength={32}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t(
                    'modpack_import_dialog_target_version_placeholder',
                  )}
                  value={modpacks.importTargetGameVersion}
                  onChange={(e) =>
                    modpacks.setImportTargetGameVersion(e.target.value)
                  }
                />
              </label>
            </div>
          ) : null}
        </>
      ) : null}

      {desc ? (
        <p id="modpackImportDlgDesc" className="modpack-import-panel__desc">
          {desc}
        </p>
      ) : null}

      <label className="modpack-import-dialog__option">
        <input
          type="checkbox"
          id="modpackImportDlgApplySettings"
          disabled={!st.hasSettings}
          checked={modpacks.importApplySettings}
          onChange={(e) => modpacks.setImportApplySettings(e.target.checked)}
        />
        <span>{t('modpack_import_dialog_apply_settings_cb')}</span>
      </label>

      {modpacks.importError ? (
        <div className="fcc-confirm-modal__callout fcc-confirm-modal__callout--danger mods-from-save-dialog__error-wrap">
          <p
            id="modpackImportDlgError"
            className="mod-update-all-flow__error"
            aria-live="polite"
          >
            {modpacks.importError}
          </p>
        </div>
      ) : null}
      {modpacks.importSubmitting ? (
        <div className="mods-from-save-dialog__prep" aria-hidden="false">
          <div className="server-update-dialog__status-card server-update-dialog__status-card--preparing">
            <span
              className="server-update-dialog__status-icon-wrap"
              aria-hidden="true"
            >
              <AppIcon
                name="search"
                size={18}
                className="server-update-dialog__status-icon"
              />
            </span>
            <span className="server-update-dialog__status-text">
              {t('mods_from_save_prep_progress')}
            </span>
          </div>
          <div className="server-update-dialog__progress-block">
            <div
              className="server-update-dialog__progress-track fu-progress"
              role="progressbar"
              aria-busy="true"
              aria-valuetext={t('mods_from_save_prep_progress')}
            >
              <div className="server-update-dialog__bar server-update-dialog__bar--indeterminate" />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <ModalBackdrop
      open
      id="modpackImportBackdrop"
      onClose={modpacks.closeImportDialog}
      closeOnEscape={!modpacks.importSubmitting}
      closeOnBackdropClick={false}
    >
      <div
        className={
          'fu-modal mods-from-save-dialog ' +
          (hasModList
            ? 'modpack-import-dialog--wide'
            : 'modpack-import-dialog--panel')
        }
        role="dialog"
        aria-modal="true"
        aria-labelledby="modpackImportDlgHeading"
      >
        <div className="mod-update-all-flow mods-from-save-dialog__flow">
          <div className="mod-update-all-flow__header">
            <AppIcon
              name="upload"
              size={20}
              className="mod-update-all-flow__header-icon"
            />
            <div className="mod-update-all-flow__header-text">
              <span
                className="mod-update-all-flow__header-title"
                id="modpackImportDlgHeading"
              >
                {t('modpack_import_dialog_title')}
              </span>
            </div>
          </div>

          <div className="mod-update-all-flow__body">
            <div className="fcc-confirm-modal__content mod-update-all-flow__panel mods-from-save-dialog__panel">
              {hasModList ? (
                <div className="mods-from-save-dialog__split">
                  <div className="mods-from-save-dialog__left">
                    <div className="mods-from-save-dialog__stats">
                      <div className="mods-from-save-dialog__stat">
                        <span className="mods-from-save-dialog__stat-label">
                          {st.factorioLabel && st.factorioLabel !== '—'
                            ? t('modpack_import_dialog_factorio_version_label')
                            : t('modpack_import_dialog_size_label')}
                        </span>
                        <span
                          className="mods-from-save-dialog__stat-value"
                          id="modpackImportDlgFactorio"
                        >
                          {st.factorioLabel && st.factorioLabel !== '—'
                            ? st.factorioLabel
                            : modpacks.formatSize(st.file.size)}
                        </span>
                      </div>
                      <div className="mods-from-save-dialog__stat">
                        <span className="mods-from-save-dialog__stat-label">
                          {t('modpack_import_dialog_mods_count_label')}
                        </span>
                        <span
                          className="mods-from-save-dialog__stat-value"
                          id="modpackImportDlgModsCount"
                        >
                          {String(st.userMods?.length ?? 0)}
                        </span>
                      </div>
                      <div className="mods-from-save-dialog__stat">
                        <span className="mods-from-save-dialog__stat-label">
                          {t('modpack_import_dialog_has_settings_label')}
                        </span>
                        <span
                          className="mods-from-save-dialog__stat-value"
                          id="modpackImportDlgHasSettings"
                        >
                          {st.hasSettings
                            ? t('modpack_import_dialog_has_settings_yes')
                            : t('modpack_import_dialog_has_settings_no')}
                        </span>
                      </div>
                    </div>
                    {controlsBlock}
                  </div>

                  <div className="mods-from-save-dialog__right">
                    <div className="mods-from-save-dialog__list-head">
                      <span>{t('mods_from_save_list_col_mod')}</span>
                      <span>{t('mods_from_save_list_col_version')}</span>
                      <span>{t('mods_from_save_list_col_status')}</span>
                    </div>
                    <div className="mods-from-save-dialog__list-wrap">
                      <ul
                        id="modpackImportDlgMods"
                        className="mods-from-save-dialog__list"
                        role="list"
                        aria-live="polite"
                      >
                        {allMods.map((m) => {
                          const nm = String(m?.name || '').trim();
                          if (!nm) return null;
                          const enabled = m?.enabled !== false;
                          const ver = String(m?.version || '').trim();
                          return (
                            <li
                              key={nm}
                              className={
                                'mods-from-save-dialog__row' +
                                (!enabled
                                  ? ' mods-from-save-dialog__row--installed'
                                  : '')
                              }
                            >
                              <span
                                className="mods-from-save-dialog__name"
                                title={nm}
                              >
                                {nm}
                              </span>
                              <span className="mods-from-save-dialog__version">
                                {ver ? `v${ver}` : '—'}
                              </span>
                              <span
                                className={
                                  'mods-from-save-dialog__badge ' +
                                  (enabled
                                    ? 'mods-from-save-dialog__badge--installed'
                                    : 'mods-from-save-dialog__badge--missing')
                                }
                              >
                                {enabled
                                  ? t('modpack_import_dialog_mod_enabled')
                                  : t('modpack_import_dialog_mod_disabled')}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="mods-from-save-dialog__stats">
                    <div className="mods-from-save-dialog__stat">
                      <span className="mods-from-save-dialog__stat-label">
                        {t('modpack_import_dialog_type_label')}
                      </span>
                      <span
                        className="mods-from-save-dialog__stat-value"
                        id="modpackImportDlgType"
                      >
                        {st.isZip ? 'ZIP' : 'FCC'}
                      </span>
                    </div>
                    <div className="mods-from-save-dialog__stat">
                      <span className="mods-from-save-dialog__stat-label">
                        {t('modpack_import_dialog_size_label')}
                      </span>
                      <span
                        className="mods-from-save-dialog__stat-value"
                        id="modpackImportDlgFileSize"
                      >
                        {modpacks.formatSize(st.file.size)}
                      </span>
                    </div>
                    <div className="mods-from-save-dialog__stat">
                      <span className="mods-from-save-dialog__stat-label">
                        {t('modpack_import_dialog_has_settings_label')}
                      </span>
                      <span
                        className="mods-from-save-dialog__stat-value"
                        id="modpackImportDlgHasSettings"
                      >
                        {st.hasSettings
                          ? t('modpack_import_dialog_has_settings_yes')
                          : t('modpack_import_dialog_has_settings_no')}
                      </span>
                    </div>
                  </div>
                  {controlsBlock}
                </>
              )}
            </div>
          </div>

          <div className="mod-update-all-flow__footer">
            <CancelButton
              id="modpackImportDlgCancel"
              disabled={modpacks.importSubmitting}
              onClick={modpacks.closeImportDialog}
              t={t}
            />
            <button
              type="button"
              className="btn btn--primary btn--with-icon"
              id="modpackImportDlgOk"
              disabled={modpacks.importSubmitting}
              onClick={() => void modpacks.submitImport()}
            >
              <AppIcon name="upload" size={16} />
              {t('modpack_import_confirm_btn')}
            </button>
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
}
