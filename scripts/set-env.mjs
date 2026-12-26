/**
 * Safely updates .env key/value pairs from CLI flags.
 * Usage:
 *   node scripts/set-env.mjs [--file <path>] [--host <ip>] [--port <port>]
 *     [--public-url <url>] [--public-host <host>] [--public-port <port>]
 *     [--set KEY=VALUE ...] [--unset KEY ...]
 */
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { EOL } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultRoot = process.env.FCC_ROOT_DIR?.trim() || scriptRoot;

function validatePort(raw, flagName) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${flagName}: "${raw}" (must be 1..65535)`);
  }
  const n = parseInt(trimmed, 10);
  if (!Number.isFinite(n) || n < 1 || n > 65535) {
    throw new Error(`Invalid ${flagName}: "${raw}" (must be 1..65535)`);
  }
  return String(n);
}

function validateSingleLine(raw, flagName) {
  const trimmed = String(raw ?? '').trim();
  if (/[\r\n]/.test(trimmed)) {
    throw new Error(`Invalid ${flagName}: newlines are not allowed`);
  }
  return trimmed;
}

function parsePublicUrl(raw) {
  const trimmed = validateSingleLine(raw, '--public-url');
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `Invalid --public-url: "${raw}" (expected http:// or https:// URL)`,
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Invalid --public-url: "${raw}" (protocol must be http: or https:)`,
    );
  }
  const host = parsed.hostname;
  if (!host) {
    throw new Error(`Invalid --public-url: "${raw}" (missing hostname)`);
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const isDefaultPort =
    (parsed.protocol === 'https:' && port === '443') ||
    (parsed.protocol === 'http:' && port === '80');
  const origin = `${parsed.protocol}//${host}${isDefaultPort ? '' : `:${port}`}`;
  return { host, port, origin };
}

function parseArgs(argv) {
  let envFile = join(defaultRoot, '.env');
  const updates = new Map();
  let publicUrlParsed = null;
  let explicitPublicHost = null;
  let explicitPublicPort = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      return argv[i];
    };

    if (arg === '--file') {
      envFile = resolve(validateSingleLine(next(), '--file'));
    } else if (arg === '--host') {
      updates.set('HOST', validateSingleLine(next(), '--host'));
    } else if (arg === '--port') {
      updates.set('PORT', validatePort(next(), '--port'));
    } else if (arg === '--public-url') {
      publicUrlParsed = parsePublicUrl(next());
    } else if (arg === '--public-host') {
      explicitPublicHost = validateSingleLine(next(), '--public-host');
    } else if (arg === '--public-port') {
      explicitPublicPort = validatePort(next(), '--public-port');
    } else if (arg === '--set') {
      const pair = validateSingleLine(next(), '--set');
      const eqIdx = pair.indexOf('=');
      if (eqIdx <= 0) {
        throw new Error(`Invalid --set "${pair}" (expected KEY=VALUE)`);
      }
      const key = pair.slice(0, eqIdx).trim();
      const val = pair.slice(eqIdx + 1);
      if (!/^[A-Z0-9_]+$/i.test(key)) {
        throw new Error(`Invalid env key "${key}"`);
      }
      updates.set(key, val);
    } else if (arg === '--unset') {
      const key = validateSingleLine(next(), '--unset');
      if (!/^[A-Z0-9_]+$/i.test(key)) {
        throw new Error(`Invalid env key "${key}"`);
      }
      updates.set(key, '');
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (publicUrlParsed) {
    updates.set('PUBLIC_URL', publicUrlParsed.origin);
    updates.set('PUBLIC_HOST', publicUrlParsed.host);
    updates.set('PUBLIC_PORT', publicUrlParsed.port);
  }
  if (explicitPublicHost !== null) {
    updates.set('PUBLIC_HOST', explicitPublicHost);
  }
  if (explicitPublicPort !== null) {
    updates.set('PUBLIC_PORT', explicitPublicPort);
  }

  return { envFile, updates };
}

function applyUpdates(envFile, updates) {
  if (updates.size === 0) return;

  let content = '';
  if (existsSync(envFile)) {
    content = readFileSync(envFile, 'utf8');
  } else {
    const examplePath = join(dirname(envFile), '.env.example');
    if (existsSync(examplePath)) {
      content = readFileSync(examplePath, 'utf8');
    }
  }

  const newline = content.includes('\r\n')
    ? '\r\n'
    : content.includes('\n')
      ? '\n'
      : EOL;
  const lines = content ? content.split(/\r?\n/) : [];
  // Remove trailing empty line caused by final newline so we append cleanly
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const remaining = new Map(updates);

  // First pass: replace existing uncommented KEY=... entries
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*([A-Z0-9_]+)\s*=/.exec(lines[i]);
    if (m && remaining.has(m[1])) {
      const key = m[1];
      lines[i] = `${key}=${remaining.get(key)}`;
      remaining.delete(key);
    }
  }

  // Second pass: uncomment commented # KEY=... entries if present
  if (remaining.size > 0) {
    for (let i = 0; i < lines.length; i++) {
      const m = /^\s*#\s*([A-Z0-9_]+)\s*=/.exec(lines[i]);
      if (m && remaining.has(m[1])) {
        const key = m[1];
        lines[i] = `${key}=${remaining.get(key)}`;
        remaining.delete(key);
      }
    }
  }

  // Third pass: append any keys not yet present
  for (const [key, val] of remaining.entries()) {
    lines.push(`${key}=${val}`);
  }

  writeFileSync(envFile, `${lines.join(newline)}${newline}`, 'utf8');
}

try {
  const { envFile, updates } = parseArgs(process.argv.slice(2));
  applyUpdates(envFile, updates);
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`ERROR: ${msg}\n`);
  process.exit(1);
}
