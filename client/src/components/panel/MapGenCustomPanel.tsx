import { useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AppIcon } from '../AppIcon';
import { TabPanelsTransition } from '../TabPanelsTransition';
import type { CreateSaveApi } from '../../hooks/useCreateSave';
import { renderFactorioRichText } from '../../lib/factorioRichText';
import type { MapGenTabId } from '../../lib/mapGen/catalog';
import { localizeCreateSaveError } from '../../lib/saveUtils';
import {
  userPresetPickerValue,
  parseUserPresetPickerValue,
} from '../../lib/mapGen/mapGenUserPresets';
import { webEffectsReduced } from '../../theme/webEffects';
import {
  MapGenAnimatedPicker,
  type MapGenTranslateFn,
} from './map-gen/MapGenControls';
import { ResourcesTab, TerrainTab } from './map-gen/MapGenResourcesTerrainTabs';
import { EnemyTab, AdvancedTab } from './map-gen/MapGenEnemyAdvancedTabs';
import { MapGenPreviewPanel } from './map-gen/MapGenPreviewPanel';
import { MapGenPresetModals } from './map-gen/MapGenPresetModals';

const GEN_TABS: MapGenTabId[] = ['resources', 'terrain', 'enemy', 'advanced'];

interface MapGenCustomPanelProps {
  cs: CreateSaveApi;
  canManagePresets?: boolean;
  t: MapGenTranslateFn;
}

export function MapGenCustomPanel({
  cs,
  canManagePresets = true,
  t,
}: MapGenCustomPanelProps) {
  const [genTab, setGenTab] = useState<MapGenTabId>('resources');
  const presetImportRef = useRef<HTMLInputElement>(null);
  const planets = cs.planets;

  const tabLabel = (id: MapGenTabId) => t(`map_gen_section_${id}`);

  const editorLocked =
    cs.schemaLoading || cs.initialPreviewPending || !!cs.schemaError;
  const reducedEffects = webEffectsReduced();
  const selectedUserPresetId = parseUserPresetPickerValue(
    cs.selectedPresetValue,
  );
  const selectedGamePreset = selectedUserPresetId
    ? undefined
    : cs.schemaPresets.find((p) => p.id === cs.selectedPresetValue);
  const resolveMapGenRichIcon = (tagName: string, rawTagValue: string) => {
    const ref = tagName === 'img' ? rawTagValue : `${tagName}/${rawTagValue}`;
    const inst = cs.instanceId
      ? `&instance_id=${encodeURIComponent(cs.instanceId)}`
      : '';
    return `/api/server/map-gen/icon?kind=rich&id=${encodeURIComponent(ref)}${inst}`;
  };
  const renderRichPresetText = (text: string) =>
    renderFactorioRichText(text, cs.instanceId, resolveMapGenRichIcon);
  const presetOptions = [
    ...cs.schemaPresets.map((p) => ({
      value: p.id,
      label: p.label || p.id,
    })),
    ...cs.userPresets.map((preset) => ({
      value: userPresetPickerValue(preset.id),
      label: preset.name,
    })),
  ];

  return (
    <div className="create-save__custom">
      <div className="create-save__layout">
        <div
          className={
            'create-save__settings map-gen-card' +
            (cs.schemaLoading ? ' create-save__settings--loading' : '')
          }
          aria-busy={cs.schemaLoading}
        >
          <fieldset
            disabled={editorLocked}
            className="create-save__fieldset-lock"
          >
            <div className="create-save__gen-toolbar">
              <div className="create-save__gen-preset">
                <div className="create-save__gen-preset-row">
                  <MapGenAnimatedPicker
                    ariaLabel={t('map_gen_preset_label')}
                    value={cs.selectedPresetValue}
                    disabled={editorLocked}
                    wide
                    options={presetOptions}
                    renderLabel={renderRichPresetText}
                    onChange={cs.setPreset}
                  />
                  <div className="create-save__gen-preset-actions">
                    <button
                      type="button"
                      className="btn btn--icon create-save__gen-preset-action"
                      title={t('map_gen_reset_btn')}
                      aria-label={t('map_gen_reset_btn')}
                      onClick={cs.resetMapGenSettings}
                    >
                      <AppIcon name="reset" size={16} />
                    </button>
                    {canManagePresets && (
                      <>
                        <button
                          type="button"
                          className="btn btn--icon create-save__gen-preset-action"
                          title={t('map_gen_user_preset_save_btn')}
                          aria-label={t('map_gen_user_preset_save_btn')}
                          onClick={cs.openSavePresetDialog}
                        >
                          <AppIcon name="save" size={16} />
                        </button>
                        <button
                          type="button"
                          className="btn btn--icon create-save__gen-preset-action"
                          title={t('map_gen_preset_import_btn')}
                          aria-label={t('map_gen_preset_import_btn')}
                          onClick={() => presetImportRef.current?.click()}
                        >
                          <AppIcon name="upload" size={16} />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn--icon create-save__gen-preset-action"
                      title={t('map_gen_preset_export_btn')}
                      aria-label={t('map_gen_preset_export_btn')}
                      onClick={cs.openPresetExportDialog}
                    >
                      <AppIcon name="download" size={16} />
                    </button>
                    {canManagePresets && selectedUserPresetId ? (
                      <button
                        type="button"
                        className="btn btn--icon create-save__gen-preset-action create-save__gen-preset-action--danger"
                        title={t('map_gen_user_preset_delete_btn')}
                        aria-label={t('map_gen_user_preset_delete_btn')}
                        onClick={() =>
                          cs.removeUserPreset(selectedUserPresetId)
                        }
                      >
                        <AppIcon name="delete" size={16} />
                      </button>
                    ) : null}
                  </div>
                  {canManagePresets && (
                    <input
                      ref={presetImportRef}
                      type="file"
                      accept=".fcc,application/json"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) void cs.handlePresetImportFile(file);
                      }}
                    />
                  )}
                </div>
              </div>
              <div
                className="create-save__gen-tabs"
                role="tablist"
                aria-label={t('map_gen_mode_custom')}
              >
                {GEN_TABS.map((id) => {
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      id={`map-gen-tab-${id}`}
                      aria-selected={genTab === id}
                      aria-controls={`map-gen-panel-${id}`}
                      className={
                        'create-save__gen-tab' +
                        (genTab === id ? ' is-active' : '')
                      }
                      onClick={() => setGenTab(id)}
                    >
                      {tabLabel(id)}
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedGamePreset?.description ? (
              <div className="create-save__gen-preset-desc" role="note">
                {renderRichPresetText(selectedGamePreset.description)}
              </div>
            ) : null}

            <div
              className="create-save__gen-panel"
              role="tabpanel"
              id={`map-gen-panel-${genTab}`}
              aria-labelledby={`map-gen-tab-${genTab}`}
            >
              <TabPanelsTransition
                activeKey={genTab}
                stageClassName="create-save__gen-panel-stage"
              >
                {genTab === 'resources' && (
                  <ResourcesTab cs={cs} t={t} planets={planets} />
                )}
                {genTab === 'terrain' && (
                  <TerrainTab
                    cs={cs}
                    t={t}
                    planets={planets}
                    locked={editorLocked}
                    guiDescriptions={cs.guiDescriptions}
                  />
                )}
                {genTab === 'enemy' && (
                  <EnemyTab
                    cs={cs}
                    t={t}
                    planets={planets}
                    guiDescriptions={cs.guiDescriptions}
                  />
                )}
                {genTab === 'advanced' && (
                  <AdvancedTab
                    cs={cs}
                    t={t}
                    spaceAge={cs.spaceAge}
                    guiDescriptions={cs.guiDescriptions}
                  />
                )}
              </TabPanelsTransition>
            </div>
          </fieldset>
          <AnimatePresence>
            {cs.schemaLoading ? (
              <motion.div
                key="map-gen-schema-loading"
                className="create-save__settings-loading"
                role="status"
                aria-live="polite"
                initial={reducedEffects ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={reducedEffects ? { opacity: 0 } : { opacity: 0 }}
                transition={{ duration: reducedEffects ? 0 : 0.22 }}
              >
                <div className="create-save__settings-loading-card">
                  <div
                    className="create-save__settings-loading-emblem"
                    aria-hidden="true"
                  >
                    <svg
                      className="create-save__settings-loading-orbit"
                      viewBox="0 0 84 84"
                    >
                      <circle
                        className="create-save__settings-loading-orbit-track"
                        cx="42"
                        cy="42"
                        r="36"
                      />
                      <circle
                        className="create-save__settings-loading-orbit-arc"
                        cx="42"
                        cy="42"
                        r="36"
                      />
                      <circle
                        className="create-save__settings-loading-orbit-dot"
                        cx="42"
                        cy="6"
                        r="3.2"
                      />
                    </svg>
                    <svg
                      className="create-save__settings-loading-gear create-save__settings-loading-gear--main"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />
                      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
                    </svg>
                    <svg
                      className="create-save__settings-loading-gear create-save__settings-loading-gear--sub"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />
                      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
                    </svg>
                  </div>
                  <div className="create-save__settings-loading-text">
                    <span className="create-save__settings-loading-title">
                      {t('map_gen_schema_loading_title')}
                    </span>
                    <span className="create-save__settings-loading-hint">
                      {t('map_gen_schema_loading_hint')}
                    </span>
                  </div>
                </div>
              </motion.div>
            ) : cs.schemaError ? (
              <div
                key="map-gen-schema-error"
                className="create-save__settings-loading"
                role="alert"
              >
                <div className="create-save__settings-loading-card">
                  <div className="create-save__settings-loading-text">
                    <span className="create-save__settings-loading-title">
                      {localizeCreateSaveError(cs.schemaError, t)}
                    </span>
                  </div>
                </div>
              </div>
            ) : null}
          </AnimatePresence>
        </div>

        <MapGenPreviewPanel cs={cs} editorLocked={editorLocked} t={t} />
      </div>

      <MapGenPresetModals cs={cs} t={t} />
    </div>
  );
}
