/**
 * Prints the configured TCP bind port (process.env.PORT -> .env PORT -> SQLite system_preferences -> 8080).
 * Usage: node scripts/read-bind-port.mjs
 */
import { readFileSync, existsSync } from 'fs';
import { createRequire } from 'module';
import { join, dirname } from 'path';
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

function parseEnv(text) {
  const env = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const kv = /^([^=]+)=(.*)$/.exec(line);
    if (!kv) continue;
    env[kv[1].trim()] = stripQuotes(kv[2].trim());
  }
  return env;
}

function validPort(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return null;
  }
  const n = parseInt(String(raw).trim(), 10);
  return Number.isFinite(n) && n >= 1 && n <= 65535 ? n : null;
}

function readPortFromSqlite() {
  if (!existsSync(dbPath)) return null;
  let db;
  try {
    const Database = require('better-sqlite3');
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const row = db
      .prepare(
        "SELECT value FROM system_preferences WHERE key = 'web_panel.listen_port' LIMIT 1",
      )
      .get();
    return validPort(row?.value);
  } catch {
    // Database locked, uninitialized, or native addon not installed yet
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
  return null;
}

function main() {
  // 1. Check process environment PORT first
  const procPort = validPort(process.env.PORT);
  if (procPort !== null) {
    console.log(String(procPort));
    return;
  }

  // 2. Check .env PORT (non-empty PORT overrides DB)
  const envPath = join(root, '.env');
  if (existsSync(envPath)) {
    const env = parseEnv(readFileSync(envPath, 'utf-8'));
    const envPort = validPort(env.PORT);
    if (envPort !== null) {
      console.log(String(envPort));
      return;
    }
  }

  // 3. Check SQLite system_preferences (web_panel.listen_port)
  const dbPort = readPortFromSqlite();
  if (dbPort !== null) {
    console.log(String(dbPort));
    return;
  }

  // Default matches resolveBindPort() in web-panel-bind.util.ts (8080 regardless of TLS)
  console.log('8080');
}

main();
