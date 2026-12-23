import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  ensureBootstrapEnv,
  type PersistedPanelSecrets,
} from './env-bootstrap.util';

describe('ensureBootstrapEnv', () => {
  let root: string;
  let envPath: string;
  let envExamplePath: string;
  let dataDir: string;
  let secretsPath: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fcc-env-boot-'));
    envPath = join(root, '.env');
    envExamplePath = join(root, '.env.example');
    dataDir = join(root, 'data');
    secretsPath = join(dataDir, 'security', 'panel-secrets.json');
    writeFileSync(
      envExamplePath,
      'HOST=\nPORT=\nAPI_TOKEN=\nAPP_SECRET=\n',
      'utf8',
    );
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps secrets strictly in root .env on standalone (non-Docker) installs without creating panel-secrets.json', () => {
    ensureBootstrapEnv({
      envPath,
      envExamplePath,
      dataDir,
      processEnv: {},
      isDocker: false,
      log: () => undefined,
    });

    const envText = readFileSync(envPath, 'utf8');
    expect(envText).toMatch(/API_TOKEN=\S+/);
    expect(envText).toMatch(/APP_SECRET=\S+/);
    expect(existsSync(secretsPath)).toBe(false);
  });

  it('persists generated tokens in data/security inside Docker and restores them on container recreation', () => {
    ensureBootstrapEnv({
      envPath,
      envExamplePath,
      dataDir,
      processEnv: {},
      isDocker: true,
      log: () => undefined,
    });
    const first = JSON.parse(
      readFileSync(secretsPath, 'utf8'),
    ) as PersistedPanelSecrets;
    expect(first.apiToken).toBeTruthy();
    expect(first.appSecret).toBeTruthy();

    // Simulate container upgrade: /app/.env is gone, /app/data volume remains
    unlinkSync(envPath);

    ensureBootstrapEnv({
      envPath,
      envExamplePath,
      dataDir,
      processEnv: {},
      isDocker: true,
      log: () => undefined,
    });

    const envText = readFileSync(envPath, 'utf8');
    expect(envText).toContain(`API_TOKEN=${first.apiToken}`);
    expect(envText).toContain(`APP_SECRET=${first.appSecret}`);
  });

  it('does not create panel-secrets.json in Docker when keys are supplied via environment variables', () => {
    ensureBootstrapEnv({
      envPath,
      envExamplePath,
      dataDir,
      processEnv: {
        API_TOKEN: 'env-supplied-token',
        APP_SECRET: 'env-supplied$$secret',
      },
      isDocker: true,
      log: () => undefined,
    });

    expect(existsSync(secretsPath)).toBe(false);
    const envText = readFileSync(envPath, 'utf8');
    expect(envText).toContain('API_TOKEN=env-supplied-token');
    expect(envText).toContain('APP_SECRET=env-supplied$$secret');
  });

  it('syncs existing .env values into data/security in Docker and fills missing keys', () => {
    writeFileSync(envPath, 'API_TOKEN="custom-tok"\nAPP_SECRET=\n', 'utf8');

    ensureBootstrapEnv({
      envPath,
      envExamplePath,
      dataDir,
      processEnv: {},
      isDocker: true,
      log: () => undefined,
    });

    const persisted = JSON.parse(
      readFileSync(secretsPath, 'utf8'),
    ) as PersistedPanelSecrets;
    expect(persisted.apiToken).toBe('custom-tok');
    expect(persisted.appSecret).toBeTruthy();
    expect(readFileSync(envPath, 'utf8')).toContain(
      `APP_SECRET=${persisted.appSecret}`,
    );
  });

  it('bootstraps tokens into memory and data/security even when .env.example is missing', () => {
    unlinkSync(envExamplePath);
    const procEnv: NodeJS.ProcessEnv = {};

    ensureBootstrapEnv({
      envPath,
      envExamplePath,
      dataDir,
      processEnv: procEnv,
      isDocker: true,
      log: () => undefined,
    });

    expect(procEnv.API_TOKEN).toBeTruthy();
    expect(procEnv.APP_SECRET).toBeTruthy();
    expect(existsSync(secretsPath)).toBe(true);
  });
});
