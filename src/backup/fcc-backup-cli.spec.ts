import { execFileSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type SqliteConstructor = new (
  filename: string,
  options?: { readonly?: boolean; fileMustExist?: boolean },
) => SqliteDatabase;

const localRequire = createRequire(__filename);
const Database = localRequire('better-sqlite3') as SqliteConstructor;

describe('scripts/fcc-backup.mjs CLI', () => {
  const scriptPath = resolve(
    __dirname,
    '..',
    '..',
    'scripts',
    'fcc-backup.mjs',
  );
  let rootDir: string;
  let dbDir: string;
  let backupsDir: string;

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'fcc-backup-cli-'));
    dbDir = join(rootDir, 'data', 'db');
    backupsDir = join(rootDir, 'data', 'backups');
    mkdirSync(dbDir, { recursive: true });
    mkdirSync(join(rootDir, 'data', 'security', 'tls'), { recursive: true });
    mkdirSync(join(rootDir, 'data', 'storage', 'map_presets'), {
      recursive: true,
    });
    mkdirSync(join(rootDir, 'data', 'storage', 'commands'), {
      recursive: true,
    });

    writeFileSync(
      join(rootDir, 'package.json'),
      JSON.stringify({ version: '1.3.3' }),
      'utf8',
    );
    writeFileSync(
      join(rootDir, '.env'),
      'PORT=8080\nAPP_SECRET=orig\n',
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'data', 'security', 'tls', 'cert.pem'),
      'CERT_V1',
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'data', 'storage', 'map_presets', 'index.json'),
      '{"presets":["p1"]}',
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'data', 'storage', 'commands', 'server_commands.json'),
      '{"version":"2.0","categories":{}}',
      'utf8',
    );

    const db = new Database(join(dbDir, 'fcc_database.sqlite'));
    db.exec(
      'CREATE TABLE system_preferences (key TEXT PRIMARY KEY, value TEXT);',
    );
    db.prepare('INSERT INTO system_preferences (key, value) VALUES (?, ?)').run(
      'web_panel.listen_port',
      '9090',
    );
    db.close();
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  function runCli(args: string[]): string {
    return execFileSync(process.execPath, [scriptPath, ...args], {
      env: {
        ...process.env,
        FCC_ROOT_DIR: rootDir,
        FCC_DATA_DIR: join(rootDir, 'data'),
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  it('creates, lists, restores (preserving .env unless --restore-env), and deletes panel backups', () => {
    const createOut = runCli(['create']);
    expect(createOut).toContain('Backup created:');

    const archives = readdirSync(backupsDir).filter((f) => f.endsWith('.zip'));
    expect(archives).toHaveLength(1);

    const listOut = runCli(['list']);
    expect(listOut).toContain(archives[0]);
    expect(listOut).toContain('v1.3.3');

    // Mutate local state to verify restoration
    writeFileSync(
      join(rootDir, '.env'),
      'PORT=7777\nAPP_SECRET=changed\n',
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'data', 'security', 'tls', 'cert.pem'),
      'CORRUPTED',
      'utf8',
    );
    writeFileSync(
      join(rootDir, 'data', 'storage', 'commands', 'server_commands.json'),
      '{"corrupted":true}',
      'utf8',
    );
    const mutatedDb = new Database(join(dbDir, 'fcc_database.sqlite'));
    mutatedDb
      .prepare('UPDATE system_preferences SET value = ? WHERE key = ?')
      .run('1111', 'web_panel.listen_port');
    mutatedDb.close();

    // Restore by index 1 without --restore-env -> DB and TLS restored, .env kept
    const restoreOut = runCli(['restore', '1', '-y']);
    expect(restoreOut).toContain('Restored from');

    expect(readFileSync(join(rootDir, '.env'), 'utf8')).toContain('PORT=7777');
    expect(
      readFileSync(
        join(rootDir, 'data', 'security', 'tls', 'cert.pem'),
        'utf8',
      ),
    ).toBe('CERT_V1');
    expect(
      readFileSync(
        join(rootDir, 'data', 'storage', 'commands', 'server_commands.json'),
        'utf8',
      ),
    ).toBe('{"version":"2.0","categories":{}}');

    const restoredDb = new Database(join(dbDir, 'fcc_database.sqlite'), {
      readonly: true,
    });
    const row = restoredDb
      .prepare(
        "SELECT value FROM system_preferences WHERE key = 'web_panel.listen_port'",
      )
      .get() as { value: string } | undefined;
    restoredDb.close();
    expect(row?.value).toBe('9090');

    // Pre-restore safety snapshot should exist
    const snaps = readdirSync(join(dbDir, 'snapshots'));
    expect(
      snaps.some((s) => s.startsWith('fcc_database_pre_cli_restore_')),
    ).toBe(true);

    // Restore with --restore-env -> overwrites .env too
    runCli([
      'restore',
      archives[0],
      '--mode=files_only',
      '--restore-env',
      '-y',
    ]);
    expect(readFileSync(join(rootDir, '.env'), 'utf8')).toContain('PORT=8080');

    // Delete backup by index
    runCli(['delete', '1', '-y']);
    expect(existsSync(join(backupsDir, archives[0]))).toBe(false);
  });
});
