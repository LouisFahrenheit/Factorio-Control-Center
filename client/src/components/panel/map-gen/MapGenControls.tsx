import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  AnimatePresence,
  motion,
  type Transition,
  type Variants,
} from 'motion/react';
import { IconInfoCircle } from '@tabler/icons-react';
import { stripFactorioRichText } from '../../../lib/factorioRichText';
import type {
  MapGenControlDef,
  MapGenPlanetDef,
} from '../../../lib/mapGen/catalog';
import {
  type NumericFieldSpec,
  clampNumeric,
  sliderIndexForValue,
  valueForSliderIndex,
} from '../../../lib/mapGen/mapSettingsNumeric';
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
} from '../../../lib/mapGen/sliderScale';
import { FCC_EASE_OUT } from '../../../lib/motionPresets';
import { webEffectsReduced } from '../../../theme/webEffects';
import { MapGenIcon } from '../MapGenIcon';

export type MapGenTranslateFn = (
  key: string,
  ...args: (string | number)[]
) => string;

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

export function SettingHint({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <span className="create-save__setting-hint" title={text} aria-label={text}>
      <IconInfoCircle size={13} stroke={1.75} aria-hidden />
    </span>
  );
}

export type GenSliderKind = 'autoplace' | 'asteroid' | 'bias';

export function GenSlider({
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
export function GenMapGenPercentSteps({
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

export function GenPercentRow({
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

export function GenNumericRow({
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

export function MapGenAnimatedPicker({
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

export function PlanetBadge({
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

export function PlanetBadges({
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

export function AutoplaceControlCell({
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

export function ResourceLabel({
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
