import { memo, useId } from 'react';
import type { CreateSaveApi } from '../../../hooks/useCreateSave';
import { controlRows, type MapGenPlanetDef } from '../../../lib/mapGen/catalog';
import { applyMapTypeToUi } from '../../../lib/mapGen/buildSettings';
import {
  MAP_GEN_MAP_TYPES,
  type MapGenMapType,
  type MapGenUiState,
} from '../../../lib/mapGen/types';
import {
  AutoplaceControlCell,
  GenSlider,
  MapGenAnimatedPicker,
  PlanetBadge,
  PlanetBadges,
  ResourceLabel,
  SettingHint,
} from './MapGenControls';
import { getControl, updateControl } from './mapGenControlStateUtils';

export const ResourcesTab = memo(function ResourcesTab({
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
});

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

export const TerrainTab = memo(function TerrainTab({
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
});
