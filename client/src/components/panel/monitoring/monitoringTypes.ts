export interface MetricPoint {
  [key: string]: string | number | undefined;
  timestamp: string;
  cpu: number;
  cpuMax?: number;
  memory: number;
  memoryMax?: number;
  players: number;
  ups: number;
  upsMin?: number;
  saveSize: number;
  saveSizeMax?: number;
  spm: number;
  spmMax?: number;
  espm?: number;
  espmMax?: number;
  evolution?: number;
  evolutionMax?: number;
  evolutionGleba?: number;
  evolutionGlebaMax?: number;
  pollution?: number;
  pollutionMax?: number;
  pollutionAbsorbed?: number;
  pollutionAbsorbedMax?: number;
  pollutionGleba?: number;
  pollutionGlebaMax?: number;
  pollutionGlebaAbsorbed?: number;
  pollutionGlebaAbsorbedMax?: number;
  pollutionTotal?: number;
  pollutionTotalMax?: number;
  pollutionGlebaTotal?: number;
  pollutionGlebaTotalMax?: number;
}

export interface CompanionLiveStatus {
  active: boolean;
  disabled?: boolean;
  game_speed?: number;
  paused?: boolean;
  elapsed_seconds?: number;
  elapsed_time?: string;
  research?: {
    name?: string;
    localised_name?: string;
    level?: number;
    progress_percent?: number;
    units_done?: number;
    units_total?: number;
    eta_seconds?: number | null;
  } | null;
  evolution?: {
    factor?: number;
    percent?: number;
    nauvis_percent?: number;
    gleba_percent?: number;
  };
  pollution?: {
    nauvis?: number;
    nauvis_absorbed?: number;
    nauvis_total?: number;
    gleba?: number;
    gleba_absorbed?: number;
    gleba_total?: number;
  };
  updatedAt?: number;
}

export type RangeOption =
  | '1h'
  | '6h'
  | '24h'
  | '7d'
  | '30d'
  | '90d'
  | '180d'
  | '365d';

export type MonitoringBannerMode =
  | 'disabled'
  | 'server_stopped'
  | 'waiting_data'
  | 'uninstalled'
  | null;

export type MonitoringTranslateFn = (
  key: string,
  ...args: (string | number)[]
) => string;
