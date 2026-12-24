import { safeTrim } from '../../common/trim.util';
import {
  isBuiltinModName,
  isOptionalDependencyString,
  isSpaceAgeDependency,
  parseDependencyModName,
} from '../mod-deps';
import { compareVersions } from '../ops-utils';

export interface ModPortalCheckResult {
  ok: boolean;
  version: string;
  error: string;
}

export interface ModCheckState {
  ok: boolean;
  running: boolean;
  started_at: number;
  finished_at: number;
  total: number;
  done: number;
  ok_count: number;
  failed: number;
  error: string;
  generation: number;
  results: Record<string, ModPortalCheckResult>;
}

export function createEmptyModCheckState(): ModCheckState {
  return {
    ok: true,
    running: false,
    started_at: 0,
    finished_at: 0,
    total: 0,
    done: 0,
    ok_count: 0,
    failed: 0,
    error: '',
    generation: 0,
    results: {},
  };
}

export function isValidModIdentifier(raw: string): boolean {
  if (!raw || raw.length > 120) return false;
  if (raw === '.' || raw === '..' || raw.includes('..')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[<>:"/\\|?*\x00-\x1f]/.test(raw)) return false;
  return true;
}

export function isValidModVersion(raw: string): boolean {
  return /^\d+(?:\.\d+){1,3}$/.test(raw);
}

export function parseCsvParam(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((x) => safeTrim(x).toLowerCase()).filter(Boolean);
  }
  const raw = safeTrim(val);
  if (!raw) return [];
  return raw
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

export function checkVersionConstraint(
  localVer: string,
  op: string,
  reqVer: string,
): boolean {
  if (!op || !reqVer) return true;
  const cmp = compareVersions(localVer, reqVer);
  switch (op) {
    case '>=':
      return cmp >= 0;
    case '<=':
      return cmp <= 0;
    case '!=':
      return cmp !== 0;
    case '>':
      return cmp > 0;
    case '<':
      return cmp < 0;
    case '=':
      return cmp === 0;
    default:
      return true;
  }
}

export function parseDepOperatorAndVersion(raw: string): {
  op: string;
  version: string;
} {
  const m = /(?<op>>=|<=|!=|>|<|=)\s*(?<ver>\d+(?:\.\d+)*)\s*$/.exec(
    raw.trim(),
  );
  if (!m?.groups) return { op: '', version: '' };
  return {
    op: m.groups.op || '',
    version: m.groups.ver || '',
  };
}

export function isPortalMissingMod(error?: string): boolean {
  const err = String(error || '').toLowerCase();
  return (
    err === 'http_404' ||
    err === 'not_found' ||
    err === 'no_release' ||
    err === 'builtin'
  );
}

export function extractManifestPortalDependencies(
  manifest: Record<string, unknown> | null,
  serverHasSpaceAge: boolean,
  modIdFromInput: (raw: string) => string,
): string[] {
  if (!manifest) return [];
  const deps = manifest.dependencies;
  if (!Array.isArray(deps)) return [];
  const out: string[] = [];
  for (const dep of deps) {
    const raw = String(dep || '');
    if (isOptionalDependencyString(raw)) continue;
    const name = modIdFromInput(parseDependencyModName(raw));
    if (!name || isBuiltinModName(name)) continue;
    if (!serverHasSpaceAge && isSpaceAgeDependency(raw)) continue;
    if (!out.some((x) => x.toLowerCase() === name.toLowerCase()))
      out.push(name);
  }
  return out;
}
