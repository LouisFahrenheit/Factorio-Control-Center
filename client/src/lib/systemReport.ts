import { formatBytes } from '../api/uploadWithProgress';
import { formatUptimeDuration } from './datetimeUtils';

export interface DiagnosticServerItem {
  index: number;
  status: string;
  gameVersion: string;
  hasSpaceAge: boolean;
  modsCount: number;
  modBadges: string[];
  onlinePlayers: number;
  maxPlayers: number;
  uptimeSeconds: number | null;
  flags: string[];
}

export interface AppHealthDiagnostics {
  role: string;
  deployment: {
    tlsEnabled: boolean;
    trustProxy: 'auto' | 'true' | 'false';
    dockerVolumesCount: number;
  };
  host: {
    arch: string;
    osRelease: string;
    cpuCores: number;
    cpuPercent: number | null;
    ramTotalBytes: number;
    ramFreeBytes: number;
    diskTotalBytes: number;
    diskFreeBytes: number;
    uptimeSeconds: number;
  };
  process: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
  };
  features: {
    publicPageEnabled: boolean;
    globalChatEnabled: boolean;
    schedulesActive: number | null;
    schedulesTotal: number | null;
    backupPoliciesActive: number | null;
    backupPoliciesTotal: number | null;
  };
  servers: DiagnosticServerItem[];
}

export interface SystemReportInput {
  now?: Date;
  timeZone?: string;
  version: string;
  build: string;
  latestVersion: string | null;
  statusText: string;
  nodeVersion: string | null;
  hostOs: string | null;
  isDocker: boolean;
  uptimeSeconds: number | null;
  diagnostics: AppHealthDiagnostics | null;
  socket: {
    connected: boolean;
    transport: string | null;
  };
  ui: {
    lang: string;
    theme: string;
    scalePref: string;
    scalePercent: number;
    effectsDisabled: boolean;
    viewportWidth: number;
    viewportHeight: number;
    devicePixelRatio: number;
  };
  userAgent: string;
}

function formatUtcOffset(date: Date): string {
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}

function formatServersBlock(servers: DiagnosticServerItem[]): string[] {
  if (servers.length === 0) {
    return ['- **Servers:** 0 configured'];
  }

  const counts = new Map<string, number>();
  let totalOnline = 0;
  for (const srv of servers) {
    const st = srv.status || 'unknown';
    counts.set(st, (counts.get(st) ?? 0) + 1);
    totalOnline += srv.onlinePlayers || 0;
  }

  const breakdown = Array.from(counts.entries())
    .map(([status, count]) => `${count} ${status}`)
    .join(', ');

  const lines = [
    `- **Servers:** ${servers.length} total (${breakdown}) | Online players: ${totalOnline}`,
  ];

  for (const srv of servers) {
    const parts: string[] = [`status=\`${srv.status || 'unknown'}\``];

    if (srv.gameVersion) {
      const edition = srv.hasSpaceAge ? 'Space Age' : 'Base';
      parts.push(`Factorio \`${srv.gameVersion}\` (${edition})`);
    } else {
      parts.push('Factorio `not-detected`');
    }

    const badgesText =
      srv.modBadges.length > 0
        ? ` (${srv.modBadges.map((b) => `\`${b}\``).join(', ')})`
        : '';
    parts.push(`mods: ${srv.modsCount}${badgesText}`);

    const isActive =
      srv.status === 'running' ||
      srv.status === 'starting' ||
      srv.status === 'stopping';
    if (isActive || srv.onlinePlayers > 0 || srv.maxPlayers > 0) {
      const cap =
        srv.maxPlayers > 0
          ? `${srv.onlinePlayers}/${srv.maxPlayers}`
          : String(srv.onlinePlayers);
      parts.push(`players: ${cap}`);
    }

    if (srv.uptimeSeconds != null) {
      parts.push(`uptime: ${formatUptimeDuration(srv.uptimeSeconds)}`);
    }

    const flagsText =
      srv.flags.length > 0
        ? srv.flags.map((f) => `\`${f}\``).join(', ')
        : 'default';
    parts.push(`flags: ${flagsText}`);

    lines.push(`  - **#${srv.index}:** ${parts.join(' | ')}`);
  }

  return lines;
}

export function buildSystemReport(input: SystemReportInput): string {
  const now = input.now ?? new Date();
  const tz =
    input.timeZone ||
    (typeof Intl !== 'undefined'
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : '') ||
    'Local';
  const isoUtc = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const offsetStr = formatUtcOffset(now);

  const buildSuffix =
    input.build && input.build !== '—' ? ` (build ${input.build})` : '';
  const updateSuffix = input.latestVersion
    ? ` — ${input.statusText} (latest: ${input.latestVersion})`
    : ` — ${input.statusText}`;

  const d = input.diagnostics;
  const lines: string[] = [
    '### Factorio Control Center System Report',
    `- **Generated:** ${isoUtc} (${tz}, ${offsetStr})`,
    `- **Version:** ${input.version}${buildSuffix}${updateSuffix}`,
  ];

  // Deployment
  const deployParts: string[] = [];
  if (input.isDocker) {
    const volCount = d?.deployment.dockerVolumesCount ?? 0;
    deployParts.push(volCount > 0 ? `Docker (${volCount} volumes)` : 'Docker');
  } else {
    deployParts.push('Standalone');
  }
  if (d) {
    deployParts.push(`HTTPS: ${d.deployment.tlsEnabled ? 'on' : 'off'}`);
    deployParts.push(`Trust Proxy: ${d.deployment.trustProxy}`);
  }
  lines.push(`- **Deployment:** ${deployParts.join(' | ')}`);

  // Host
  const osBase = input.hostOs || 'Unknown';
  if (d) {
    const hostParts: string[] = [
      `${osBase} ${d.host.arch}${d.host.osRelease ? ` (${d.host.osRelease})` : ''}`,
    ];
    const cpuLoad = d.host.cpuPercent != null ? ` (${d.host.cpuPercent}%)` : '';
    hostParts.push(`CPU: ${d.host.cpuCores} cores${cpuLoad}`);
    if (d.host.ramTotalBytes > 0) {
      hostParts.push(
        `RAM: ${formatBytes(d.host.ramFreeBytes)} / ${formatBytes(d.host.ramTotalBytes)} free`,
      );
    }
    if (d.host.diskTotalBytes > 0) {
      hostParts.push(
        `Disk: ${formatBytes(d.host.diskFreeBytes)} / ${formatBytes(d.host.diskTotalBytes)} free`,
      );
    }
    if (d.host.uptimeSeconds > 0) {
      hostParts.push(`Uptime: ${formatUptimeDuration(d.host.uptimeSeconds)}`);
    }
    lines.push(`- **Host:** ${hostParts.join(' | ')}`);
  } else {
    lines.push(`- **Host:** ${osBase}${input.isDocker ? ' (Docker)' : ''}`);
  }

  // Panel Process
  const procParts: string[] = [
    `Node.js ${input.nodeVersion || 'unknown'}`,
    `Uptime: ${input.uptimeSeconds != null ? formatUptimeDuration(input.uptimeSeconds) : '—'}`,
  ];
  if (d) {
    procParts.push(
      `Memory: RSS ${formatBytes(d.process.rssBytes)} (Heap ${formatBytes(d.process.heapUsedBytes)} / ${formatBytes(d.process.heapTotalBytes)})`,
    );
  }
  lines.push(`- **Panel Process:** ${procParts.join(' | ')}`);

  // Features
  if (d) {
    const featParts: string[] = [
      `Global Chat: ${d.features.globalChatEnabled ? 'on' : 'off'}`,
    ];
    if (
      d.features.schedulesActive != null &&
      d.features.schedulesTotal != null
    ) {
      featParts.push(
        `Schedules: ${d.features.schedulesActive} active / ${d.features.schedulesTotal} total`,
      );
    }
    if (
      d.features.backupPoliciesActive != null &&
      d.features.backupPoliciesTotal != null
    ) {
      featParts.push(
        `Auto-Backups: ${d.features.backupPoliciesActive} active / ${d.features.backupPoliciesTotal} total`,
      );
    }
    featParts.push(
      `Public Page: ${d.features.publicPageEnabled ? 'on' : 'off'}`,
    );
    lines.push(`- **Features:** ${featParts.join(' | ')}`);
  }

  // Servers
  if (d) {
    lines.push(...formatServersBlock(d.servers));
  }

  // Session & WebSocket
  const wsStatus = input.socket.connected
    ? `connected${input.socket.transport ? ` (${input.socket.transport})` : ''}`
    : 'disconnected';
  const sessionParts: string[] = [];
  if (d?.role) {
    sessionParts.push(`Role: ${d.role}`);
  }
  sessionParts.push(`Socket: ${wsStatus}`);
  lines.push(`- **Session & WS:** ${sessionParts.join(' | ')}`);

  // UI
  const scaleDisplay =
    input.ui.scalePref === 'auto'
      ? `auto (${input.ui.scalePercent}%)`
      : `${input.ui.scalePercent}%`;
  const dpr = Number(input.ui.devicePixelRatio.toFixed(2));
  lines.push(
    `- **UI:** Lang: ${input.ui.lang} | Theme: ${input.ui.theme} | Scale: ${scaleDisplay} | Effects: ${input.ui.effectsDisabled ? 'reduced' : 'full'} | Viewport: ${input.ui.viewportWidth}x${input.ui.viewportHeight} @ ${dpr}x`,
  );

  lines.push(`- **Client:** ${input.userAgent || 'Unknown'}`);

  return lines.join('\n');
}
