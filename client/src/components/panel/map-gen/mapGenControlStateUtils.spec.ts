import { describe, expect, it } from 'vitest';
import type { MapGenUiState } from '../../../lib/mapGen/types';
import {
  defaultControl,
  getControl,
  updateControl,
} from './mapGenControlStateUtils';

function createBaseUiState(): MapGenUiState {
  return {
    preset: 'default',
    seed: '',
    previewPlanet: 'nauvis',
    mapType: 'nauvis',
    terrainSegmentation: 5,
    water: 5,
    startingArea: 5,
    moistureScale: 5,
    moistureBias: 10,
    auxScale: 5,
    auxBias: 10,
    mapWidth: 0,
    mapHeight: 0,
    peacefulMode: false,
    noEnemiesMode: false,
    technologyPriceMultiplier: 1,
    asteroidsSpawningRatePercent: 100,
    spoilingRatePercent: 100,
    pollution: {
      enabled: true,
      absorptionModifierPercent: 100,
      attackCostModifierPercent: 100,
      minPollutionToDamageTrees: 60,
      pollutionAbsorbedPerTree: 10,
      diffusionRatioPercent: 2,
    },
    enemyEvolution: {
      enabled: true,
      timeFactor: 40,
      destroyFactor: 200,
      pollutionFactor: 9,
    },
    enemyExpansion: {
      enabled: true,
      maxExpansionDistance: 7,
      settlerGroupMin: 5,
      settlerGroupMax: 20,
      minCooldownMinutes: 4,
      maxCooldownMinutes: 60,
    },
    planets: {
      nauvis: {
        coal: { enabled: true, frequency: 5, size: 5, richness: 5 },
        stone: { enabled: true, frequency: 4, size: 4, richness: 4 },
      },
      vulcanus: {
        coal: { enabled: true, frequency: 5, size: 5, richness: 5 },
        calcite: { enabled: true, frequency: 3, size: 3, richness: 3 },
      },
    },
  };
}

describe('mapGenControlStateUtils', () => {
  it('returns default control values', () => {
    expect(defaultControl()).toEqual({
      enabled: true,
      frequency: 5,
      size: 5,
      richness: 5,
    });
  });

  it('reads existing controls and falls back to defaults for missing entries', () => {
    const ui = createBaseUiState();
    expect(getControl(ui, 'nauvis', 'stone')).toEqual({
      enabled: true,
      frequency: 4,
      size: 4,
      richness: 4,
    });
    expect(getControl(ui, 'nauvis', 'uranium-ore')).toEqual(defaultControl());
    expect(getControl(ui, 'gleba', 'gleba_stone')).toEqual(defaultControl());
  });

  it('updates matching controls across planets without mutating input state', () => {
    const ui = createBaseUiState();
    const next = updateControl(ui, 'nauvis', 'coal', {
      frequency: 8,
      richness: 9,
    });

    expect(next).not.toBe(ui);
    expect(next.planets.nauvis?.coal).toEqual({
      enabled: true,
      frequency: 8,
      size: 5,
      richness: 9,
    });
    expect(next.planets.vulcanus?.coal).toEqual({
      enabled: true,
      frequency: 8,
      size: 5,
      richness: 9,
    });
    expect(next.planets.nauvis?.stone).toEqual({
      enabled: true,
      frequency: 4,
      size: 4,
      richness: 4,
    });
    expect(next.planets.vulcanus?.calcite).toEqual({
      enabled: true,
      frequency: 3,
      size: 3,
      richness: 3,
    });
    expect(ui.planets.nauvis?.coal?.frequency).toBe(5);
    expect(ui.planets.vulcanus?.coal?.frequency).toBe(5);
  });

  it('initializes missing planet/control entries from defaults during update', () => {
    const ui = createBaseUiState();
    const next = updateControl(ui, 'gleba', 'gleba_stone', { enabled: false });

    expect(next.planets.gleba?.gleba_stone).toEqual({
      enabled: false,
      frequency: 5,
      size: 5,
      richness: 5,
    });
    expect(ui.planets.gleba).toBeUndefined();
  });
});
