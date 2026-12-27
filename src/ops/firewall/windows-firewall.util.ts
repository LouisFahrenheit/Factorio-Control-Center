import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import { win32 } from 'path';

const execFileAsync = promisify(execFile);

const EXEC_OPTS = {
  windowsHide: true,
  timeout: 90_000,
  maxBuffer: 4 * 1024 * 1024,
};

export type WindowsFirewallProfile = 'any' | 'private,public' | 'private';

export function normalizeWindowsFirewallProfile(
  raw: unknown,
): WindowsFirewallProfile {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (val === 'private') return 'private';
  if (val === 'private,public' || val === 'public,private') {
    return 'private,public';
  }
  return 'any';
}

export function factorioWindowsFirewallRuleName(port: number): string {
  return `FCC-Server-UDP-${port}`;
}

export function windowsIsElevated(): boolean {
  if (process.platform !== 'win32') return false;
  try {
    execFileSync('net', ['session'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function windowsShowAdvfirewallRule(
  ruleName: string,
  verbose = false,
): Promise<string | null> {
  try {
    const args = [
      'advfirewall',
      'firewall',
      'show',
      'rule',
      `name=${ruleName}`,
    ];
    if (verbose) args.push('verbose');
    const { stdout, stderr } = await execFileAsync('netsh', args, {
      ...EXEC_OPTS,
      timeout: 45_000,
    });
    const out = `${stdout || ''}${stderr || ''}`;
    const low = out.toLowerCase();
    if (low.includes('no rules match') || !out.trim()) return null;
    return out;
  } catch {
    return null;
  }
}

export async function windowsAdvfirewallRuleExists(
  ruleName: string,
): Promise<boolean> {
  return (await windowsShowAdvfirewallRule(ruleName, false)) !== null;
}

/**
 * Checks whether an existing FCC rule output already matches the desired executable
 * path and firewall profile marker (locale-independent ASCII marker).
 */
export function windowsRuleOutputMatches(
  verboseOutput: string,
  programExe: string,
  profile: WindowsFirewallProfile,
): boolean {
  const low = verboseOutput.toLowerCase();
  const trimmed = String(programExe || '').trim();
  if (!trimmed) return false;
  const prog = win32.resolve(trimmed).toLowerCase();
  if (!low.includes(prog)) return false;

  const marker = `fcc-profile:${profile}`;
  if (low.includes(marker)) return true;

  // Legacy rules created before profile tagging default to 'any'
  if (profile === 'any' && !low.includes('fcc-profile:')) {
    return true;
  }
  return false;
}

export async function windowsRemoveFactorioUdpRule(
  port: number,
): Promise<{ ok: boolean; detail: string; removed: boolean }> {
  if (port < 1 || port > 65535) {
    return { ok: false, detail: 'invalid port', removed: false };
  }

  const ruleName = factorioWindowsFirewallRuleName(port);
  if (!(await windowsAdvfirewallRuleExists(ruleName))) {
    return { ok: true, detail: '', removed: false };
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      'netsh',
      ['advfirewall', 'firewall', 'delete', 'rule', `name=${ruleName}`],
      EXEC_OPTS,
    );
    const combined = `${stdout || ''}${stderr || ''}`.trim();
    if (!(await windowsAdvfirewallRuleExists(ruleName))) {
      return { ok: true, detail: '', removed: true };
    }
    return { ok: false, detail: combined || 'netsh failed', removed: false };
  } catch (e) {
    if (!(await windowsAdvfirewallRuleExists(ruleName))) {
      return { ok: true, detail: '', removed: true };
    }
    const msg = e instanceof Error ? e.message : String(e);
    if (/timeout/i.test(msg)) {
      return { ok: false, detail: 'timeout', removed: false };
    }
    return { ok: false, detail: msg, removed: false };
  }
}

export async function windowsAddFactorioUdpRule(
  programExe: string,
  port: number,
  profile: WindowsFirewallProfile = 'any',
): Promise<{ ok: boolean; detail: string; created: boolean }> {
  const prog = win32.resolve(String(programExe || '').trim());
  if (port < 1 || port > 65535) {
    return { ok: false, detail: 'invalid port', created: false };
  }

  const normalizedProfile = normalizeWindowsFirewallProfile(profile);
  const ruleName = factorioWindowsFirewallRuleName(port);
  const existingVerbose = await windowsShowAdvfirewallRule(ruleName, true);
  if (existingVerbose !== null) {
    if (windowsRuleOutputMatches(existingVerbose, prog, normalizedProfile)) {
      return { ok: true, detail: '', created: false };
    }
    // Program path or profile changed: remove stale rule before adding updated one.
    const removed = await windowsRemoveFactorioUdpRule(port);
    if (!removed.ok) {
      return { ok: false, detail: removed.detail, created: false };
    }
  }

  const args = [
    'advfirewall',
    'firewall',
    'add',
    'rule',
    `name=${ruleName}`,
    'dir=in',
    'action=allow',
    'protocol=UDP',
    `localport=${port}`,
    `program=${prog}`,
    `profile=${normalizedProfile}`,
    `description=FCC-Profile:${normalizedProfile}`,
  ];
  try {
    const { stdout, stderr } = await execFileAsync('netsh', args, EXEC_OPTS);
    const combined = `${stdout || ''}${stderr || ''}`.trim();
    if (await windowsAdvfirewallRuleExists(ruleName)) {
      return { ok: true, detail: '', created: true };
    }
    const low = combined.toLowerCase();
    if (
      low.includes('already exists') ||
      low.includes('already been created') ||
      low.includes('duplicate')
    ) {
      return { ok: true, detail: '', created: false };
    }
    return { ok: false, detail: combined || 'netsh failed', created: false };
  } catch (e) {
    if (await windowsAdvfirewallRuleExists(ruleName)) {
      return { ok: true, detail: '', created: true };
    }
    const msg = e instanceof Error ? e.message : String(e);
    if (/timeout/i.test(msg)) {
      return { ok: false, detail: 'timeout', created: false };
    }
    return { ok: false, detail: msg, created: false };
  }
}
