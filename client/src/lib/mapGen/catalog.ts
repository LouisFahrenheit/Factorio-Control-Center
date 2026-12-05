/** Dynamic Factorio map generation schema types (loaded from /api/server/map-gen/schema). */
export type MapGenControlDef = {
  id: string;
  richness: boolean;
  category: 'resource' | 'terrain' | 'enemy' | 'cliff' | 'special';
  canBeDisabled?: boolean;
  label?: string;
  description?: string;
  iconUrl?: string;
};

export type MapGenPlanetDef = {
  id: string;
  previewId: string;
  spaceAge: boolean;
  controls: MapGenControlDef[];
  label?: string;
  iconUrl?: string;
};

export type MapGenPresetDef = {
  id: string;
  label?: string;
  description?: string;
  basic_settings?: Record<string, unknown>;
  advanced_settings?: Record<string, unknown>;
};

export type MapGenTabId = 'resources' | 'terrain' | 'enemy' | 'advanced';

export type MapGenControlRow = {
  planetId: string;
  planetIds: string[];
  planet: MapGenPlanetDef;
  control: MapGenControlDef;
};

export function controlRows(
  category: MapGenControlDef['category'] | MapGenControlDef['category'][],
  schemaPlanets: MapGenPlanetDef[],
): MapGenControlRow[] {
  const cats = Array.isArray(category) ? category : [category];
  const rows: MapGenControlRow[] = [];
  const byControlId = new Map<string, MapGenControlRow>();
  for (const planet of schemaPlanets) {
    for (const control of planet.controls) {
      if (!cats.includes(control.category)) continue;
      const existing = byControlId.get(control.id);
      if (existing) {
        if (!existing.planetIds.includes(planet.id)) {
          existing.planetIds.push(planet.id);
        }
        continue;
      }
      const row: MapGenControlRow = {
        planetId: planet.id,
        planetIds: [planet.id],
        planet,
        control,
      };
      byControlId.set(control.id, row);
      rows.push(row);
    }
  }
  return rows;
}
