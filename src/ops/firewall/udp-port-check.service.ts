import { Injectable } from '@nestjs/common';
import { execFile } from 'child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from 'fs';
import { join } from 'path';
import { promisify } from 'util';
import { isDockerContainer } from '../../common/docker.util';
import { PathsService } from '../../config/paths.service';
import { listHostIPv4 } from '../../http/lan-address.util';
import { InstancesService } from '../../instances/instances.service';
import { RuntimeService } from '../runtime.service';
import { PathManager } from '../path-manager';
import {
  factorioWindowsFirewallRuleName,
  windowsAdvfirewallRuleExists,
} from './windows-firewall.util';
import { linuxIsElevated } from './linux-firewall.util';

const execFileAsync = promisify(execFile);

export type UdpFirewallStatus =
  | 'allowed'
  | 'missing'
  | 'docker_host'
  | 'unknown';

export type UdpNatTopology =
  | 'direct_public'
  | 'behind_nat'
  | 'cgnat'
  | 'unknown';

export type UdpExternalStatus =
  | 'confirmed'
  | 'unreachable_or_blocked'
  | 'pending'
  | 'private_server'
  | 'server_stopped';

export interface FactorioLogNatAnalysis {
  status: 'confirmed' | 'unconfirmed' | 'failed' | 'none';
  externalAddress: string;
  confirmedBy: string;
  matchmakingConnected: boolean;
  failureReason: string;
}

export interface UdpPortCheckResult {
  ok: true;
  instanceId: string;
  instanceName: string;
  gamePort: number;
  serverRunning: boolean;
  visibilityPublic: boolean | null;
  localListening: boolean;
  localBindAddresses: string[];
  firewallStatus: UdpFirewallStatus;
  firewallRuleName: string;
  hostLanIps: string[];
  publicIpv4: string;
  natTopology: UdpNatTopology;
  externalStatus: UdpExternalStatus;
  confirmedExternalAddress: string;
  confirmedBy: string;
  matchmakingConnected: boolean;
  verdict: 'ok' | 'warning' | 'error';
  hints: string[];
}

const PUBLIC_IP_CACHE_TTL_MS = 5 * 60 * 1000;
const LOG_TAIL_MAX_BYTES = 64 * 1024;

/** Checks whether an IPv4 address belongs to RFC 6598 CGNAT space (100.64.0.0/10). */
export function isCgnatIpv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m) return false;
  const a = Number.parseInt(m[1], 10);
  const b = Number.parseInt(m[2], 10);
  return a === 100 && b >= 64 && b <= 127;
}

/**
 * Extracts Factorio's built-in Wube pingpong / matchmaking external reachability
 * lines from the tail of a server.log file.
 */
export function parseFactorioLogNatStatus(
  logText: string,
): FactorioLogNatAnalysis {
  let status: FactorioLogNatAnalysis['status'] = 'none';
  let externalAddress = '';
  let confirmedBy = '';
  let matchmakingConnected = false;
  let failureReason = '';

  const lines = String(logText || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Reset NAT state on each fresh server launch inside the same log file.
    if (/Factorio\s+\d+\.\d+\.\d+/i.test(line) && /build/i.test(line)) {
      status = 'none';
      externalAddress = '';
      confirmedBy = '';
      matchmakingConnected = false;
      failureReason = '';
      continue;
    }

    const ownConfirmed =
      /Own address is\s+(?:IP ADDR:\(\{)?([0-9a-fA-F.:[\]]+:\d+)(?:\}\))?\s*\(confirmed by\s+([^)]+)\)/i.exec(
        line,
      );
    if (ownConfirmed) {
      status = 'confirmed';
      externalAddress = ownConfirmed[1].trim();
      confirmedBy = ownConfirmed[2].trim();
      failureReason = '';
      continue;
    }

    const ownUnconfirmed =
      /Own address is\s+(?:IP ADDR:\(\{)?([0-9a-fA-F.:[\]]+:\d+)(?:\}\))?\s*\(not confirmed\)/i.exec(
        line,
      );
    if (ownUnconfirmed) {
      status = 'unconfirmed';
      externalAddress = ownUnconfirmed[1].trim();
      confirmedBy = '';
      continue;
    }

    const ownPlain =
      /Own address is\s+(?:IP ADDR:\(\{)?([0-9a-fA-F.:[\]]+:\d+)(?:\}\))?/i.exec(
        line,
      );
    if (ownPlain && status !== 'confirmed') {
      externalAddress = ownPlain[1].trim();
      if (status === 'none') status = 'unconfirmed';
      continue;
    }

    if (
      /Matching server connection resumed/i.test(line) ||
      /Successfully registered/i.test(line)
    ) {
      matchmakingConnected = true;
      continue;
    }

    if (
      /Couldn't reach pingpong/i.test(line) ||
      /Failed to determine own address/i.test(line) ||
      /Cannot reach matching server/i.test(line) ||
      /NAT punch.*failed/i.test(line)
    ) {
      status = 'failed';
      failureReason = line;
      continue;
    }
  }

  return {
    status,
    externalAddress,
    confirmedBy,
    matchmakingConnected,
    failureReason,
  };
}

@Injectable()
export class UdpPortCheckService {
  private cachedPublicIp = '';
  private cachedPublicIpAt = 0;

  constructor(
    private readonly instances: InstancesService,
    private readonly runtime: RuntimeService,
    private readonly paths: PathsService,
  ) {}

  private readLogTail(logPath: string): string {
    if (!logPath || !existsSync(logPath)) return '';
    let fd: number | null = null;
    try {
      const size = statSync(logPath).size;
      const readLen = Math.min(size, LOG_TAIL_MAX_BYTES);
      if (readLen <= 0) return '';
      const start = Math.max(0, size - readLen);
      const buf = Buffer.alloc(readLen);
      fd = openSync(logPath, 'r');
      readSync(fd, buf, 0, readLen, start);
      return buf.toString('utf8');
    } catch {
      return '';
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
  }

  private readVisibilityPublic(serverPath: string): boolean | null {
    try {
      const pm = new PathManager(serverPath);
      const candidates = [
        pm.serverSettings,
        join(serverPath, 'data', 'server-settings.json'),
      ];
      const settingsPath = candidates.find((p) => existsSync(p));
      if (!settingsPath) return null;
      const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
        visibility?: { public?: unknown };
      };
      if (typeof parsed?.visibility?.public === 'boolean') {
        return parsed.visibility.public;
      }
      return null;
    } catch {
      return null;
    }
  }

  private async detectLocalUdpBind(
    port: number,
  ): Promise<{ listening: boolean; addresses: string[] }> {
    if (process.platform === 'win32') {
      try {
        const { stdout } = await execFileAsync(
          'netstat',
          ['-ano', '-p', 'udp'],
          { windowsHide: true, timeout: 10_000, maxBuffer: 2 * 1024 * 1024 },
        );
        const addresses = new Set<string>();
        const portSuffix = `:${port}`;
        for (const rawLine of stdout.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!/^UDP\s+/i.test(line)) continue;
          const cols = line.split(/\s+/);
          const localAddr = cols[1] || '';
          if (localAddr.endsWith(portSuffix)) {
            addresses.add(localAddr);
          }
        }
        return {
          listening: addresses.size > 0,
          addresses: Array.from(addresses),
        };
      } catch {
        return { listening: false, addresses: [] };
      }
    }

    if (process.platform === 'linux') {
      try {
        const { stdout } = await execFileAsync(
          'ss',
          ['-H', '-uln', `sport = :${port}`],
          { timeout: 10_000, maxBuffer: 1024 * 1024 },
        );
        const addresses = new Set<string>();
        for (const rawLine of stdout.split(/\r?\n/)) {
          const cols = rawLine.trim().split(/\s+/);
          if (cols[3]) addresses.add(cols[3]);
        }
        return {
          listening: addresses.size > 0,
          addresses: Array.from(addresses),
        };
      } catch {
        return { listening: false, addresses: [] };
      }
    }

    return { listening: false, addresses: [] };
  }

  private async detectFirewallStatus(port: number): Promise<{
    status: UdpFirewallStatus;
    ruleName: string;
  }> {
    if (isDockerContainer()) {
      return { status: 'docker_host', ruleName: '' };
    }

    if (process.platform === 'win32') {
      const ruleName = factorioWindowsFirewallRuleName(port);
      const exists = await windowsAdvfirewallRuleExists(ruleName);
      return {
        status: exists ? 'allowed' : 'missing',
        ruleName,
      };
    }

    if (process.platform === 'linux' && linuxIsElevated()) {
      try {
        await execFileAsync(
          'iptables',
          [
            '-w',
            '5',
            '-C',
            'INPUT',
            '-p',
            'udp',
            '--dport',
            String(port),
            '-j',
            'ACCEPT',
          ],
          { timeout: 10_000 },
        );
        return { status: 'allowed', ruleName: `iptables UDP/${port}` };
      } catch {
        return { status: 'missing', ruleName: `iptables UDP/${port}` };
      }
    }

    return { status: 'unknown', ruleName: '' };
  }

  private async detectPublicIpv4(): Promise<string> {
    if (
      this.cachedPublicIp &&
      Date.now() - this.cachedPublicIpAt < PUBLIC_IP_CACHE_TTL_MS
    ) {
      return this.cachedPublicIp;
    }

    for (const url of ['https://api.ipify.org', 'https://ifconfig.me/ip']) {
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Factorio-Control-Center' },
          signal: AbortSignal.timeout(3_500),
        });
        if (!res.ok) continue;
        const text = (await res.text()).trim();
        if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)) {
          this.cachedPublicIp = text;
          this.cachedPublicIpAt = Date.now();
          return text;
        }
      } catch {
        /* try next provider */
      }
    }
    return '';
  }

  async checkInstance(
    requestedInstanceId?: string,
  ): Promise<UdpPortCheckResult | { ok: false; error: string }> {
    const state = this.instances.load();
    const targetId =
      String(requestedInstanceId || '').trim() || state.selectedId;
    const item =
      state.items.find((x) => x.id === targetId) || state.items[0] || null;
    if (!item) {
      return { ok: false, error: 'no_instance_configured' };
    }

    const parsedPort = Number.parseInt(String(item.port || '34197').trim(), 10);
    const gamePort =
      Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535
        ? parsedPort
        : 34197;

    const serverRunning = this.runtime.isRunning(item.id);
    const visibilityPublic = this.readVisibilityPublic(item.serverPath);
    const hostLanIps = listHostIPv4();

    const [localBind, firewall, publicIpv4] = await Promise.all([
      this.detectLocalUdpBind(gamePort),
      this.detectFirewallStatus(gamePort),
      this.detectPublicIpv4(),
    ]);

    let natTopology: UdpNatTopology = 'unknown';
    if (publicIpv4) {
      if (hostLanIps.includes(publicIpv4)) {
        natTopology = 'direct_public';
      } else if (isCgnatIpv4(publicIpv4)) {
        natTopology = 'cgnat';
      } else {
        natTopology = 'behind_nat';
      }
    }

    const logText = this.readLogTail(this.paths.instanceLogPath(item.id));
    const natLog = parseFactorioLogNatStatus(logText);

    let externalStatus: UdpExternalStatus;
    if (!serverRunning) {
      externalStatus = 'server_stopped';
    } else if (natLog.status === 'confirmed') {
      externalStatus = 'confirmed';
    } else if (visibilityPublic === false) {
      externalStatus = 'private_server';
    } else if (natLog.status === 'failed' || natLog.status === 'unconfirmed') {
      externalStatus = 'unreachable_or_blocked';
    } else {
      externalStatus = 'pending';
    }

    const hints: string[] = [];
    if (!serverRunning) {
      hints.push('server_stopped');
    } else if (!localBind.listening) {
      hints.push('udp_socket_not_listening');
    }
    if (firewall.status === 'missing') {
      hints.push('firewall_rule_missing');
    } else if (firewall.status === 'docker_host') {
      hints.push('docker_udp_publish_check');
    }
    if (natTopology === 'cgnat') {
      hints.push('cgnat_detected');
    } else if (natTopology === 'behind_nat' && externalStatus !== 'confirmed') {
      hints.push('router_port_forward_needed');
    }
    if (externalStatus === 'private_server') {
      hints.push('private_server_no_pingpong');
    } else if (externalStatus === 'unreachable_or_blocked') {
      hints.push('pingpong_unconfirmed');
    }

    let verdict: 'ok' | 'warning' | 'error' = 'ok';
    if (
      (serverRunning && !localBind.listening) ||
      externalStatus === 'unreachable_or_blocked' ||
      natTopology === 'cgnat'
    ) {
      verdict = 'error';
    } else if (
      !serverRunning ||
      firewall.status === 'missing' ||
      externalStatus === 'pending' ||
      (natTopology === 'behind_nat' && externalStatus !== 'confirmed')
    ) {
      verdict = 'warning';
    }

    return {
      ok: true,
      instanceId: item.id,
      instanceName: item.name,
      gamePort,
      serverRunning,
      visibilityPublic,
      localListening: localBind.listening,
      localBindAddresses: localBind.addresses,
      firewallStatus: firewall.status,
      firewallRuleName: firewall.ruleName,
      hostLanIps,
      publicIpv4,
      natTopology,
      externalStatus,
      confirmedExternalAddress: natLog.externalAddress,
      confirmedBy: natLog.confirmedBy,
      matchmakingConnected: natLog.matchmakingConnected,
      verdict,
      hints,
    };
  }
}
