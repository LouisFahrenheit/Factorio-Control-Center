/**
 * Map generator baseline constants aligned with Factorio map-settings.example.json / map-gen-settings.example.json.
 */
import {
  ASTEROIDS_DEFAULTS,
  EVOLUTION_DEFAULTS,
  EXPANSION_DEFAULTS,
  POLLUTION_DEFAULTS,
  SPOILING_DEFAULTS,
} from './mapSettingsNumeric';
import { multiplierToSlider } from './sliderScale';

/** Factorio default terrain/water/starting_area multipliers (map-gen-settings). */
export const TERRAIN_DEFAULT_MULT = 0.5;
export const STARTING_AREA_DEFAULT_MULT = 1;

export function terrainSliderFromMultiplier(
  mult: number,
  baseline: number = TERRAIN_DEFAULT_MULT,
): number {
  return multiplierToSlider(mult, baseline);
}

/** Re-export defaults for tests / UI labels. */
export const MAP_GEN_DEFAULTS = {
  pollution: POLLUTION_DEFAULTS,
  evolution: EVOLUTION_DEFAULTS,
  expansion: EXPANSION_DEFAULTS,
  asteroids: ASTEROIDS_DEFAULTS,
  spoiling: SPOILING_DEFAULTS,
  terrainMult: TERRAIN_DEFAULT_MULT,
  startingAreaMult: STARTING_AREA_DEFAULT_MULT,
} as const;
