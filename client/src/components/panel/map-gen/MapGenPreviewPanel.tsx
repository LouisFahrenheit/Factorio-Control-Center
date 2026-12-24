import { memo, useEffect, useId, useRef, useState } from 'react';
import {
  IconAspectRatio,
  IconCurrentLocation,
  IconDice,
  IconEraser,
  IconHandMove,
  IconMapPin,
  IconMaximize,
  IconMinimize,
  IconPencil,
  IconTrash,
} from '@tabler/icons-react';
import { AppIcon } from '../../AppIcon';
import { FccSwitch } from '../../FccSwitch';
import type { CreateSaveApi } from '../../../hooks/useCreateSave';
import { MAP_PREVIEW_DOWNLOAD_SIZES } from '../../../lib/mapGen/previewSizes';
import { STARTING_AREA_DEFAULT_MULT } from '../../../lib/mapGen/presets';
import { sliderToBaselineValue } from '../../../lib/mapGen/sliderScale';
import {
  hasMapPreviewAnnotations,
  MAP_PREVIEW_ANNOTATION_COLORS,
  MAP_PREVIEW_ANNOTATION_DEFAULT_COLOR,
  MAP_PREVIEW_STROKE_WIDTH_DEFAULT,
  MAP_PREVIEW_STROKE_WIDTH_MAX,
  MAP_PREVIEW_STROKE_WIDTH_MIN,
  normalizeAnnotationStrokeWidth,
  type MapPreviewAnnotationTool,
} from '../../../lib/mapGen/previewAnnotations';
import { MAP_GEN_SEED_HISTORY_SIZE } from '../../../lib/mapGen/seedHistory';
import { MapGenIcon } from '../MapGenIcon';
import {
  MapPreviewViewport,
  type MapPreviewViewportHandle,
} from '../MapPreviewViewport';
import { MapGenAnimatedPicker, type MapGenTranslateFn } from './MapGenControls';

const PREVIEW_ANNOTATION_TOOLS: {
  id: MapPreviewAnnotationTool;
  icon: typeof IconHandMove;
  labelKey: string;
}[] = [
  { id: 'pan', icon: IconHandMove, labelKey: 'map_gen_preview_tool_pan' },
  { id: 'pen', icon: IconPencil, labelKey: 'map_gen_preview_tool_draw' },
  { id: 'marker', icon: IconMapPin, labelKey: 'map_gen_preview_tool_marker' },
  { id: 'eraser', icon: IconEraser, labelKey: 'map_gen_preview_tool_eraser' },
];

export interface MapGenPreviewPanelProps {
  cs: CreateSaveApi;
  editorLocked: boolean;
  t: MapGenTranslateFn;
}

export const MapGenPreviewPanel = memo(function MapGenPreviewPanel({
  cs,
  editorLocked,
  t,
}: MapGenPreviewPanelProps) {
  const ui = cs.mapGenUi;
  const planets = cs.planets;
  const previewSizeLabelId = useId();
  const markCenterSwitchId = useId();
  const showGridSwitchId = useId();
  const showStartingAreaSwitchId = useId();
  const [previewInteractionLocked, setPreviewInteractionLocked] =
    useState(false);
  const [showCenterMarker, setShowCenterMarker] = useState(false);
  const [showChunkGrid, setShowChunkGrid] = useState(false);
  const [showStartingArea, setShowStartingArea] = useState(false);
  const [previewFullscreen, setPreviewFullscreen] = useState(false);
  const [annotationTool, setAnnotationTool] =
    useState<MapPreviewAnnotationTool>('pan');
  const [annotationColor, setAnnotationColor] = useState(
    MAP_PREVIEW_ANNOTATION_DEFAULT_COLOR,
  );
  const [annotationStrokeWidth, setAnnotationStrokeWidth] = useState(
    MAP_PREVIEW_STROKE_WIDTH_DEFAULT,
  );
  const [markerLabel, setMarkerLabel] = useState('');
  const [previewHasAnnotations, setPreviewHasAnnotations] = useState(false);
  const previewViewportRef = useRef<MapPreviewViewportHandle>(null);
  const previewSquareRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onFsChange = () => {
      setPreviewFullscreen(
        Boolean(
          previewSquareRef.current &&
          document.fullscreenElement === previewSquareRef.current,
        ),
      );
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const togglePreviewFullscreen = () => {
    const el = previewSquareRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    if (typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen().catch(() => {});
    }
  };

  const previewPlanetId = ui.previewPlanet || 'nauvis';
  const previewPlanetDef = planets.find((p) => p.previewId === previewPlanetId);
  const previewPlanetName = previewPlanetDef?.label || previewPlanetId;

  return (
    <div className="create-save__preview-panel map-gen-card map-gen-card--preview">
      <div className="map-gen-card__header map-gen-card__header--preview">
        <span className="map-gen-card__title">
          {t('map_gen_preview_title')}
        </span>
        <button
          type="button"
          className="mod-update-all-flow__close create-save__dialog-close"
          title={t('common_close')}
          aria-label={t('common_close')}
          disabled={cs.submitting}
          onClick={cs.closeDialog}
        >
          <AppIcon name="close" size={16} />
        </button>
      </div>
      <div className="map-gen-card__body map-gen-card__body--preview">
        <div className="create-save__preview-row">
          <aside className="create-save__preview-controls">
            <fieldset
              disabled={editorLocked}
              className="create-save__fieldset-lock"
            >
              <label className="create-save__preview-field">
                <span className="create-save__preview-field-label">
                  {t('map_gen_seed_label')}
                </span>
                <div className="create-save__seed-row">
                  <input
                    type="text"
                    className="input"
                    inputMode="numeric"
                    placeholder={t('map_gen_seed_placeholder')}
                    value={ui.seed}
                    onChange={(e) =>
                      cs.setMapGenUi((p) => ({
                        ...p,
                        seed: e.target.value,
                      }))
                    }
                  />
                  <button
                    type="button"
                    className="btn create-save__seed-random"
                    title={t('map_gen_seed_random')}
                    aria-label={t('map_gen_seed_random')}
                    onClick={() => cs.randomizeSeed()}
                  >
                    <IconDice size={18} stroke={1.75} aria-hidden />
                  </button>
                </div>
              </label>

              <div
                className={
                  'create-save__seed-history-panel' +
                  (editorLocked
                    ? ' create-save__seed-history-panel--locked'
                    : '')
                }
                aria-label={t('map_gen_seed_history_label')}
              >
                <span className="create-save__seed-history-label">
                  {t('map_gen_seed_history_label')}
                </span>
                <div className="create-save__seed-history-slots">
                  {Array.from(
                    { length: MAP_GEN_SEED_HISTORY_SIZE },
                    (_, index) => {
                      const seed = cs.seedHistory[index] ?? null;
                      if (!seed) {
                        return (
                          <span
                            key={`seed-slot-empty-${index}`}
                            className="create-save__seed-history-slot create-save__seed-history-slot--empty"
                            aria-hidden
                          />
                        );
                      }
                      const active = seed === ui.seed;
                      return (
                        <button
                          key={seed}
                          type="button"
                          className={
                            'input create-save__seed-history-btn' +
                            (active ? ' is-active' : '')
                          }
                          title={t('map_gen_seed_history_apply', seed)}
                          aria-label={t('map_gen_seed_history_apply', seed)}
                          aria-current={active ? 'true' : undefined}
                          disabled={editorLocked || active}
                          onClick={() => cs.applySeed(seed)}
                        >
                          {seed}
                        </button>
                      );
                    },
                  )}
                </div>
              </div>

              <div className="create-save__preview-field create-save__preview-download-size">
                <span
                  className="create-save__preview-field-label"
                  id={previewSizeLabelId}
                >
                  {t('map_gen_preview_download_size')}
                </span>
                <MapGenAnimatedPicker
                  labelledBy={previewSizeLabelId}
                  value={String(cs.downloadPreviewSize)}
                  disabled={editorLocked || cs.downloadPreviewLoading}
                  options={MAP_PREVIEW_DOWNLOAD_SIZES.map((px) => ({
                    value: String(px),
                    label: t('map_gen_preview_size_option', px, px),
                  }))}
                  onChange={(v) =>
                    cs.setDownloadPreviewSize(
                      Number(v) as typeof cs.downloadPreviewSize,
                    )
                  }
                />
              </div>

              <button
                type="button"
                className="btn btn--with-icon create-save__preview-download-btn"
                disabled={cs.downloadPreviewLoading || cs.previewLoading}
                onClick={() => void cs.downloadPreview()}
              >
                <AppIcon name="download" size={16} />
                {cs.downloadPreviewLoading
                  ? t('map_gen_preview_downloading')
                  : t('map_gen_preview_download')}
              </button>

              <button
                type="button"
                className="btn btn--with-icon create-save__preview-download-btn"
                disabled={
                  !previewHasAnnotations ||
                  cs.downloadAnnotatedLoading ||
                  cs.downloadPreviewLoading ||
                  cs.previewLoading
                }
                onClick={() => {
                  const viewport = previewViewportRef.current;
                  void cs.downloadPreviewWithAnnotations(
                    viewport?.getAnnotations() ?? {
                      strokes: [],
                      markers: [],
                    },
                    viewport?.getMarkerExportOptions(cs.downloadPreviewSize) ??
                      {},
                  );
                }}
              >
                <AppIcon name="download" size={16} />
                {cs.downloadAnnotatedLoading
                  ? t('map_gen_preview_downloading')
                  : t('map_gen_preview_download_marked')}
              </button>

              <div className="create-save__preview-exchange">
                <button
                  type="button"
                  className="btn btn--with-icon"
                  onClick={cs.openExchangeImport}
                >
                  <AppIcon name="upload" size={16} />
                  {t('map_gen_exchange_import_btn')}
                </button>
                <button
                  type="button"
                  className="btn btn--with-icon"
                  disabled={cs.exchangeDialogBusy}
                  onClick={() => void cs.openExchangeExport()}
                >
                  <AppIcon name="download" size={16} />
                  {t('map_gen_exchange_export_btn')}
                </button>
                <div className="create-save__preview-center-row">
                  <div className="create-save__preview-view-actions">
                    <button
                      type="button"
                      className="btn btn--icon create-save__preview-recenter-btn"
                      title={t('map_gen_preview_recenter')}
                      aria-label={t('map_gen_preview_recenter')}
                      disabled={!cs.previewUrl || previewInteractionLocked}
                      onClick={() => previewViewportRef.current?.recenter()}
                    >
                      <IconCurrentLocation
                        size={18}
                        stroke={1.75}
                        aria-hidden
                      />
                    </button>
                    <button
                      type="button"
                      className="btn btn--icon create-save__preview-recenter-btn"
                      title={t('map_gen_preview_fit')}
                      aria-label={t('map_gen_preview_fit')}
                      disabled={!cs.previewUrl || previewInteractionLocked}
                      onClick={() => previewViewportRef.current?.fitToView()}
                    >
                      <IconAspectRatio size={18} stroke={1.75} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="btn btn--icon create-save__preview-recenter-btn"
                      title={
                        previewFullscreen
                          ? t('map_gen_preview_exit_fullscreen')
                          : t('map_gen_preview_fullscreen')
                      }
                      aria-label={
                        previewFullscreen
                          ? t('map_gen_preview_exit_fullscreen')
                          : t('map_gen_preview_fullscreen')
                      }
                      disabled={!cs.previewUrl || previewInteractionLocked}
                      onClick={togglePreviewFullscreen}
                    >
                      {previewFullscreen ? (
                        <IconMinimize size={18} stroke={1.75} aria-hidden />
                      ) : (
                        <IconMaximize size={18} stroke={1.75} aria-hidden />
                      )}
                    </button>
                  </div>
                  <FccSwitch
                    id={markCenterSwitchId}
                    className="create-save__preview-center-marker-option"
                    labelClassName="create-save__preview-center-marker-option-label"
                    checked={showCenterMarker}
                    onChange={setShowCenterMarker}
                    label={t('map_gen_preview_mark_center')}
                  />
                  <FccSwitch
                    id={showGridSwitchId}
                    className="create-save__preview-center-marker-option"
                    labelClassName="create-save__preview-center-marker-option-label"
                    checked={showChunkGrid}
                    onChange={setShowChunkGrid}
                    label={t('map_gen_preview_show_grid')}
                  />
                  <FccSwitch
                    id={showStartingAreaSwitchId}
                    className="create-save__preview-center-marker-option"
                    labelClassName="create-save__preview-center-marker-option-label"
                    checked={showStartingArea}
                    onChange={setShowStartingArea}
                    label={t('map_gen_preview_show_starting_area')}
                  />
                </div>
              </div>

              {cs.previewError && (
                <p className="create-save__preview-error">{cs.previewError}</p>
              )}
              {cs.downloadPreviewError && (
                <p className="create-save__preview-error">
                  {cs.downloadPreviewError}
                </p>
              )}
              {cs.downloadAnnotatedError && (
                <p className="create-save__preview-error">
                  {cs.downloadAnnotatedError}
                </p>
              )}
              {cs.error ? (
                <p className="create-save__preview-error modpack-import-dialog__error">
                  {cs.error}
                </p>
              ) : null}

              <div className="create-save__preview-actions">
                <button
                  type="button"
                  className="btn btn--primary btn--with-icon"
                  disabled={cs.submitting}
                  onClick={cs.openSaveNameDialog}
                >
                  <AppIcon name="add" size={16} />
                  {t('create_save_btn')}
                </button>
              </div>
            </fieldset>
          </aside>

          <div className="create-save__preview-slot">
            <fieldset
              disabled={editorLocked}
              className="create-save__fieldset-lock create-save__preview-slot-lock"
            >
              <div className="create-save__preview-toolbar">
                <div className="create-save__preview-toolbar-top">
                  <div
                    className="create-save__preview-tools"
                    role="toolbar"
                    aria-label={t('map_gen_preview_tools_label')}
                  >
                    {PREVIEW_ANNOTATION_TOOLS.map(
                      ({ id, icon: ToolIcon, labelKey }) => (
                        <button
                          key={id}
                          type="button"
                          className={
                            'btn btn--icon create-save__preview-tool-btn' +
                            (annotationTool === id ? ' is-active' : '')
                          }
                          title={t(labelKey)}
                          aria-label={t(labelKey)}
                          aria-pressed={annotationTool === id}
                          disabled={!cs.previewUrl || previewInteractionLocked}
                          onClick={() => setAnnotationTool(id)}
                        >
                          <ToolIcon size={18} stroke={1.75} aria-hidden />
                        </button>
                      ),
                    )}
                    <button
                      type="button"
                      className="btn btn--icon create-save__preview-tool-btn create-save__preview-tool-btn--clear"
                      title={t('map_gen_preview_tool_clear')}
                      aria-label={t('map_gen_preview_tool_clear')}
                      disabled={!cs.previewUrl || previewInteractionLocked}
                      onClick={() =>
                        previewViewportRef.current?.clearAnnotations()
                      }
                    >
                      <IconTrash size={18} stroke={1.75} aria-hidden />
                    </button>
                  </div>
                  <div className="create-save__preview-mode-content">
                    {annotationTool === 'marker' ? (
                      <input
                        type="text"
                        className="input create-save__preview-marker-input"
                        maxLength={48}
                        value={markerLabel}
                        aria-label={t('map_gen_preview_marker_label')}
                        title={t('map_gen_preview_tool_hint_marker')}
                        placeholder={t('map_gen_preview_marker_label')}
                        disabled={!cs.previewUrl || previewInteractionLocked}
                        onChange={(e) => setMarkerLabel(e.target.value)}
                      />
                    ) : (
                      <p className="create-save__preview-hint">
                        {annotationTool === 'pan'
                          ? t('map_gen_preview_controls_hint')
                          : t(`map_gen_preview_tool_hint_${annotationTool}`)}
                      </p>
                    )}
                  </div>
                </div>
                <div
                  className={
                    'create-save__preview-style-row' +
                    (annotationTool === 'pan' || annotationTool === 'eraser'
                      ? ' is-muted'
                      : '')
                  }
                >
                  <div
                    className="create-save__preview-colors"
                    role="group"
                    aria-label={t('map_gen_preview_color_label')}
                  >
                    {MAP_PREVIEW_ANNOTATION_COLORS.map((color) => (
                      <button
                        key={color.id}
                        type="button"
                        className={
                          'create-save__preview-color-btn' +
                          (annotationColor === color.value ? ' is-active' : '')
                        }
                        style={{ backgroundColor: color.value }}
                        title={t(`map_gen_preview_color_${color.id}`)}
                        aria-label={t(`map_gen_preview_color_${color.id}`)}
                        aria-pressed={annotationColor === color.value}
                        disabled={!cs.previewUrl || previewInteractionLocked}
                        onClick={() => setAnnotationColor(color.value)}
                      />
                    ))}
                  </div>
                  <label
                    className="create-save__preview-stroke-width"
                    title={`${t('map_gen_preview_stroke_width_label')}: ${annotationStrokeWidth}`}
                  >
                    <span
                      className="create-save__preview-stroke-dot-box"
                      aria-hidden
                    >
                      <span
                        className="create-save__preview-stroke-dot"
                        style={{
                          width: `${Math.round(
                            3 +
                              ((annotationStrokeWidth -
                                MAP_PREVIEW_STROKE_WIDTH_MIN) /
                                Math.max(
                                  1,
                                  MAP_PREVIEW_STROKE_WIDTH_MAX -
                                    MAP_PREVIEW_STROKE_WIDTH_MIN,
                                )) *
                                11,
                          )}px`,
                          height: `${Math.round(
                            3 +
                              ((annotationStrokeWidth -
                                MAP_PREVIEW_STROKE_WIDTH_MIN) /
                                Math.max(
                                  1,
                                  MAP_PREVIEW_STROKE_WIDTH_MAX -
                                    MAP_PREVIEW_STROKE_WIDTH_MIN,
                                )) *
                                11,
                          )}px`,
                          backgroundColor: annotationColor,
                        }}
                      />
                    </span>
                    <input
                      type="range"
                      className="create-save__range create-save__preview-stroke-range"
                      min={MAP_PREVIEW_STROKE_WIDTH_MIN}
                      max={MAP_PREVIEW_STROKE_WIDTH_MAX}
                      step={1}
                      value={annotationStrokeWidth}
                      aria-label={t('map_gen_preview_stroke_width_label')}
                      disabled={!cs.previewUrl || previewInteractionLocked}
                      onChange={(e) =>
                        setAnnotationStrokeWidth(
                          normalizeAnnotationStrokeWidth(
                            Number(e.target.value),
                          ),
                        )
                      }
                    />
                    <span className="create-save__preview-stroke-value">
                      {annotationStrokeWidth}
                    </span>
                  </label>
                </div>
              </div>
              <div className="create-save__preview-viewport-wrap">
                <div
                  ref={previewSquareRef}
                  className="create-save__preview-square"
                >
                  {previewFullscreen ? (
                    <button
                      type="button"
                      className="btn btn--icon create-save__preview-fs-exit"
                      title={t('map_gen_preview_exit_fullscreen')}
                      aria-label={t('map_gen_preview_exit_fullscreen')}
                      onClick={togglePreviewFullscreen}
                    >
                      <IconMinimize size={18} stroke={1.75} aria-hidden />
                    </button>
                  ) : null}
                  <MapPreviewViewport
                    ref={previewViewportRef}
                    onInteractionLockChange={setPreviewInteractionLocked}
                    onFirstPreviewReady={cs.markInitialPreviewReady}
                    onAnnotationsChange={(annotations) =>
                      setPreviewHasAnnotations(
                        hasMapPreviewAnnotations(annotations),
                      )
                    }
                    showCenterMarker={showCenterMarker}
                    showChunkGrid={showChunkGrid}
                    showStartingArea={showStartingArea}
                    previewSizeTiles={cs.downloadPreviewSize}
                    startingAreaMultiplier={sliderToBaselineValue(
                      ui.startingArea,
                      STARTING_AREA_DEFAULT_MULT,
                    )}
                    annotationTool={annotationTool}
                    annotationColor={annotationColor}
                    annotationStrokeWidth={annotationStrokeWidth}
                    markerLabel={markerLabel}
                    previewUrl={cs.previewUrl}
                    previewPlanet={previewPlanetId}
                    planetLabel={previewPlanetName}
                    mapSeed={ui.seed}
                    loading={cs.previewLoading}
                    refining={cs.previewRefining}
                    emptyLabel={t('map_gen_preview_empty')}
                    connectingStages={[
                      t('map_gen_preview_satellite_1'),
                      t('map_gen_preview_satellite_2'),
                      t('map_gen_preview_satellite_3'),
                      t('map_gen_preview_satellite_4'),
                      t('map_gen_preview_satellite_5'),
                    ]}
                    refiningLabel={t('map_gen_preview_refining')}
                    crashSiteLabel={t('map_gen_preview_crash_site')}
                  />
                </div>
              </div>
              <div
                className="create-save__planet-picker create-save__planet-picker--preview"
                role="radiogroup"
                aria-label={t('map_gen_preview_planet')}
              >
                {planets.map((p) => {
                  const name = p.label || p.id;
                  const active = ui.previewPlanet === p.previewId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={
                        'create-save__planet-picker-btn' +
                        (active ? ' is-active' : '')
                      }
                      title={name}
                      onClick={() =>
                        cs.setMapGenUi((prev) => ({
                          ...prev,
                          previewPlanet: p.previewId,
                        }))
                      }
                    >
                      <MapGenIcon
                        src={p.iconUrl}
                        alt={name}
                        size={28}
                        fallbackText={name.slice(0, 1).toUpperCase()}
                        className="create-save__planet-picker-icon"
                      />
                    </button>
                  );
                })}
              </div>
            </fieldset>
          </div>
        </div>
      </div>
    </div>
  );
});
