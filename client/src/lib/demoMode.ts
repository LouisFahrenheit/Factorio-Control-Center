import type { InstanceItem, InstancesListResponse } from '../types/instance';
import type { PanelStatus } from '../types/panel';
import type { PlayerStatRow, PlayersSummary } from '../types/players';

const DEMO_MODE_KEY = 'fcc_demo_mode';
const DEMO_SEED_KEY = 'fcc_demo_seed';
const DEMO_STARTED_AT_KEY = 'fcc_demo_started_at';

export const DEMO_MODE_EVENT = 'fcc-demo-mode-changed';

const DEMO_PLAYER_POOL = [
  'RailBaron',
  'MainBusMike',
  'InserterPro',
  'NuclearNick',
  'CircuitWizard',
  'VulcanusForge',
  'GlebaRunner',
  'BotSwarm',
  'SpidertronX',
  'TrainLogic',
  'CopperShortage',
  'FulgoraScrap',
  'AquiloFrost',
  'ArtilleryMax',
  'BeaconGrid',
  'SteelSmelter',
  'BiterBuster',
  'SolarField',
  'OilCracker',
  'BeltSpaghetti',
];

const DEMO_RESEARCH_POOL = [
  { name: 'mining-productivity', localised: 'Mining productivity', level: 14 },
  {
    name: 'research-productivity',
    localised: 'Research productivity',
    level: 8,
  },
  {
    name: 'steel-plate-productivity',
    localised: 'Steel plate productivity',
    level: 11,
  },
  {
    name: 'worker-robots-speed',
    localised: 'Worker robot speed',
    level: 12,
  },
  {
    name: 'artillery-shell-range',
    localised: 'Artillery shell shooting range',
    level: 6,
  },
];

type DemoInstanceStatus = 'running' | 'starting' | 'ready';

interface CachedInstanceMeta {
  id: string;
  name: string;
  gameVersion: string;
  hasSpaceAge: boolean;
  activeSave: string;
  port: string;
  demoStatus: DemoInstanceStatus;
}

interface DemoServerProfile {
  id: string;
  uptimeBaseSeconds: number;
  onlinePlayers: string[];
  offlinePlayers: string[];
  admins: string[];
  baseCpu: number;
  baseMemoryBytes: number;
  baseSaveBytes: number;
  baseSpm: number;
  baseUps: number;
  nauvisEvolution: number;
  glebaEvolution: number;
  nauvisPollution: number;
  glebaPollution: number;
  researchIdx: number;
  researchProgress: number;
  elapsedGameSeconds: number;
  fallbackSave: string;
}

const instanceMetaCache = new Map<string, CachedInstanceMeta>();
const memoryFallbackStore = new Map<string, string>();
let lastSelectedInstanceId = '';

function safeStorageGet(key: string): string {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(key) || '';
    }
  } catch {
    /* ignore storage failures */
  }
  return memoryFallbackStore.get(key) || '';
}

function safeStorageSet(key: string, value: string): void {
  memoryFallbackStore.set(key, value);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    /* ignore storage failures */
  }
}

function safeStorageRemove(key: string): void {
  memoryFallbackStore.delete(key);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    /* ignore storage failures */
  }
}

export function isDemoModeEnabled(): boolean {
  return safeStorageGet(DEMO_MODE_KEY) === '1';
}

export function setDemoModeEnabled(enabled: boolean): boolean {
  if (enabled) {
    safeStorageSet(DEMO_MODE_KEY, '1');
    const seed = String(Math.floor(100_000 + Math.random() * 899_999));
    safeStorageSet(DEMO_SEED_KEY, seed);
    safeStorageSet(DEMO_STARTED_AT_KEY, String(Date.now()));
  } else {
    safeStorageRemove(DEMO_MODE_KEY);
    safeStorageRemove(DEMO_SEED_KEY);
    safeStorageRemove(DEMO_STARTED_AT_KEY);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(DEMO_MODE_EVENT, { detail: { enabled } }),
    );
  }
  return enabled;
}

export function toggleDemoMode(): boolean {
  return setDemoModeEnabled(!isDemoModeEnabled());
}

function getDemoSeed(): number {
  const raw = parseInt(safeStorageGet(DEMO_SEED_KEY), 10);
  if (Number.isFinite(raw) && raw > 0) return raw;
  const fallback = 421337;
  safeStorageSet(DEMO_SEED_KEY, String(fallback));
  return fallback;
}

function getDemoElapsedSinceEnable(): number {
  const started = parseInt(safeStorageGet(DEMO_STARTED_AT_KEY), 10);
  if (!Number.isFinite(started) || started <= 0) return 0;
  return Math.max(0, Math.floor((Date.now() - started) / 1000));
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function slugifySaveName(name: string): string {
  const slug = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  return `${slug || 'factory_world'}.zip`;
}

function buildProfile(instanceId: string, nameHint = ''): DemoServerProfile {
  const key = instanceId || nameHint || 'default';
  const seed = hashString(`${getDemoSeed()}:${key}`);
  const rand = createRng(seed);

  const shuffled = [...DEMO_PLAYER_POOL];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }

  const onlineCount = 2 + Math.floor(rand() * 11); // 2..12 players
  const offlineCount = 3 + Math.floor(rand() * 4); // 3..6 offline regulars
  const onlinePlayers = shuffled.slice(0, onlineCount);
  const offlinePlayers = shuffled.slice(
    onlineCount,
    onlineCount + offlineCount,
  );
  const admins = onlinePlayers.slice(0, Math.min(2, onlinePlayers.length));

  // Uptime between ~2.5 hours and ~11 days
  const uptimeBaseSeconds = Math.floor(9_000 + rand() * 940_000);
  const baseCpu = 14 + rand() * 34; // 14..48 %
  const baseMemoryBytes = Math.round(
    (1.25 + rand() * 3.1) * 1024 * 1024 * 1024,
  );
  const baseSaveBytes = Math.round((18 + rand() * 58) * 1024 * 1024);
  const baseSpm = Math.round(180 + rand() * 1650);
  const baseUps = Number((58.9 + rand() * 1.1).toFixed(1));
  const nauvisEvolution = Number((32 + rand() * 58).toFixed(1));
  const glebaEvolution = Number((18 + rand() * 48).toFixed(1));
  const nauvisPollution = Math.round(2800 + rand() * 14500);
  const glebaPollution = Math.round(900 + rand() * 5200);
  const researchIdx = Math.floor(rand() * DEMO_RESEARCH_POOL.length);
  const researchProgress = Number((18 + rand() * 72).toFixed(1));
  const elapsedGameSeconds = Math.floor(
    uptimeBaseSeconds * (1.8 + rand() * 2.5),
  );

  return {
    id: key,
    uptimeBaseSeconds,
    onlinePlayers,
    offlinePlayers,
    admins,
    baseCpu,
    baseMemoryBytes,
    baseSaveBytes,
    baseSpm,
    baseUps,
    nauvisEvolution,
    glebaEvolution,
    nauvisPollution,
    glebaPollution,
    researchIdx,
    researchProgress,
    elapsedGameSeconds,
    fallbackSave: slugifySaveName(nameHint || key),
  };
}

function getLiveUptime(profile: DemoServerProfile): number {
  return profile.uptimeBaseSeconds + getDemoElapsedSinceEnable();
}

function formatDurationCompact(totalSeconds: number): string {
  const sec = Math.max(60, Math.floor(totalSeconds));
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function formatLogTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function overlayInstanceItem(
  item: InstanceItem,
  demoStatus: DemoInstanceStatus = 'running',
): InstanceItem {
  const id = String(item.id || '').trim();
  const name = String(item.name || id || 'Factorio Server').trim();
  const profile = buildProfile(id, name);
  const resolvedSave =
    item.activeSave && item.activeSave !== 'latest'
      ? item.activeSave
      : profile.fallbackSave;

  if (id) {
    instanceMetaCache.set(id, {
      id,
      name,
      gameVersion: String(item.gameVersion || '2.0.72'),
      hasSpaceAge: Boolean(item.hasSpaceAge),
      activeSave: resolvedSave,
      port: String(item.port || '34197'),
      demoStatus,
    });
  }

  const isRunning = demoStatus === 'running';

  return {
    ...item,
    status: demoStatus,
    maintenanceLock: false,
    maintenanceManualPending: false,
    uptimeSeconds: isRunning ? getLiveUptime(profile) : undefined,
    onlineCount: isRunning ? profile.onlinePlayers.length : 0,
    publicPlayers: isRunning ? profile.onlinePlayers : [],
    activeSave: resolvedSave,
    collectGameMetrics: true,
    visibilityPublic: item.visibilityPublic ?? true,
    visibilityLan: item.visibilityLan ?? true,
  };
}

function assignDemoStatuses(
  items: InstanceItem[],
  selectedId?: string,
): DemoInstanceStatus[] {
  const n = items.length;
  const statuses: DemoInstanceStatus[] = new Array<DemoInstanceStatus>(n).fill(
    'running',
  );
  if (n <= 1) return statuses;

  const sel = String(selectedId || '').trim();
  const candidateIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (String(items[i]?.id || '').trim() !== sel) {
      candidateIndices.push(i);
    }
  }
  if (candidateIndices.length === 0) {
    for (let i = 0; i < n; i++) candidateIndices.push(i);
  }

  const rng = createRng(hashString(`statuses:${getDemoSeed()}:${n}`));
  const pickIndex = (pool: number[]): number => {
    const pos = Math.floor(rng() * pool.length);
    return pool.splice(pos, 1)[0] ?? 0;
  };

  if (n === 2) {
    const idx = pickIndex(candidateIndices);
    statuses[idx] = 'starting';
    return statuses;
  }

  const stoppedIdx = pickIndex(candidateIndices);
  const startingIdx = pickIndex(candidateIndices);
  statuses[stoppedIdx] = 'ready';
  statuses[startingIdx] = 'starting';
  return statuses;
}

function buildDemoHostMetrics(
  items: InstanceItem[],
  statuses: DemoInstanceStatus[],
  data: InstancesListResponse,
): {
  hostCpu: { percent: number; cores: number };
  hostMemory: { total: number; used: number; free: number };
  hostDisk: { total: number; used: number; free: number };
} {
  const rng = createRng(hashString(`host:${getDemoSeed()}:${items.length}`));
  const elapsed = getDemoElapsedSinceEnable();
  const cores =
    data.hostCpu &&
    Number.isFinite(data.hostCpu.cores) &&
    data.hostCpu.cores > 0
      ? data.hostCpu.cores
      : 12;

  let runningLoadCpu = 0;
  let runningRamBytes = 0;

  items.forEach((item, idx) => {
    const st = statuses[idx] || 'running';
    if (st === 'ready') return;
    const id = String(item.id || '').trim();
    const name = String(item.name || id || 'Factorio Server').trim();
    const profile = buildProfile(id, name);
    if (st === 'starting') {
      runningLoadCpu += 10 + rng() * 6;
      runningRamBytes += Math.round(profile.baseMemoryBytes * 0.55);
    } else {
      runningLoadCpu += Math.max(6, profile.baseCpu * 0.42);
      runningRamBytes += profile.baseMemoryBytes;
    }
  });

  const wave = Math.sin(elapsed / 7) * 2.4 + (rng() - 0.5) * 3;
  const cpuPercent = Math.max(
    18,
    Math.min(78, Math.round(14 + runningLoadCpu + wave)),
  );

  const gb = 1024 * 1024 * 1024;
  const defaultTotal = 32 * gb;
  const total =
    data.hostMemory &&
    Number.isFinite(data.hostMemory.total) &&
    data.hostMemory.total > 4 * gb
      ? data.hostMemory.total
      : defaultTotal;

  const osBaseline = Math.round(total * (0.14 + rng() * 0.05));
  const rawUsed = osBaseline + runningRamBytes;
  const minUsed = Math.round(total * 0.34);
  const maxUsed = Math.round(total * 0.78);
  const used = Math.max(minUsed, Math.min(maxUsed, rawUsed));
  const free = Math.max(0, total - used);

  const defaultDiskTotal = 500 * gb;
  const diskTotal =
    data.hostDisk &&
    Number.isFinite(data.hostDisk.total) &&
    data.hostDisk.total >= 120 * gb
      ? data.hostDisk.total
      : defaultDiskTotal;
  const diskPct = 0.4 + rng() * 0.29; // 40%..69%
  const diskUsed = Math.round(diskTotal * diskPct);
  const diskFree = Math.max(0, diskTotal - diskUsed);

  return {
    hostCpu: { percent: cpuPercent, cores },
    hostMemory: { total, used, free },
    hostDisk: { total: diskTotal, used: diskUsed, free: diskFree },
  };
}

function activeDemoInstanceId(path: string): string {
  try {
    const u = new URL(path, 'http://localhost');
    const qId = u.searchParams.get('instance_id');
    if (qId) return qId;
  } catch {
    /* ignore */
  }
  if (lastSelectedInstanceId) return lastSelectedInstanceId;
  const first = instanceMetaCache.keys().next();
  return !first.done ? first.value : 'default';
}

function overlayInstancesList(
  data: InstancesListResponse,
): InstancesListResponse {
  if (data.selectedId) {
    lastSelectedInstanceId = String(data.selectedId);
  }
  const rawItems = Array.isArray(data.items) ? data.items : [];
  const statuses = assignDemoStatuses(rawItems, data.selectedId);
  const items = Array.isArray(data.items)
    ? rawItems.map((item, idx) => overlayInstanceItem(item, statuses[idx]))
    : data.items;
  const { hostCpu, hostMemory, hostDisk } = buildDemoHostMetrics(
    rawItems,
    statuses,
    data,
  );
  return {
    ...data,
    items,
    hostCpu,
    hostMemory,
    hostDisk,
  };
}

function overlayPublicServers(data: { ok?: boolean; items?: InstanceItem[] }): {
  ok?: boolean;
  items?: InstanceItem[];
} {
  const items = Array.isArray(data.items)
    ? data.items.map((item) => overlayInstanceItem(item))
    : data.items;
  return {
    ...data,
    items,
  };
}

function overlayPanelStatus(path: string, data: PanelStatus): PanelStatus {
  const iid = activeDemoInstanceId(path);
  const meta = instanceMetaCache.get(iid);
  const profile = buildProfile(iid, meta?.name);
  const demoStatus = meta?.demoStatus || 'running';

  if (demoStatus === 'ready') {
    return {
      ...data,
      server_running: false,
      server_starting: false,
      server_stopping: false,
      status_kind: 'stopped',
      uptime_seconds: 0,
      online_players: [],
      last_start_failed: false,
      last_exit_code: 0,
      missing_startup_dependencies: [],
      incompatible_startup_mods: [],
    };
  }

  if (demoStatus === 'starting') {
    return {
      ...data,
      server_running: false,
      server_starting: true,
      server_stopping: false,
      status_kind: 'starting',
      uptime_seconds: 0,
      online_players: [],
      last_start_failed: false,
      last_exit_code: 0,
      missing_startup_dependencies: [],
      incompatible_startup_mods: [],
    };
  }

  return {
    ...data,
    server_running: true,
    server_starting: false,
    server_stopping: false,
    status_kind: 'running',
    uptime_seconds: getLiveUptime(profile),
    online_players: profile.onlinePlayers,
    last_start_failed: false,
    last_exit_code: 0,
    missing_startup_dependencies: [],
    incompatible_startup_mods: [],
    visibility_lan: data.visibility_lan ?? true,
    visibility_public: data.visibility_public ?? true,
  };
}

function overlayPlayersSummary(
  path: string,
  data: PlayersSummary,
): PlayersSummary {
  const iid = activeDemoInstanceId(path);
  const meta = instanceMetaCache.get(iid);
  const profile = buildProfile(iid, meta?.name);
  const rng = createRng(hashString(`players:${getDemoSeed()}:${iid}`));
  const now = Date.now();

  const statsRows: PlayerStatRow[] = [];

  for (const player of profile.onlinePlayers) {
    const currentSec = Math.floor(600 + rng() * 14_400);
    const totalSec = currentSec + Math.floor(7_200 + rng() * 320_000);
    statsRows.push({
      player,
      sessions: 4 + Math.floor(rng() * 68),
      total_time: formatDurationCompact(totalSec),
      current_session: formatDurationCompact(currentSec),
      last_leave: '',
      online: true,
    });
  }

  for (const player of profile.offlinePlayers) {
    const totalSec = Math.floor(3_600 + rng() * 240_000);
    const agoMs = Math.floor((3_600 + rng() * 172_800) * 1000);
    statsRows.push({
      player,
      sessions: 2 + Math.floor(rng() * 45),
      total_time: formatDurationCompact(totalSec),
      current_session: '',
      last_leave: formatLogTimestamp(new Date(now - agoMs)),
      online: false,
    });
  }

  const existingAdmins = Array.isArray(data.admins) ? data.admins : [];
  const admins = existingAdmins.length > 0 ? existingAdmins : profile.admins;

  return {
    ...data,
    ok: true,
    online: profile.onlinePlayers.map((name) => ({ name })),
    player_stats_rows: statsRows,
    admins,
  };
}

function overlayChatLog(
  path: string,
  data: { lines?: string[] },
): { lines: string[] } {
  const iid = activeDemoInstanceId(path);
  const meta = instanceMetaCache.get(iid);
  const profile = buildProfile(iid, meta?.name);
  const p = profile.onlinePlayers;
  const pick = (idx: number) => p[idx % p.length] || 'RailBaron';
  const now = Date.now();

  const templates = [
    `${pick(0)}: Iron ore outpost #4 is connected to the main rail network`,
    `${pick(1)}: Nice, smelting array is finally running at full blue belt speed`,
    `${pick(2)}: Setting up the new green circuit block north of copper`,
    `${pick(0)}: Anyone have spare productivity modules?`,
    `${pick(3)}: Check the mall chest near the rocket silo, dropped 200 there`,
    `${pick(1)}: Power grid is steady at 2.4 GW, nuclear reactors look happy`,
    `${pick(2)}: Expanding artillery perimeter on the eastern wall`,
  ];

  const lines = templates.map((msg, i) => {
    const ts = formatLogTimestamp(
      new Date(now - (templates.length - i) * 185_000),
    );
    return `${ts} [CHAT] ${msg}`;
  });

  return { ...data, lines };
}

function overlayConsoleLogs(
  path: string,
  data: { lines?: string[]; instance_log_disabled?: boolean },
): { lines: string[]; instance_log_disabled?: boolean } {
  const iid = activeDemoInstanceId(path);
  const meta = instanceMetaCache.get(iid);
  const profile = buildProfile(iid, meta?.name);
  const ver = meta?.gameVersion || '2.0.72';
  const saveName = meta?.activeSave || profile.fallbackSave;
  const port = meta?.port || '34197';
  const now = Date.now();
  const startMs = now - Math.min(getLiveUptime(profile), 86_400) * 1000;

  const lines: string[] = [
    `${formatLogTimestamp(new Date(startMs))}  Factorio ${ver} (build 84210, headless)`,
    `${formatLogTimestamp(new Date(startMs + 400))}  Loading map saves/${saveName}`,
    `${formatLogTimestamp(new Date(startMs + 1_600))}  Map version ${ver}-0`,
    `${formatLogTimestamp(new Date(startMs + 2_300))}  Hosting game at IP ADDR:({0.0.0.0:${port}})`,
    `${formatLogTimestamp(new Date(startMs + 2_500))}  Starting RCON interface at IP ADDR:({127.0.0.1:27015})`,
    `${formatLogTimestamp(new Date(startMs + 2_900))}  Info ServerMultiplayerManager.cpp:808: updateTick(14829100) changing state from(CreatingGame) to(InGame)`,
  ];

  const joinSlice = profile.onlinePlayers.slice(0, 5);
  joinSlice.forEach((player, idx) => {
    const ts = formatLogTimestamp(
      new Date(now - (joinSlice.length - idx + 2) * 320_000),
    );
    lines.push(`${ts} [JOIN] ${player} joined the game`);
  });

  lines.push(
    `${formatLogTimestamp(new Date(now - 95_000))}  Info AppManager.cpp:323: Saving to _autosave2 (non-blocking).`,
    `${formatLogTimestamp(new Date(now - 92_000))}  Info AsyncScenarioSaver.cpp:173: Saving finished`,
  );

  return {
    ...data,
    instance_log_disabled: false,
    lines,
  };
}

function rangeConfig(range: string): { points: number; stepMs: number } {
  switch (range) {
    case '1h':
      return { points: 48, stepMs: 75_000 };
    case '6h':
      return { points: 60, stepMs: 360_000 };
    case '24h':
      return { points: 64, stepMs: 1_350_000 };
    case '7d':
      return { points: 70, stepMs: 8_640_000 };
    case '30d':
      return { points: 72, stepMs: 36_000_000 };
    default:
      return { points: 48, stepMs: 75_000 };
  }
}

function buildDemoMetricsSeries(
  instanceId: string,
  range: string,
): Record<string, unknown>[] {
  const meta = instanceMetaCache.get(instanceId);
  const profile = buildProfile(instanceId, meta?.name);
  const { points, stepMs } = rangeConfig(range);
  const rng = createRng(
    hashString(`metrics:${getDemoSeed()}:${instanceId}:${range}`),
  );
  const now = Date.now();
  const includeGleba = meta ? meta.hasSpaceAge : true;
  const out: Record<string, unknown>[] = [];

  for (let i = 0; i < points; i++) {
    const progress = points > 1 ? i / (points - 1) : 1;
    const ts = new Date(now - (points - 1 - i) * stepMs).toISOString();
    const wave = Math.sin(progress * Math.PI * 3.5 + profile.researchIdx);
    const wave2 = Math.cos(progress * Math.PI * 2.1);

    const cpu = Number(
      Math.max(
        4,
        Math.min(92, profile.baseCpu + wave * 6.5 + (rng() - 0.5) * 4.5),
      ).toFixed(1),
    );
    const cpuMax = Number(Math.min(98, cpu + 4 + rng() * 6).toFixed(1));

    const memFactor = 0.92 + progress * 0.1 + wave2 * 0.025;
    const memory = Math.round(profile.baseMemoryBytes * memFactor);
    const memoryMax = Math.round(memory * (1.03 + rng() * 0.04));

    const players =
      i === points - 1
        ? profile.onlinePlayers.length
        : Math.max(
            0,
            Math.round(
              profile.onlinePlayers.length * (0.65 + 0.35 * progress) +
                wave * 1.8 +
                (rng() - 0.5) * 1.4,
            ),
          );

    const ups = Number(
      Math.max(
        56.5,
        Math.min(60, profile.baseUps + wave2 * 0.35 + (rng() - 0.5) * 0.25),
      ).toFixed(1),
    );
    const upsMin = Number(Math.max(54, ups - 0.4 - rng() * 0.8).toFixed(1));

    const saveSize = Math.round(
      profile.baseSaveBytes * (0.94 + progress * 0.06),
    );
    const spm = Math.max(
      40,
      Math.round(profile.baseSpm * (0.86 + wave * 0.12 + rng() * 0.08)),
    );
    const espm = Math.round(spm * 1.35);

    const evolution = Number(
      Math.min(
        99.5,
        Math.max(5, profile.nauvisEvolution - (1 - progress) * 2.4),
      ).toFixed(2),
    );
    const pollution = Math.round(
      profile.nauvisPollution * (0.88 + wave * 0.1 + rng() * 0.06),
    );
    const pollutionAbsorbed = Math.round(pollution * (0.72 + rng() * 0.16));
    const pollutionTotal = Math.round(
      pollution * (38 + progress * 4 + rng() * 2),
    );

    const point: Record<string, unknown> = {
      timestamp: ts,
      cpu,
      cpuMax,
      memory,
      memoryMax,
      players,
      ups,
      upsMin,
      saveSize,
      saveSizeMax: saveSize,
      spm,
      spmMax: Math.round(spm * 1.12),
      espm,
      espmMax: Math.round(espm * 1.12),
      evolution,
      evolutionMax: evolution,
      pollution,
      pollutionMax: Math.round(pollution * 1.08),
      pollutionAbsorbed,
      pollutionAbsorbedMax: Math.round(pollutionAbsorbed * 1.08),
      pollutionTotal,
      pollutionTotalMax: Math.round(pollutionTotal * 1.04),
    };

    if (includeGleba) {
      const evolutionGleba = Number(
        Math.min(
          98,
          Math.max(4, profile.glebaEvolution - (1 - progress) * 1.8),
        ).toFixed(2),
      );
      const pollutionGleba = Math.round(
        profile.glebaPollution * (0.88 + wave2 * 0.1 + rng() * 0.06),
      );
      const pollutionGlebaAbsorbed = Math.round(
        pollutionGleba * (0.68 + rng() * 0.18),
      );
      const pollutionGlebaTotal = Math.round(
        pollutionGleba * (26 + progress * 3),
      );
      point.evolutionGleba = evolutionGleba;
      point.evolutionGlebaMax = evolutionGleba;
      point.pollutionGleba = pollutionGleba;
      point.pollutionGlebaMax = Math.round(pollutionGleba * 1.08);
      point.pollutionGlebaAbsorbed = pollutionGlebaAbsorbed;
      point.pollutionGlebaAbsorbedMax = Math.round(
        pollutionGlebaAbsorbed * 1.08,
      );
      point.pollutionGlebaTotal = pollutionGlebaTotal;
      point.pollutionGlebaTotalMax = Math.round(pollutionGlebaTotal * 1.04);
    }

    out.push(point);
  }

  return out;
}

function buildDemoCompanionLive(instanceId: string): Record<string, unknown> {
  const meta = instanceMetaCache.get(instanceId);
  const profile = buildProfile(instanceId, meta?.name);
  const res = DEMO_RESEARCH_POOL[profile.researchIdx] || DEMO_RESEARCH_POOL[0];
  const includeGleba = meta ? meta.hasSpaceAge : true;
  const unitsTotal = 8000 + profile.researchIdx * 4000;
  const unitsDone = Math.round((unitsTotal * profile.researchProgress) / 100);
  const remainingUnits = Math.max(100, unitsTotal - unitsDone);
  const etaSeconds = Math.round(
    (remainingUnits / Math.max(60, profile.baseSpm)) * 60,
  );
  const elapsedSeconds =
    profile.elapsedGameSeconds + getDemoElapsedSinceEnable();

  return {
    active: true,
    disabled: false,
    game_speed: 1,
    paused: false,
    elapsed_seconds: elapsedSeconds,
    elapsed_time: formatDurationCompact(elapsedSeconds),
    research: {
      name: res.name,
      localised_name: res.localised,
      level: res.level,
      progress_percent: profile.researchProgress,
      units_done: unitsDone,
      units_total: unitsTotal,
      eta_seconds: etaSeconds,
    },
    evolution: {
      factor: Number((profile.nauvisEvolution / 100).toFixed(4)),
      percent: profile.nauvisEvolution,
      nauvis_percent: profile.nauvisEvolution,
      ...(includeGleba ? { gleba_percent: profile.glebaEvolution } : {}),
    },
    pollution: {
      nauvis: profile.nauvisPollution,
      nauvis_absorbed: Math.round(profile.nauvisPollution * 0.78),
      nauvis_total: profile.nauvisPollution * 40,
      ...(includeGleba
        ? {
            gleba: profile.glebaPollution,
            gleba_absorbed: Math.round(profile.glebaPollution * 0.74),
            gleba_total: profile.glebaPollution * 28,
          }
        : {}),
    },
    updatedAt: Date.now(),
  };
}

export function applyDemoOverlay<T>(path: string, data: T): T {
  if (!isDemoModeEnabled()) return data;

  let pathname = path;
  let range = '1h';
  try {
    const parsed = new URL(path, 'http://localhost');
    pathname = parsed.pathname;
    range = parsed.searchParams.get('range') || '1h';
  } catch {
    pathname = path.split('?')[0] || path;
  }

  if (pathname === '/api/instances' && data && typeof data === 'object') {
    return overlayInstancesList(data as InstancesListResponse) as T;
  }

  if (pathname === '/api/public-servers' && data && typeof data === 'object') {
    return overlayPublicServers(
      data as { ok?: boolean; items?: InstanceItem[] },
    ) as T;
  }

  if (pathname === '/api/status' && data && typeof data === 'object') {
    return overlayPanelStatus(path, data as PanelStatus) as T;
  }

  if (pathname === '/api/players/summary' && data && typeof data === 'object') {
    return overlayPlayersSummary(path, data as PlayersSummary) as T;
  }

  if (pathname === '/api/chat-log' && data && typeof data === 'object') {
    return overlayChatLog(path, data as { lines?: string[] }) as T;
  }

  if (pathname === '/api/logs' && data && typeof data === 'object') {
    return overlayConsoleLogs(
      path,
      data as { lines?: string[]; instance_log_disabled?: boolean },
    ) as T;
  }

  const liveMatch = /^\/api\/metrics\/([^/]+)\/live$/.exec(pathname);
  if (liveMatch?.[1]) {
    const id = decodeURIComponent(liveMatch[1]);
    return buildDemoCompanionLive(id) as T;
  }

  const metricsMatch = /^\/api\/metrics\/([^/]+)$/.exec(pathname);
  if (metricsMatch?.[1]) {
    const id = decodeURIComponent(metricsMatch[1]);
    return buildDemoMetricsSeries(id, range) as T;
  }

  return data;
}
