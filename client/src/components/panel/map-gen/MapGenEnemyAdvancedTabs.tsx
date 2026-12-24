import { memo } from 'react';
import type { CreateSaveApi } from '../../../hooks/useCreateSave';
import { controlRows, type MapGenPlanetDef } from '../../../lib/mapGen/catalog';
import {
  EVOLUTION_FIELD_SPECS,
  EXPANSION_FIELD_SPECS,
  POLLUTION_FIELD_SPECS,
  normalizeSettlerGroupSizes,
} from '../../../lib/mapGen/mapSettingsNumeric';
import type { MapGenUiState } from '../../../lib/mapGen/types';
import {
  AutoplaceControlCell,
  GenMapGenPercentSteps,
  GenNumericRow,
  GenPercentRow,
  GenSlider,
  PlanetBadges,
  ResourceLabel,
  SettingHint,
} from './MapGenControls';
import { getControl, updateControl } from './mapGenControlStateUtils';

export const EnemyTab = memo(function EnemyTab({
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
});

export const AdvancedTab = memo(function AdvancedTab({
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
});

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
