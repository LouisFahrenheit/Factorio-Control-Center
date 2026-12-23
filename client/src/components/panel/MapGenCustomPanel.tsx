import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  AnimatePresence,
  motion,
  type Transition,
  type Variants,
} from 'motion/react';
import {
  IconAspectRatio,
  IconCurrentLocation,
  IconDice,
  IconEraser,
  IconHandMove,
  IconInfoCircle,
  IconMapPin,
  IconMaximize,
  IconMinimize,
  IconPencil,
  IconTrash,
} from '@tabler/icons-react';
import { AppIcon } from '../AppIcon';
import { CancelButton } from '../CancelButton';
import { FccSwitch } from '../FccSwitch';
import { TabPanelsTransition } from '../TabPanelsTransition';
import type { CreateSaveApi } from '../../hooks/useCreateSave';
import {
  renderFactorioRichText,
  stripFactorioRichText,
} from '../../lib/factorioRichText';
import { MAP_PREVIEW_DOWNLOAD_SIZES } from '../../lib/mapGen/previewSizes';
import {
  controlRows,
  type MapGenControlDef,
  type MapGenPlanetDef,
  type MapGenTabId,
} from '../../lib/mapGen/catalog';
import { applyMapTypeToUi } from '../../lib/mapGen/buildSettings';
import { MAP_GEN_MAP_TYPES, type MapGenMapType } from '../../lib/mapGen/types';
import {
  EVOLUTION_FIELD_SPECS,
  EXPANSION_FIELD_SPECS,
  POLLUTION_FIELD_SPECS,
  type NumericFieldSpec,
  clampNumeric,
  normalizeSettlerGroupSizes,
  sliderIndexForValue,
  valueForSliderIndex,
} from '../../lib/mapGen/mapSettingsNumeric';
import {
  MAP_GEN_AUTOPLACE_MIN_INDEX,
  MAP_GEN_ASTEROID_MIN_INDEX,
  MAP_GEN_SLIDER_MAX,
  asteroidPercentAt,
  autoplaceFieldPercent,
  clampAutoplaceSliderIndex,
  clampAsteroidSliderIndex,
  BIAS_SLIDER_MAX,
  BIAS_SLIDER_MIN,
  clampBiasSliderIndex,
  formatAutoplaceFieldPercent,
  formatBiasValue,
  invertAutoplaceSliderIndex,
  isTerrainFrequencyInverted,
  percentToAsteroidSliderIndex,
  percentToAutoplaceSliderIndex,
  sliderToBaselineValue,
} from '../../lib/mapGen/sliderScale';
import { STARTING_AREA_DEFAULT_MULT } from '../../lib/mapGen/presets';
import { localizeCreateSaveError } from '../../lib/saveUtils';
import type { ControlUi, MapGenUiState } from '../../lib/mapGen/types';
import { MapGenIcon } from './MapGenIcon';
import {
  hasMapPreviewAnnotations,
  MAP_PREVIEW_ANNOTATION_COLORS,
  MAP_PREVIEW_ANNOTATION_DEFAULT_COLOR,
  MAP_PREVIEW_STROKE_WIDTH_DEFAULT,
  MAP_PREVIEW_STROKE_WIDTH_MAX,
  MAP_PREVIEW_STROKE_WIDTH_MIN,
  normalizeAnnotationStrokeWidth,
  type MapPreviewAnnotationTool,
} from '../../lib/mapGen/previewAnnotations';
import {
  userPresetPickerValue,
  parseUserPresetPickerValue,
} from '../../lib/mapGen/mapGenUserPresets';
import { MAP_GEN_SEED_HISTORY_SIZE } from '../../lib/mapGen/seedHistory';
import {
  MapPreviewViewport,
  type MapPreviewViewportHandle,
} from './MapPreviewViewport';
import { ModalBackdrop } from '../modals/ModalBackdrop';
import { FCC_EASE_OUT } from '../../lib/motionPresets';
import { webEffectsReduced } from '../../theme/webEffects';

const GEN_TABS: MapGenTabId[] = ['resources', 'terrain', 'enemy', 'advanced'];

const PRESET_MENU_ENTER: Transition = { duration: 0.2, ease: FCC_EASE_OUT };
const PRESET_MENU_EXIT: Transition = {
  duration: 0.14,
  ease: [0.4, 0, 0.7, 0.2],
};

const PRESET_MENU_LIST: Variants = {
  hidden: {},
  show: {
    transition: { staggerChildren: 0.035, delayChildren: 0.02 },
  },
  exit: {
    transition: { staggerChildren: 0.025, staggerDirection: -1 },
  },
};

const PRESET_MENU_ITEM: Variants = {
  hidden: { opacity: 0, scale: 0.96, y: -5 },
  show: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: PRESET_MENU_ENTER,
  },
  exit: {
    opacity: 0,
    scale: 0.98,
    y: -3,
    transition: PRESET_MENU_EXIT,
  },
};

function SettingHint({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <span className="create-save__setting-hint" title={text} aria-label={text}>
      <IconInfoCircle size={13} stroke={1.75} aria-hidden />
    </span>
  );
}

type GenSliderKind = 'autoplace' | 'asteroid' | 'bias';

function GenSlider({
  label,
  hint,
  value,
  onChange,
  disabled,
  compact,
  autoplaceField,
  terrainFeature,
  kind = 'autoplace',
  showPercent = true,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (v: number) => void;
  disabled?: boolean;
  compact?: boolean;
  /** When set with compact mode, % label matches Factorio autoplace columns. */
  autoplaceField?: 'frequency' | 'size';
  terrainFeature?: boolean;
  /** autoplace: 17–600% (index 1–10); asteroid: 10–600%; bias: −0.50…+0.50 (index 0–20). */
  kind?: GenSliderKind;
  /** Compact table cells: show % box beside slider (default true). */
  showPercent?: boolean;
}) {
  const invertFreq = isTerrainFrequencyInverted(terrainFeature, autoplaceField);
  const minIndex =
    kind === 'bias'
      ? BIAS_SLIDER_MIN
      : kind === 'asteroid'
        ? MAP_GEN_ASTEROID_MIN_INDEX
        : MAP_GEN_AUTOPLACE_MIN_INDEX;
  const maxIndex = kind === 'bias' ? BIAS_SLIDER_MAX : MAP_GEN_SLIDER_MAX;
  const clamp =
    kind === 'asteroid'
      ? clampAsteroidSliderIndex
      : kind === 'autoplace'
        ? clampAutoplaceSliderIndex
        : clampBiasSliderIndex;

  const storedValue = clamp(value);
  const safeValue =
    kind === 'autoplace' && invertFreq
      ? invertAutoplaceSliderIndex(storedValue)
      : storedValue;

  const pctLabel =
    kind === 'bias'
      ? formatBiasValue(storedValue)
      : kind === 'asteroid'
        ? `${asteroidPercentAt(storedValue)}%`
        : compact && autoplaceField
          ? formatAutoplaceFieldPercent(storedValue, autoplaceField, {
              terrainFeature,
            })
          : formatAutoplaceFieldPercent(storedValue, 'size');

  const handleChange = (raw: number) => {
    const uiIdx = clamp(raw);
    onChange(
      kind === 'autoplace' && invertFreq
        ? invertAutoplaceSliderIndex(uiIdx)
        : uiIdx,
    );
  };

  if (compact) {
    return (
      <div className="create-save__slider-compact">
        <input
          type="range"
          className="create-save__range create-save__range--compact"
          min={minIndex}
          max={maxIndex}
          step={1}
          value={safeValue}
          disabled={disabled}
          title={`${label}: ${pctLabel}`}
          aria-label={label}
          onChange={(e) => handleChange(Number(e.target.value))}
        />
        {showPercent ? (
          <span
            className={
              'create-save__slider-pct' +
              (kind === 'bias' ? ' create-save__slider-pct--decimal' : '')
            }
          >
            {pctLabel}
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <div className={'create-save__slider' + (disabled ? ' is-disabled' : '')}>
      <span className="create-save__slider-label" title={hint}>
        <span>{label}</span>
        <SettingHint text={hint} />
      </span>
      <input
        type="range"
        className="create-save__range"
        min={minIndex}
        max={maxIndex}
        step={1}
        value={safeValue}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => handleChange(Number(e.target.value))}
      />
      <span className="create-save__slider-val" title={pctLabel}>
        {pctLabel}
      </span>
    </div>
  );
}

/** Discrete MapGenSize / asteroid percent (Factorio 10 steps) — one slider + one % label. */
function GenMapGenPercentSteps({
  label,
  hint,
  value,
  onChange,
  variant,
  disabled,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (percent: number) => void;
  variant: 'autoplace' | 'asteroid';
  disabled?: boolean;
}) {
  const minIndex =
    variant === 'asteroid'
      ? MAP_GEN_ASTEROID_MIN_INDEX
      : MAP_GEN_AUTOPLACE_MIN_INDEX;
  const clamp =
    variant === 'asteroid'
      ? clampAsteroidSliderIndex
      : clampAutoplaceSliderIndex;
  const index = clamp(
    variant === 'asteroid'
      ? percentToAsteroidSliderIndex(value)
      : percentToAutoplaceSliderIndex(value),
  );
  const pctLabel =
    variant === 'asteroid'
      ? `${asteroidPercentAt(index)}%`
      : formatAutoplaceFieldPercent(index, 'size');

  return (
    <div className={'create-save__slider' + (disabled ? ' is-disabled' : '')}>
      <span className="create-save__slider-label" title={hint}>
        <span>{label}</span>
        <SettingHint text={hint} />
      </span>
      <input
        type="range"
        className="create-save__range"
        min={minIndex}
        max={MAP_GEN_SLIDER_MAX}
        step={1}
        value={index}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => {
          const idx = clamp(Number(e.target.value));
          onChange(
            variant === 'asteroid'
              ? asteroidPercentAt(idx)
              : autoplaceFieldPercent(idx, 'size'),
          );
        }}
      />
      <span className="create-save__slider-val" title={pctLabel}>
        {pctLabel}
      </span>
    </div>
  );
}

function GenPercentRow({
  label,
  hint,
  value,
  onChange,
  spec,
  disabled,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (v: number) => void;
  spec: NumericFieldSpec;
  disabled?: boolean;
}) {
  return (
    <GenNumericRow
      label={label}
      hint={hint}
      value={value}
      spec={spec}
      unit="%"
      disabled={disabled}
      onChange={onChange}
    />
  );
}

function GenNumericRow({
  label,
  hint,
  value,
  onChange,
  spec,
  disabled,
  unit,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (v: number) => void;
  spec: NumericFieldSpec;
  disabled?: boolean;
  unit?: string;
}) {
  const sliderIndex = sliderIndexForValue(value, spec, MAP_GEN_SLIDER_MAX);
  const commit = (raw: number) => onChange(clampNumeric(raw, spec));

  return (
    <div
      className={
        'create-save__numeric-row' +
        (unit ? ' create-save__numeric-row--with-unit' : '') +
        (disabled ? ' is-disabled' : '')
      }
    >
      <span className="create-save__slider-label" title={hint}>
        <span>{label}</span>
        <SettingHint text={hint} />
      </span>
      <input
        type="range"
        className="create-save__range create-save__range--numeric"
        min={0}
        max={MAP_GEN_SLIDER_MAX}
        step={1}
        value={sliderIndex}
        disabled={disabled}
        aria-label={label}
        onChange={(e) =>
          commit(
            valueForSliderIndex(
              Number(e.target.value),
              spec,
              MAP_GEN_SLIDER_MAX,
            ),
          )
        }
      />
      <div className="create-save__numeric-input-wrap">
        <input
          type="number"
          className="input create-save__numeric-input"
          min={spec.min}
          max={spec.max}
          step={spec.step}
          value={value}
          disabled={disabled}
          aria-label={label}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n)) commit(n);
          }}
        />
        {unit ? (
          <span className="create-save__numeric-unit">{unit}</span>
        ) : null}
      </div>
    </div>
  );
}

function updateControl(
  ui: MapGenUiState,
  planetId: string,
  controlId: string,
  patch: Partial<ControlUi>,
): MapGenUiState {
  const planets = { ...ui.planets };
  const base = planets[planetId]?.[controlId] || {
    enabled: true,
    frequency: 5,
    size: 5,
    richness: 5,
  };
  const updated: ControlUi = { ...base, ...patch };
  planets[planetId] = { ...(planets[planetId] || {}), [controlId]: updated };
  for (const [pid, ctrls] of Object.entries(planets)) {
    if (pid !== planetId && ctrls?.[controlId]) {
      planets[pid] = { ...ctrls, [controlId]: updated };
    }
  }
  return { ...ui, planets };
}

function defaultControl(): ControlUi {
  return { enabled: true, frequency: 5, size: 5, richness: 5 };
}

function getControl(
  ui: MapGenUiState,
  planetId: string,
  controlId: string,
): ControlUi {
  return ui.planets[planetId]?.[controlId] || defaultControl();
}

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

function MapGenAnimatedPicker({
  labelledBy,
  ariaLabel,
  value,
  options,
  onChange,
  disabled,
  wide = false,
  renderLabel,
}: {
  labelledBy?: string;
  ariaLabel?: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
  wide?: boolean;
  renderLabel?: (label: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const reduced = webEffectsReduced();
  const triggerId = useId();

  const selectedLabel = options.find((o) => o.value === value)?.label ?? value;
  const selectedTitle = stripFactorioRichText(selectedLabel) || selectedLabel;

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      const root = rootRef.current;
      if (!root || root.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  useEffect(() => {
    if (!disabled) return;
    setOpen(false);
  }, [disabled]);

  return (
    <div
      ref={rootRef}
      className={
        'create-save__gen-preset-picker' +
        (wide ? ' create-save__gen-preset-picker--wide' : '') +
        (open ? ' is-open' : '')
      }
    >
      <button
        type="button"
        id={triggerId}
        className="input create-save__gen-preset-trigger"
        title={selectedTitle}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={labelledBy ? `${labelledBy} ${triggerId}` : undefined}
        aria-label={
          labelledBy
            ? undefined
            : ariaLabel
              ? `${ariaLabel}: ${selectedTitle}`
              : selectedTitle
        }
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="create-save__gen-preset-trigger-text">
          {renderLabel ? renderLabel(selectedLabel) : selectedLabel}
        </span>
        <span
          className="create-save__gen-preset-trigger-chevron"
          aria-hidden="true"
        />
      </button>
      <AnimatePresence>
        {open ? (
          <motion.ul
            className="create-save__gen-preset-menu"
            role="listbox"
            aria-labelledby={labelledBy}
            aria-label={labelledBy ? undefined : ariaLabel}
            variants={reduced ? undefined : PRESET_MENU_LIST}
            initial={reduced ? false : 'hidden'}
            animate={reduced ? undefined : 'show'}
            exit={reduced ? undefined : 'exit'}
          >
            {options.map((option) => {
              const active = option.value === value;
              const optTitle =
                stripFactorioRichText(option.label) || option.label;
              return (
                <motion.li
                  key={option.value}
                  role="presentation"
                  variants={reduced ? undefined : PRESET_MENU_ITEM}
                  style={
                    reduced ? undefined : { transformOrigin: 'top center' }
                  }
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    title={optTitle}
                    className={
                      'create-save__gen-preset-option' +
                      (active ? ' is-active' : '')
                    }
                    onClick={() => {
                      onChange(option.value);
                      setOpen(false);
                    }}
                  >
                    {renderLabel ? renderLabel(option.label) : option.label}
                  </button>
                </motion.li>
              );
            })}
          </motion.ul>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

interface MapGenCustomPanelProps {
  cs: CreateSaveApi;
  canManagePresets?: boolean;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function MapGenCustomPanel({
  cs,
  canManagePresets = true,
  t,
}: MapGenCustomPanelProps) {
  const ui = cs.mapGenUi;
  const previewSizeLabelId = useId();
  const markCenterSwitchId = useId();
  const showGridSwitchId = useId();
  const showStartingAreaSwitchId = useId();
  const [genTab, setGenTab] = useState<MapGenTabId>('resources');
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
  const presetImportRef = useRef<HTMLInputElement>(null);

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
  const planets = cs.planets;

  const tabLabel = (id: MapGenTabId) => t(`map_gen_section_${id}`);

  const previewPlanetId = ui.previewPlanet || 'nauvis';
  const previewPlanetDef = planets.find((p) => p.previewId === previewPlanetId);
  const previewPlanetName = previewPlanetDef?.label || previewPlanetId;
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
                        viewport?.getMarkerExportOptions(
                          cs.downloadPreviewSize,
                        ) ?? {},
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
                          onClick={() =>
                            previewViewportRef.current?.fitToView()
                          }
                        >
                          <IconAspectRatio
                            size={18}
                            stroke={1.75}
                            aria-hidden
                          />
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
                    <p className="create-save__preview-error">
                      {cs.previewError}
                    </p>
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
                              disabled={
                                !cs.previewUrl || previewInteractionLocked
                              }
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
                            disabled={
                              !cs.previewUrl || previewInteractionLocked
                            }
                            onChange={(e) => setMarkerLabel(e.target.value)}
                          />
                        ) : (
                          <p className="create-save__preview-hint">
                            {annotationTool === 'pan'
                              ? t('map_gen_preview_controls_hint')
                              : t(
                                  `map_gen_preview_tool_hint_${annotationTool}`,
                                )}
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
                              (annotationColor === color.value
                                ? ' is-active'
                                : '')
                            }
                            style={{ backgroundColor: color.value }}
                            title={t(`map_gen_preview_color_${color.id}`)}
                            aria-label={t(`map_gen_preview_color_${color.id}`)}
                            aria-pressed={annotationColor === color.value}
                            disabled={
                              !cs.previewUrl || previewInteractionLocked
                            }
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
      </div>

      <ModalBackdrop
        open={cs.savePresetDialogOpen}
        onClose={cs.closeSavePresetDialog}
        id="mapGenSavePresetBackdrop"
        backdropClassName="fu-modal-backdrop--stacked"
        closeOnBackdropClick={false}
      >
        <div
          className="fu-modal modpack-form-dialog create-save__preset-save-dialog save-map-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mapGenSavePresetTitle"
        >
          <div className="mod-install-dialog__header">
            <div className="mod-install-dialog__header-main">
              <div
                className="mod-install-dialog__header-icon-wrap"
                aria-hidden="true"
              >
                <AppIcon name="save" size={18} />
              </div>
              <div className="mod-install-dialog__header-titles">
                <h2
                  className="mod-install-dialog__title"
                  id="mapGenSavePresetTitle"
                >
                  {t('map_gen_user_preset_save_title')}
                </h2>
              </div>
            </div>
          </div>

          <div className="fu-modal__body">
            <label
              className="modpack-form-dialog__field-card"
              htmlFor="mapGenSavePresetInput"
            >
              <span className="modpack-form-dialog__field-label">
                {t('map_gen_user_preset_name_label')}
              </span>
              <input
                id="mapGenSavePresetInput"
                type="text"
                className="input"
                maxLength={64}
                autoFocus
                value={cs.savePresetName}
                placeholder={t('map_gen_user_preset_name_placeholder')}
                onChange={(e) => cs.setSavePresetName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    cs.confirmSaveUserPreset();
                  }
                }}
              />
            </label>
            <p className="save-map-modal__error" aria-live="polite">
              {cs.savePresetError}
            </p>
          </div>

          <div className="fu-modal__footer modpack-form-dialog__footer">
            <CancelButton onClick={cs.closeSavePresetDialog} t={t} />
            <button
              type="button"
              className="btn btn--primary btn--with-icon"
              onClick={cs.confirmSaveUserPreset}
            >
              <AppIcon name="save" size={16} />
              {t('map_gen_user_preset_save_confirm')}
            </button>
          </div>
        </div>
      </ModalBackdrop>

      <ModalBackdrop
        open={cs.presetImportOpen}
        onClose={cs.closePresetImportDialog}
        id="mapGenPresetImportBackdrop"
        backdropClassName="fu-modal-backdrop--stacked"
        closeOnBackdropClick={false}
        closeOnEscape={!cs.presetImportBusy}
      >
        <div
          className="fu-modal modpack-import-dialog modpack-form-dialog create-save__preset-transfer-dialog save-map-modal save-map-modal--transfer"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mapGenPresetImportTitle"
        >
          <div className="mod-install-dialog__header">
            <div className="mod-install-dialog__header-main">
              <div
                className="mod-install-dialog__header-icon-wrap"
                aria-hidden="true"
              >
                <AppIcon name="upload" size={18} />
              </div>
              <div className="mod-install-dialog__header-titles">
                <h2
                  className="mod-install-dialog__title"
                  id="mapGenPresetImportTitle"
                >
                  {t('map_gen_preset_import_dialog_title')}
                </h2>
              </div>
            </div>
            <div className="mod-install-dialog__header-right">
              <span className="save-map-modal__badge">
                {cs.presetImportSelected.length} /{' '}
                {cs.presetImportCandidates.length}
              </span>
            </div>
          </div>

          <div className="fu-modal__body">
            <div className="save-map-modal__hint-card">
              <AppIcon
                name="info"
                size={16}
                className="save-map-modal__hint-icon"
              />
              <p className="save-map-modal__hint-text">
                {t('map_gen_preset_import_dialog_hint')}
              </p>
            </div>

            <ul className="save-map-modal__preset-list create-save__preset-transfer-list">
              {cs.presetImportCandidates.map((candidate, idx) => {
                const checked = cs.presetImportSelected.includes(candidate.key);
                return (
                  <li
                    key={candidate.key}
                    className={
                      'save-map-modal__preset-item' +
                      (checked ? ' is-selected' : '')
                    }
                  >
                    <FccSwitch
                      id={`mapGenPresetImport_${idx}`}
                      className="save-map-modal__preset-switch"
                      labelClassName="save-map-modal__preset-name"
                      checked={checked}
                      disabled={cs.presetImportBusy}
                      onChange={(val) =>
                        cs.togglePresetImportSelection(candidate.key, val)
                      }
                      label={candidate.name}
                    />
                    {candidate.exists ? (
                      <span className="save-map-modal__exists-badge">
                        {t('map_gen_preset_import_exists')}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>

            <p className="save-map-modal__error" aria-live="polite">
              {cs.presetImportError}
            </p>
          </div>

          <div className="fu-modal__footer modpack-form-dialog__footer">
            <CancelButton
              onClick={cs.closePresetImportDialog}
              t={t}
              disabled={cs.presetImportBusy}
            />
            <button
              type="button"
              className="btn btn--primary btn--with-icon"
              disabled={cs.presetImportBusy}
              onClick={() => void cs.confirmPresetImport()}
            >
              <AppIcon name="upload" size={16} />
              {t('map_gen_preset_import_confirm')}
            </button>
          </div>
        </div>
      </ModalBackdrop>

      <ModalBackdrop
        open={cs.presetExportOpen}
        onClose={cs.closePresetExportDialog}
        id="mapGenPresetExportBackdrop"
        backdropClassName="fu-modal-backdrop--stacked"
        closeOnBackdropClick={false}
      >
        <div
          className="fu-modal modpack-import-dialog modpack-form-dialog create-save__preset-transfer-dialog save-map-modal save-map-modal--transfer"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mapGenPresetExportTitle"
        >
          <div className="mod-install-dialog__header">
            <div className="mod-install-dialog__header-main">
              <div
                className="mod-install-dialog__header-icon-wrap"
                aria-hidden="true"
              >
                <AppIcon name="download" size={18} />
              </div>
              <div className="mod-install-dialog__header-titles">
                <h2
                  className="mod-install-dialog__title"
                  id="mapGenPresetExportTitle"
                >
                  {t('map_gen_preset_export_dialog_title')}
                </h2>
              </div>
            </div>
            <div className="mod-install-dialog__header-right">
              <span className="save-map-modal__badge">
                {cs.presetExportSelected.length} / {cs.userPresets.length}
              </span>
            </div>
          </div>

          <div className="fu-modal__body">
            <div className="save-map-modal__hint-card">
              <AppIcon
                name="info"
                size={16}
                className="save-map-modal__hint-icon"
              />
              <p className="save-map-modal__hint-text">
                {t('map_gen_preset_export_dialog_hint')}
              </p>
            </div>

            <ul className="save-map-modal__preset-list create-save__preset-transfer-list">
              {cs.userPresets.map((preset, idx) => {
                const checked = cs.presetExportSelected.includes(preset.id);
                return (
                  <li
                    key={preset.id}
                    className={
                      'save-map-modal__preset-item' +
                      (checked ? ' is-selected' : '')
                    }
                  >
                    <FccSwitch
                      id={`mapGenPresetExport_${idx}`}
                      className="save-map-modal__preset-switch"
                      labelClassName="save-map-modal__preset-name"
                      checked={checked}
                      onChange={(val) =>
                        cs.togglePresetExportSelection(preset.id, val)
                      }
                      label={preset.name}
                    />
                  </li>
                );
              })}
            </ul>

            <p className="save-map-modal__error" aria-live="polite">
              {cs.presetExportError}
            </p>
          </div>

          <div className="fu-modal__footer modpack-form-dialog__footer">
            <CancelButton onClick={cs.closePresetExportDialog} t={t} />
            <button
              type="button"
              className="btn btn--primary btn--with-icon"
              onClick={cs.confirmPresetExport}
            >
              <AppIcon name="download" size={16} />
              {t('map_gen_preset_export_confirm')}
            </button>
          </div>
        </div>
      </ModalBackdrop>
    </div>
  );
}

function PlanetBadge({
  planetId,
  planetDef,
}: {
  planetId: string;
  planetDef?: MapGenPlanetDef;
}) {
  const name = planetDef?.label || planetId;
  return (
    <span
      className={
        'create-save__planet-badge create-save__planet-badge--' + planetId
      }
      title={name}
    >
      <MapGenIcon
        src={planetDef?.iconUrl}
        alt=""
        size={28}
        fallbackText={name.slice(0, 1).toUpperCase()}
        className="create-save__planet-badge-icon"
      />
    </span>
  );
}

function PlanetBadges({
  planetIds,
  planets,
}: {
  planetIds: string[];
  planets: MapGenPlanetDef[];
}) {
  return (
    <span className="create-save__planet-badges">
      {planetIds.map((pid) => (
        <PlanetBadge
          key={pid}
          planetId={pid}
          planetDef={planets.find((p) => p.id === pid)}
        />
      ))}
    </span>
  );
}

function AutoplaceControlCell({
  control,
  checked,
  onToggle,
  children,
}: {
  control: MapGenControlDef;
  checked: boolean;
  onToggle: (enabled: boolean) => void;
  children: ReactNode;
}) {
  if (control.canBeDisabled === false) {
    return (
      <span className="create-save__resource-name create-save__resource-name--static">
        {children}
      </span>
    );
  }
  return (
    <label className="create-save__resource-name">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onToggle(e.target.checked)}
      />
      {children}
    </label>
  );
}

function ResourceLabel({
  iconUrl,
  name,
  description,
}: {
  iconUrl?: string;
  name: string;
  description?: string;
}) {
  return (
    <>
      {iconUrl ? (
        <MapGenIcon
          src={iconUrl}
          alt=""
          size={32}
          className="create-save__resource-icon"
        />
      ) : null}
      <span title={description}>{name}</span>
      <SettingHint text={description} />
    </>
  );
}

function ResourcesTab({
  cs,
  t,
  planets,
}: {
  cs: CreateSaveApi;
  t: (key: string) => string;
  planets: MapGenPlanetDef[];
}) {
  const rows = controlRows('resource', planets);
  const ui = cs.mapGenUi;

  return (
    <div className="create-save__table-wrap">
      <table className="create-save__gen-table">
        <thead>
          <tr>
            <th className="create-save__th-resource" scope="col" />
            <th className="create-save__th-planet">
              {t('map_gen_col_appears_on')}
            </th>
            <th>{t('map_gen_freq')}</th>
            <th>{t('map_gen_size')}</th>
            <th>{t('map_gen_richness')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ planetId, planetIds, control }) => {
            const ctrl = getControl(ui, planetId, control.id);
            const name = control.label || control.id;
            return (
              <tr key={`${planetId}-${control.id}`}>
                <td className="create-save__td-resource">
                  <AutoplaceControlCell
                    control={control}
                    checked={ctrl.enabled}
                    onToggle={(enabled) =>
                      cs.setMapGenUi((p) =>
                        updateControl(p, planetId, control.id, { enabled }),
                      )
                    }
                  >
                    <ResourceLabel
                      iconUrl={control.iconUrl}
                      name={name}
                      description={control.description}
                    />
                  </AutoplaceControlCell>
                </td>
                <td className="create-save__td-planet">
                  <PlanetBadges planetIds={planetIds} planets={planets} />
                </td>
                <td className="create-save__td-slider">
                  <GenSlider
                    compact
                    kind="autoplace"
                    autoplaceField="frequency"
                    label={t('map_gen_freq')}
                    value={ctrl.frequency}
                    disabled={!ctrl.enabled}
                    onChange={(v) =>
                      cs.setMapGenUi((p) =>
                        updateControl(p, planetId, control.id, {
                          frequency: v,
                        }),
                      )
                    }
                  />
                </td>
                <td className="create-save__td-slider">
                  <GenSlider
                    compact
                    kind="autoplace"
                    autoplaceField="size"
                    label={t('map_gen_size')}
                    value={ctrl.size}
                    disabled={!ctrl.enabled}
                    onChange={(v) =>
                      cs.setMapGenUi((p) =>
                        updateControl(p, planetId, control.id, { size: v }),
                      )
                    }
                  />
                </td>
                <td className="create-save__td-slider">
                  {control.richness ? (
                    <GenSlider
                      compact
                      kind="autoplace"
                      autoplaceField="size"
                      label={t('map_gen_richness')}
                      value={ctrl.richness}
                      disabled={!ctrl.enabled}
                      onChange={(v) =>
                        cs.setMapGenUi((p) =>
                          updateControl(p, planetId, control.id, {
                            richness: v,
                          }),
                        )
                      }
                    />
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function AutoplaceTable({
  rows,
  planets,
  ui,
  cs,
  t,
  sizeColumnLabel,
  terrainFeature = false,
}: {
  rows: ReturnType<typeof controlRows>;
  planets: MapGenPlanetDef[];
  ui: MapGenUiState;
  cs: CreateSaveApi;
  t: (key: string) => string;
  sizeColumnLabel: string;
  terrainFeature?: boolean;
}) {
  if (!rows.length) return null;
  return (
    <div className="create-save__table-wrap">
      <table className="create-save__gen-table">
        <thead>
          <tr>
            <th className="create-save__th-resource" scope="col" />
            <th className="create-save__th-planet">
              {t('map_gen_col_appears_on')}
            </th>
            <th>{t('map_gen_freq')}</th>
            <th>{sizeColumnLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ planetId, planetIds, control }) => {
            const ctrl = getControl(ui, planetId, control.id);
            const name = control.label || control.id;
            return (
              <tr key={`${planetId}-${control.id}`}>
                <td className="create-save__td-resource">
                  <AutoplaceControlCell
                    control={control}
                    checked={ctrl.enabled}
                    onToggle={(enabled) =>
                      cs.setMapGenUi((p) =>
                        updateControl(p, planetId, control.id, { enabled }),
                      )
                    }
                  >
                    <ResourceLabel
                      name={name}
                      description={control.description}
                    />
                  </AutoplaceControlCell>
                </td>
                <td className="create-save__td-planet">
                  <PlanetBadges planetIds={planetIds} planets={planets} />
                </td>
                <td className="create-save__td-slider">
                  <GenSlider
                    compact
                    kind="autoplace"
                    autoplaceField="frequency"
                    terrainFeature={terrainFeature}
                    label={t('map_gen_freq')}
                    value={ctrl.frequency}
                    disabled={!ctrl.enabled}
                    onChange={(v) =>
                      cs.setMapGenUi((p) =>
                        updateControl(p, planetId, control.id, {
                          frequency: v,
                        }),
                      )
                    }
                  />
                </td>
                <td className="create-save__td-slider">
                  <GenSlider
                    compact
                    kind="autoplace"
                    autoplaceField="size"
                    terrainFeature={terrainFeature}
                    label={sizeColumnLabel}
                    value={ctrl.size}
                    disabled={!ctrl.enabled}
                    onChange={(v) =>
                      cs.setMapGenUi((p) =>
                        updateControl(p, planetId, control.id, { size: v }),
                      )
                    }
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function NauvisPropertyTable({
  cs,
  t,
  ui,
  planets,
  guiDescriptions,
}: {
  cs: CreateSaveApi;
  t: (key: string) => string;
  ui: MapGenUiState;
  planets: MapGenPlanetDef[];
  guiDescriptions: Record<string, string>;
}) {
  const rows = [
    {
      id: 'moisture',
      name: t('map_gen_moisture'),
      description: guiDescriptions['moisture'],
      scale: ui.moistureScale,
      value: ui.moistureBias,
      onScale: (v: number) =>
        cs.setMapGenUi((p) => ({ ...p, moistureScale: v })),
      onValue: (v: number) =>
        cs.setMapGenUi((p) => ({ ...p, moistureBias: v })),
    },
    {
      id: 'terrain_type',
      name: t('map_gen_terrain_type'),
      description: guiDescriptions['aux'],
      scale: ui.auxScale,
      value: ui.auxBias,
      onScale: (v: number) => cs.setMapGenUi((p) => ({ ...p, auxScale: v })),
      onValue: (v: number) => cs.setMapGenUi((p) => ({ ...p, auxBias: v })),
    },
  ];

  return (
    <div className="create-save__table-wrap">
      <table className="create-save__gen-table">
        <thead>
          <tr>
            <th className="create-save__th-resource" scope="col" />
            <th className="create-save__th-planet">
              {t('map_gen_col_appears_on')}
            </th>
            <th>{t('map_gen_col_scale')}</th>
            <th>{t('map_gen_col_value')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="create-save__td-resource">
                <span title={row.description}>{row.name}</span>
                <SettingHint text={row.description} />
              </td>
              <td className="create-save__td-planet">
                <PlanetBadge
                  planetId="nauvis"
                  planetDef={planets.find((p) => p.id === 'nauvis')}
                />
              </td>
              <td className="create-save__td-slider">
                <GenSlider
                  compact
                  kind="autoplace"
                  autoplaceField="frequency"
                  terrainFeature
                  label={t('map_gen_col_scale')}
                  value={row.scale}
                  onChange={row.onScale}
                />
              </td>
              <td className="create-save__td-slider">
                <GenSlider
                  compact
                  kind="bias"
                  label={t('map_gen_col_value')}
                  value={row.value}
                  onChange={row.onValue}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TerrainTab({
  cs,
  t,
  planets,
  locked,
  guiDescriptions,
}: {
  cs: CreateSaveApi;
  t: (key: string) => string;
  planets: MapGenPlanetDef[];
  locked: boolean;
  guiDescriptions: Record<string, string>;
}) {
  const ui = cs.mapGenUi;
  const mapTypeLabelId = useId();
  const featureRows = controlRows(['terrain', 'special'], planets);
  const cliffRows = controlRows('cliff', planets);

  const setMapType = (mapType: MapGenMapType) => {
    cs.setMapGenUi((p) => applyMapTypeToUi(p, mapType));
  };

  return (
    <div className="create-save__gen-sections">
      <section className="create-save__gen-section create-save__map-type-row">
        <div className="modpack-import-dialog__field create-save__map-type-field">
          <span id={mapTypeLabelId}>{t('map_gen_map_type_label')}</span>
          <MapGenAnimatedPicker
            labelledBy={mapTypeLabelId}
            value={ui.mapType}
            disabled={locked}
            options={MAP_GEN_MAP_TYPES.map((id) => ({
              value: id,
              label: t(`map_gen_map_type_${id}`),
            }))}
            onChange={(v) => setMapType(v as MapGenMapType)}
          />
        </div>
      </section>

      {featureRows.length > 0 && (
        <section className="create-save__gen-section create-save__gen-section--divider">
          <AutoplaceTable
            rows={featureRows}
            planets={planets}
            ui={ui}
            cs={cs}
            t={t}
            sizeColumnLabel={t('map_gen_size')}
            terrainFeature
          />
        </section>
      )}

      {cliffRows.length > 0 && (
        <section className="create-save__gen-section create-save__gen-section--divider">
          <AutoplaceTable
            rows={cliffRows}
            planets={planets}
            ui={ui}
            cs={cs}
            t={t}
            sizeColumnLabel={t('map_gen_col_continuity')}
            terrainFeature={false}
          />
        </section>
      )}

      <section className="create-save__gen-section create-save__gen-section--divider">
        <NauvisPropertyTable
          cs={cs}
          t={t}
          ui={ui}
          planets={planets}
          guiDescriptions={guiDescriptions}
        />
      </section>
    </div>
  );
}

function EnemyTab({
  cs,
  t,
  planets,
  guiDescriptions,
}: {
  cs: CreateSaveApi;
  t: (key: string) => string;
  planets: MapGenPlanetDef[];
  guiDescriptions: Record<string, string>;
}) {
  const ui = cs.mapGenUi;
  const enemyRows = controlRows('enemy', planets);

  return (
    <div className="create-save__gen-sections">
      {enemyRows.length > 0 && (
        <section className="create-save__gen-section">
          <div className="create-save__table-wrap">
            <table className="create-save__gen-table">
              <thead>
                <tr>
                  <th className="create-save__th-resource" scope="col" />
                  <th className="create-save__th-planet">
                    {t('map_gen_col_appears_on')}
                  </th>
                  <th>{t('map_gen_freq')}</th>
                  <th>{t('map_gen_size')}</th>
                </tr>
              </thead>
              <tbody>
                {enemyRows.map(({ planetId, planetIds, control }) => {
                  const ctrl = getControl(ui, planetId, control.id);
                  const name = control.label || control.id;
                  return (
                    <tr key={`${planetId}-${control.id}`}>
                      <td className="create-save__td-resource">
                        <AutoplaceControlCell
                          control={control}
                          checked={ctrl.enabled}
                          onToggle={(enabled) =>
                            cs.setMapGenUi((p) =>
                              updateControl(p, planetId, control.id, {
                                enabled,
                              }),
                            )
                          }
                        >
                          <ResourceLabel
                            name={name}
                            description={control.description}
                          />
                        </AutoplaceControlCell>
                      </td>
                      <td className="create-save__td-planet">
                        <PlanetBadges planetIds={planetIds} planets={planets} />
                      </td>
                      <td className="create-save__td-slider">
                        <GenSlider
                          compact
                          kind="autoplace"
                          autoplaceField="frequency"
                          label={t('map_gen_freq')}
                          value={ctrl.frequency}
                          disabled={!ctrl.enabled}
                          onChange={(v) =>
                            cs.setMapGenUi((p) =>
                              updateControl(p, planetId, control.id, {
                                frequency: v,
                              }),
                            )
                          }
                        />
                      </td>
                      <td className="create-save__td-slider">
                        <GenSlider
                          compact
                          kind="autoplace"
                          autoplaceField="size"
                          label={t('map_gen_size')}
                          value={ctrl.size}
                          disabled={!ctrl.enabled}
                          onChange={(v) =>
                            cs.setMapGenUi((p) =>
                              updateControl(p, planetId, control.id, {
                                size: v,
                              }),
                            )
                          }
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="create-save__gen-section create-save__gen-section--divider">
        <label
          className="modpack-import-dialog__option"
          title={guiDescriptions['no-enemies-mode']}
        >
          <input
            type="checkbox"
            checked={ui.noEnemiesMode}
            onChange={(e) =>
              cs.setMapGenUi((p) => ({ ...p, noEnemiesMode: e.target.checked }))
            }
          />
          <span>{t('map_gen_no_enemies')}</span>
          <SettingHint text={guiDescriptions['no-enemies-mode']} />
        </label>
        <label
          className="modpack-import-dialog__option"
          title={guiDescriptions['peaceful-mode']}
        >
          <input
            type="checkbox"
            checked={ui.peacefulMode}
            onChange={(e) =>
              cs.setMapGenUi((p) => ({ ...p, peacefulMode: e.target.checked }))
            }
          />
          <span>{t('map_gen_peaceful')}</span>
          <SettingHint text={guiDescriptions['peaceful-mode']} />
        </label>
        <GenSlider
          kind="autoplace"
          label={t('map_gen_starting_area')}
          hint={guiDescriptions['starting-area-size']}
          value={ui.startingArea}
          onChange={(v) => cs.setMapGenUi((p) => ({ ...p, startingArea: v }))}
        />
      </section>

      <section className="create-save__gen-section create-save__gen-section--divider">
        <ExpansionSection
          ui={ui}
          setUi={cs.setMapGenUi}
          t={t}
          guiDescriptions={guiDescriptions}
        />
      </section>

      <section className="create-save__gen-section create-save__gen-section--divider">
        <EvolutionSection
          ui={ui}
          setUi={cs.setMapGenUi}
          t={t}
          guiDescriptions={guiDescriptions}
        />
      </section>
    </div>
  );
}

function AdvancedTab({
  cs,
  t,
  spaceAge,
  guiDescriptions,
}: {
  cs: CreateSaveApi;
  t: (key: string) => string;
  spaceAge: boolean;
  guiDescriptions: Record<string, string>;
}) {
  const ui = cs.mapGenUi;
  return (
    <div className="create-save__gen-sections">
      <section className="create-save__gen-section">
        <h4 className="create-save__gen-section-title">
          {t('map_gen_section_map')}
        </h4>
        <div className="create-save__row-2">
          <label className="modpack-import-dialog__field">
            <span>{t('map_gen_map_width')}</span>
            <input
              type="number"
              className="input"
              min={0}
              value={ui.mapWidth || ''}
              placeholder={t('map_gen_unlimited')}
              onChange={(e) =>
                cs.setMapGenUi((p) => ({
                  ...p,
                  mapWidth: Math.max(0, Number(e.target.value) || 0),
                }))
              }
            />
          </label>
          <label className="modpack-import-dialog__field">
            <span>{t('map_gen_map_height')}</span>
            <input
              type="number"
              className="input"
              min={0}
              value={ui.mapHeight || ''}
              placeholder={t('map_gen_unlimited')}
              onChange={(e) =>
                cs.setMapGenUi((p) => ({
                  ...p,
                  mapHeight: Math.max(0, Number(e.target.value) || 0),
                }))
              }
            />
          </label>
        </div>
      </section>

      <section className="create-save__gen-section create-save__gen-section--divider">
        <h4 className="create-save__gen-section-title">
          {t('map_gen_section_technology')}
        </h4>
        <div className="create-save__numeric-row create-save__numeric-row--value-only">
          <span className="create-save__slider-label">
            {t('map_gen_tech_price_multiplier')}
          </span>
          <div className="create-save__numeric-input-wrap">
            <input
              type="number"
              className="input create-save__numeric-input"
              min={0.01}
              max={1000}
              step={0.01}
              value={ui.technologyPriceMultiplier}
              onChange={(e) =>
                cs.setMapGenUi((p) => ({
                  ...p,
                  technologyPriceMultiplier: Number(e.target.value) || 1,
                }))
              }
            />
          </div>
        </div>
      </section>

      <section className="create-save__gen-section create-save__gen-section--divider">
        <PollutionSection
          ui={ui}
          setUi={cs.setMapGenUi}
          t={t}
          guiDescriptions={guiDescriptions}
        />
      </section>

      {spaceAge && (
        <section className="create-save__gen-section create-save__gen-section--divider">
          <h4 className="create-save__gen-section-title">
            {t('map_gen_section_asteroids')}
          </h4>
          <GenMapGenPercentSteps
            label={t('map_gen_asteroids_spawning_rate')}
            hint={guiDescriptions['asteroids-spawning-rate']}
            value={ui.asteroidsSpawningRatePercent}
            variant="asteroid"
            onChange={(v) =>
              cs.setMapGenUi((p) => ({ ...p, asteroidsSpawningRatePercent: v }))
            }
          />
        </section>
      )}

      <section className="create-save__gen-section create-save__gen-section--divider">
        <h4 className="create-save__gen-section-title">
          {t('map_gen_section_spoiling')}
        </h4>
        <GenMapGenPercentSteps
          label={t('map_gen_spoiling_rate')}
          hint={guiDescriptions['spoiling-rate']}
          value={ui.spoilingRatePercent}
          variant="autoplace"
          onChange={(v) =>
            cs.setMapGenUi((p) => ({ ...p, spoilingRatePercent: v }))
          }
        />
      </section>
    </div>
  );
}

function PollutionSection({
  ui,
  setUi,
  t,
  guiDescriptions,
}: {
  ui: MapGenUiState;
  setUi: CreateSaveApi['setMapGenUi'];
  t: (key: string) => string;
  guiDescriptions: Record<string, string>;
}) {
  const p = ui.pollution;
  return (
    <>
      <label
        className="modpack-import-dialog__option"
        title={guiDescriptions['pollution']}
      >
        <input
          type="checkbox"
          checked={p.enabled}
          onChange={(e) =>
            setUi((s) => ({
              ...s,
              pollution: { ...s.pollution, enabled: e.target.checked },
            }))
          }
        />
        <span>{t('map_gen_section_pollution')}</span>
        <SettingHint text={guiDescriptions['pollution']} />
      </label>
      <GenPercentRow
        label={t('map_gen_pollution_absorption')}
        hint={guiDescriptions['pollution-absorption-modifier']}
        value={p.absorptionModifierPercent}
        spec={POLLUTION_FIELD_SPECS.absorptionModifierPercent}
        disabled={!p.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            pollution: { ...s.pollution, absorptionModifierPercent: v },
          }))
        }
      />
      <GenPercentRow
        label={t('map_gen_pollution_attack_cost')}
        hint={guiDescriptions['enemy-attack-pollution-consumption-modifier']}
        value={p.attackCostModifierPercent}
        spec={POLLUTION_FIELD_SPECS.attackCostModifierPercent}
        disabled={!p.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            pollution: { ...s.pollution, attackCostModifierPercent: v },
          }))
        }
      />
      <GenNumericRow
        label={t('map_gen_pollution_tree_damage')}
        hint={guiDescriptions['minimum-pollution-to-damage-trees']}
        value={p.minPollutionToDamageTrees}
        spec={POLLUTION_FIELD_SPECS.minPollutionToDamageTrees}
        disabled={!p.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            pollution: { ...s.pollution, minPollutionToDamageTrees: v },
          }))
        }
      />
      <GenNumericRow
        label={t('map_gen_pollution_tree_restore')}
        hint={guiDescriptions['pollution-absorbed-per-tree-damaged']}
        value={p.pollutionAbsorbedPerTree}
        spec={POLLUTION_FIELD_SPECS.pollutionAbsorbedPerTree}
        disabled={!p.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            pollution: { ...s.pollution, pollutionAbsorbedPerTree: v },
          }))
        }
      />
      <GenPercentRow
        label={t('map_gen_pollution_diffusion')}
        hint={guiDescriptions['pollution-diffusion-ratio']}
        value={p.diffusionRatioPercent}
        spec={POLLUTION_FIELD_SPECS.diffusionRatioPercent}
        disabled={!p.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            pollution: { ...s.pollution, diffusionRatioPercent: v },
          }))
        }
      />
    </>
  );
}

function EvolutionSection({
  ui,
  setUi,
  t,
  guiDescriptions,
}: {
  ui: MapGenUiState;
  setUi: CreateSaveApi['setMapGenUi'];
  t: (key: string) => string;
  guiDescriptions: Record<string, string>;
}) {
  const ev = ui.enemyEvolution;
  return (
    <>
      <label
        className="modpack-import-dialog__option"
        title={guiDescriptions['evolution']}
      >
        <input
          type="checkbox"
          checked={ev.enabled}
          onChange={(e) =>
            setUi((s) => ({
              ...s,
              enemyEvolution: {
                ...s.enemyEvolution,
                enabled: e.target.checked,
              },
            }))
          }
        />
        <span>{t('map_gen_evolution_enabled')}</span>
        <SettingHint text={guiDescriptions['evolution']} />
      </label>
      <GenNumericRow
        label={t('map_gen_evolution_time')}
        hint={guiDescriptions['evolution-time-factor']}
        value={ev.timeFactor}
        spec={EVOLUTION_FIELD_SPECS.timeFactor}
        disabled={!ev.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            enemyEvolution: { ...s.enemyEvolution, timeFactor: v },
          }))
        }
      />
      <GenNumericRow
        label={t('map_gen_evolution_destroy')}
        hint={guiDescriptions['evolution-destroy-factor']}
        value={ev.destroyFactor}
        spec={EVOLUTION_FIELD_SPECS.destroyFactor}
        disabled={!ev.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            enemyEvolution: { ...s.enemyEvolution, destroyFactor: v },
          }))
        }
      />
      <GenNumericRow
        label={t('map_gen_evolution_pollution')}
        hint={guiDescriptions['evolution-pollution-factor']}
        value={ev.pollutionFactor}
        spec={EVOLUTION_FIELD_SPECS.pollutionFactor}
        disabled={!ev.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            enemyEvolution: { ...s.enemyEvolution, pollutionFactor: v },
          }))
        }
      />
    </>
  );
}

function ExpansionSection({
  ui,
  setUi,
  t,
  guiDescriptions,
}: {
  ui: MapGenUiState;
  setUi: CreateSaveApi['setMapGenUi'];
  t: (key: string) => string;
  guiDescriptions: Record<string, string>;
}) {
  const ex = ui.enemyExpansion;
  return (
    <>
      <label
        className="modpack-import-dialog__option"
        title={guiDescriptions['enemy-expansion-group-tile']}
      >
        <input
          type="checkbox"
          checked={ex.enabled}
          onChange={(e) =>
            setUi((s) => ({
              ...s,
              enemyExpansion: {
                ...s.enemyExpansion,
                enabled: e.target.checked,
              },
            }))
          }
        />
        <span>{t('map_gen_expansion_enabled')}</span>
        <SettingHint text={guiDescriptions['enemy-expansion-group-tile']} />
      </label>
      <GenNumericRow
        label={t('map_gen_expansion_distance')}
        hint={guiDescriptions['enemy-expansion-maximum-expansion-distance']}
        value={ex.maxExpansionDistance}
        spec={EXPANSION_FIELD_SPECS.maxExpansionDistance}
        disabled={!ex.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            enemyExpansion: { ...s.enemyExpansion, maxExpansionDistance: v },
          }))
        }
      />
      <GenNumericRow
        label={t('map_gen_expansion_group_min')}
        hint={guiDescriptions['enemy-expansion-evolution-group-size-factor']}
        value={ex.settlerGroupMin}
        spec={EXPANSION_FIELD_SPECS.settlerGroupMin}
        disabled={!ex.enabled}
        onChange={(v) =>
          setUi((s) => {
            const groups = normalizeSettlerGroupSizes(
              v,
              s.enemyExpansion.settlerGroupMax,
            );
            return { ...s, enemyExpansion: { ...s.enemyExpansion, ...groups } };
          })
        }
      />
      <GenNumericRow
        label={t('map_gen_expansion_group_max')}
        hint={guiDescriptions['enemy-expansion-evolution-group-size-factor']}
        value={ex.settlerGroupMax}
        spec={EXPANSION_FIELD_SPECS.settlerGroupMax}
        disabled={!ex.enabled}
        onChange={(v) =>
          setUi((s) => {
            const groups = normalizeSettlerGroupSizes(
              s.enemyExpansion.settlerGroupMin,
              v,
            );
            return { ...s, enemyExpansion: { ...s.enemyExpansion, ...groups } };
          })
        }
      />
      <GenNumericRow
        label={t('map_gen_expansion_cooldown_min')}
        hint={guiDescriptions['enemy-expansion-minimum-expansion-cooldown']}
        value={ex.minCooldownMinutes}
        spec={EXPANSION_FIELD_SPECS.minCooldownMinutes}
        unit={t('map_gen_minutes_abbr')}
        disabled={!ex.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            enemyExpansion: { ...s.enemyExpansion, minCooldownMinutes: v },
          }))
        }
      />
      <GenNumericRow
        label={t('map_gen_expansion_cooldown_max')}
        hint={guiDescriptions['enemy-expansion-maximum-expansion-cooldown']}
        value={ex.maxCooldownMinutes}
        spec={EXPANSION_FIELD_SPECS.maxCooldownMinutes}
        unit={t('map_gen_minutes_abbr')}
        disabled={!ex.enabled}
        onChange={(v) =>
          setUi((s) => ({
            ...s,
            enemyExpansion: { ...s.enemyExpansion, maxCooldownMinutes: v },
          }))
        }
      />
    </>
  );
}
