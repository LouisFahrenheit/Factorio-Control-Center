import { execFileSync, spawn } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import * as http from 'http';
import { createRequire } from 'module';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

interface SqliteStatement {
  run(...params: unknown[]): unknown;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type SqliteConstructor = new (filename: string) => SqliteDatabase;

const localRequire = createRequire(__filename);
const Database = localRequire('better-sqlite3') as SqliteConstructor;

describe('CLI scripts: read-bind-port.mjs & healthcheck.mjs', () => {
  const readBindPortScript = resolve(
    __dirname,
    '..',
    '..',
    'scripts',
    'read-bind-port.mjs',
  );
  const healthcheckScript = resolve(
    __dirname,
    '..',
    '..',
    'scripts',
    'healthcheck.mjs',
  );

  let tempRoot: string;
  let dbDir: string;
  let dbPath: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'fcc-cli-scripts-'));
    dbDir = join(tempRoot, 'data', 'db');
    dbPath = join(dbDir, 'fcc_database.sqlite');
    mkdirSync(dbDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  function runReadBindPort(
    extraEnv: Record<string, string | undefined> = {},
  ): string {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      FCC_ROOT_DIR: tempRoot,
      FCC_DATA_DIR: join(tempRoot, 'data'),
      FCC_DB_PATH: dbPath,
    };
    delete env.PORT;
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
    return execFileSync(process.execPath, [readBindPortScript], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  }

  function runHealthcheck(
    extraEnv: Record<string, string | undefined> = {},
  ): Promise<number> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      FCC_ROOT_DIR: tempRoot,
      FCC_DATA_DIR: join(tempRoot, 'data'),
      FCC_DB_PATH: dbPath,
    };
    delete env.PORT;
    delete env.TLS_ENABLED;
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
    return new Promise<number>((resolveCode) => {
      const child = spawn(process.execPath, [healthcheckScript], {
        env,
        stdio: 'ignore',
      });
      child.on('close', (code) => resolveCode(code ?? 1));
      child.on('error', () => resolveCode(1));
    });
  }

  it('read-bind-port returns 8080 even when TLS is enabled without an explicit listen_port', () => {
    expect(runReadBindPort()).toBe('8080');

    writeFileSync(join(tempRoot, '.env'), 'TLS_ENABLED=true\n', 'utf8');
    expect(runReadBindPort()).toBe('8080');

    const db = new Database(dbPath);
    db.exec(
      'CREATE TABLE system_preferences (key TEXT PRIMARY KEY, value TEXT);',
    );
    db.prepare('INSERT INTO system_preferences (key, value) VALUES (?, ?)').run(
      'web_panel.tls_enabled',
      'true',
    );
    db.close();

    expect(runReadBindPort()).toBe('8080');
  });

  it('read-bind-port honors precedence: process.env.PORT > .env PORT > SQLite web_panel.listen_port', () => {
    const db = new Database(dbPath);
    db.exec(
      'CREATE TABLE system_preferences (key TEXT PRIMARY KEY, value TEXT);',
    );
    db.prepare('INSERT INTO system_preferences (key, value) VALUES (?, ?)').run(
      'web_panel.listen_port',
      '9191',
    );
    db.close();

    expect(runReadBindPort()).toBe('9191');

    writeFileSync(join(tempRoot, '.env'), 'PORT=7272\n', 'utf8');
    expect(runReadBindPort()).toBe('7272');

    expect(runReadBindPort({ PORT: '6363' })).toBe('6363');
  });

  it('healthcheck.mjs exits 0 on HTTP 200 /api/health and 1 on 503 or unreachable port', async () => {
    let statusCodeToReturn = 200;
    const server = http.createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(statusCodeToReturn, {
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ ok: statusCodeToReturn === 200 }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as AddressInfo).port;

    try {
      expect(await runHealthcheck({ PORT: String(port) })).toBe(0);

      statusCodeToReturn = 503;
      expect(await runHealthcheck({ PORT: String(port) })).toBe(1);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }

    // Closed port must exit non-zero
    expect(await runHealthcheck({ PORT: String(port) })).toBe(1);
  });
});
