#!/usr/bin/env node
/**
 * Factorio Control Center — Container & Service Healthcheck Probe.
 * Automatically resolves custom bind port and HTTP/HTTPS protocol from
 * environment variables, .env, or SQLite system_preferences.
 */
import { existsSync, readFileSync } from 'fs';
import http from 'http';
import https from 'https';
import { createRequire } from 'module';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const scriptRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = process.env.FCC_ROOT_DIR?.trim() || scriptRoot;
const dataDir = process.env.FCC_DATA_DIR?.trim() || join(root, 'data');
const dbPath =
  process.env.FCC_DB_PATH?.trim() || join(dataDir, 'db', 'fcc_database.sqlite');

function stripQuotes(val) {
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    return val.slice(1, -1).trim();
  }
  return val;
}

function parseEnvFile(envPath) {
  const out = {};
  if (!existsSync(envPath)) return out;
  try {
    for (const raw of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const kv = /^([^=]+)=(.*)$/.exec(line);
      if (!kv) continue;
      out[kv[1].trim()] = stripQuotes(kv[2].trim());
    }
  } catch {
    // ignore unreadable .env
  }
  return out;
}

function parseBool(val) {
  if (val === undefined || val === null || String(val).trim() === '') {
    return null;
  }
  return ['1', 'true', 'yes', 'on'].includes(String(val).trim().toLowerCase());
}

function parsePort(val) {
  if (val === undefined || val === null || String(val).trim() === '') {
    return null;
  }
  const n = parseInt(String(val).trim(), 10);
  return Number.isFinite(n) && n >= 1 && n <= 65535 ? n : null;
}

function readDbPrefs() {
  if (!existsSync(dbPath)) return { port: null, tls: null };
  let db;
  try {
    const Database = require('better-sqlite3');
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const portRow = db
      .prepare(
        "SELECT value FROM system_preferences WHERE key = 'web_panel.listen_port' LIMIT 1",
      )
      .get();
    const tlsRow = db
      .prepare(
        "SELECT value FROM system_preferences WHERE key = 'web_panel.tls_enabled' LIMIT 1",
      )
      .get();
    return {
      port: parsePort(portRow?.value),
      tls: parseBool(tlsRow?.value),
    };
  } catch {
    return { port: null, tls: null };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

function resolveTarget() {
  const fileEnv = parseEnvFile(join(root, '.env'));
  const dbPrefs = readDbPrefs();

  const port =
    parsePort(process.env.PORT) ??
    parsePort(fileEnv.PORT) ??
    dbPrefs.port ??
    8080;

  const tls =
    parseBool(process.env.TLS_ENABLED) ??
    parseBool(fileEnv.TLS_ENABLED) ??
    dbPrefs.tls ??
    false;

  return { port, tls };
}

const { port, tls } = resolveTarget();
const client = tls ? https : http;

const req = client.request(
  {
    hostname: '127.0.0.1',
    port,
    path: '/api/health',
    method: 'GET',
    timeout: 4000,
    rejectUnauthorized: false,
  },
  (res) => {
    res.resume();
    process.exit(res.statusCode === 200 ? 0 : 1);
  },
);

req.on('timeout', () => {
  req.destroy();
  process.exit(1);
});

req.on('error', () => {
  process.exit(1);
});

req.end();
