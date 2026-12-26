import {
  linuxAddFactorioUdpRule,
  linuxIsElevated,
  linuxRemoveFactorioUdpRule,
} from './linux-firewall.util';
import {
  normalizeWindowsFirewallProfile,
  windowsAddFactorioUdpRule,
  windowsIsElevated,
  windowsRemoveFactorioUdpRule,
  type WindowsFirewallProfile,
} from './windows-firewall.util';

export { normalizeWindowsFirewallProfile, type WindowsFirewallProfile };

export function platformFirewallIsElevated(): boolean {
  if (process.platform === 'win32') return windowsIsElevated();
  if (process.platform === 'linux') return linuxIsElevated();
  return false;
}

export function platformFirewallSupported(): boolean {
  return process.platform === 'win32' || process.platform === 'linux';
}

export async function platformFirewallAddUdpAllow(
  programExe: string,
  port: number,
  windowsProfile: WindowsFirewallProfile = 'any',
): Promise<{ ok: boolean; detail: string; created: boolean }> {
  if (process.platform === 'win32') {
    return windowsAddFactorioUdpRule(programExe, port, windowsProfile);
  }
  if (process.platform === 'linux') {
    return linuxAddFactorioUdpRule(programExe, port);
  }
  return {
    ok: false,
    detail: 'firewall auto-rule not supported on this OS',
    created: false,
  };
}

export async function platformFirewallRemoveUdpAllow(
  port: number,
): Promise<{ ok: boolean; detail: string; removed: boolean }> {
  if (process.platform === 'win32') {
    return windowsRemoveFactorioUdpRule(port);
  }
  if (process.platform === 'linux') {
    return linuxRemoveFactorioUdpRule(port);
  }
  return {
    ok: false,
    detail: 'firewall auto-rule not supported on this OS',
    removed: false,
  };
}
