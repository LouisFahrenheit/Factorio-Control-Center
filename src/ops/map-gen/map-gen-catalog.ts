/** Dynamic Factorio map generation schema types (extracted from data.raw). */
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
