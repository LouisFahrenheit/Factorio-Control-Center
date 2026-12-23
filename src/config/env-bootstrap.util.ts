import { randomBytes } from 'crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { dirname, join } from 'path';
import { isDockerContainer } from '../common/docker.util';

export interface PersistedPanelSecrets {
  apiToken?: string;
  appSecret?: string;
}

export interface EnsureBootstrapEnvOptions {
  envPath: string;
  envExamplePath: string;
  dataDir: string;
  processEnv?: NodeJS.ProcessEnv;
  isDocker?: boolean;
  log?: (msg: string) => void;
}

function readPersistedSecrets(filePath: string): PersistedPanelSecrets {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const rec = parsed as Record<string, unknown>;
    return {
      apiToken:
        typeof rec.apiToken === 'string' && rec.apiToken.trim()
          ? rec.apiToken.trim()
          : undefined,
      appSecret:
        typeof rec.appSecret === 'string' && rec.appSecret.trim()
          ? rec.appSecret.trim()
          : undefined,
    };
  } catch {
    return {};
  }
}

function syncPersistedSecrets(
  filePath: string,
  secrets: PersistedPanelSecrets,
): void {
  const payload: PersistedPanelSecrets = {};
  if (secrets.apiToken) payload.apiToken = secrets.apiToken;
  if (secrets.appSecret) payload.appSecret = secrets.appSecret;

  if (!payload.apiToken && !payload.appSecret) {
    return;
  }

  try {
    const dir = dirname(filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    writeFileSync(filePath, JSON.stringify(payload, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    if (process.platform !== 'win32') {
      chmodSync(filePath, 0o600);
    }
  } catch {
    /* best-effort persistence on read-only data mounts */
  }
}

function extractEnvValue(content: string, key: string): string {
  const match = new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, 'm').exec(content);
  if (!match) return '';
  return match[1]
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim();
}

function upsertEnvKey(content: string, key: string, value: string): string {
  const keyRegex = new RegExp(`^\\s*#?\\s*${key}\\s*=.*$`, 'm');
  if (keyRegex.test(content)) {
    return content.replace(keyRegex, () => `${key}=${value}`);
  }
  const suffix = content.endsWith('\n') || content.length === 0 ? '' : '\n';
  return `${content}${suffix}${key}=${value}\n`;
}

function tryWriteEnvFile(envPath: string, content: string): boolean {
  try {
    writeFileSync(envPath, content, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') {
      try {
        chmodSync(envPath, 0o600);
      } catch {
        /* ignore */
      }
    }
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EACCES' || code === 'EROFS' || code === 'EPERM') {
      return false;
    }
    throw err;
  }
}

/**
 * Ensures `.env` (or in-memory environment when `/app` is read-only) holds
 * non-empty `API_TOKEN` and `APP_SECRET`.
 *
 * Outside Docker, secrets live exclusively in the root `.env` unless `.env`
 * is read-only. Inside Docker, auto-generated secrets not supplied via
 * container `environment:` are mirrored to `<dataDir>/security/panel-secrets.json`
 * (`0600`) so `docker compose pull && up -d` and non-root containers preserve
 * encryption keys across image updates.
 */
export function ensureBootstrapEnv(opts: EnsureBootstrapEnvOptions): void {
  const {
    envPath,
    envExamplePath,
    dataDir,
    processEnv = process.env,
    isDocker = isDockerContainer(),
    log = (msg: string) => console.log(msg),
  } = opts;

  const secretsPath = join(dataDir, 'security', 'panel-secrets.json');
  const persisted =
    isDocker || existsSync(secretsPath)
      ? readPersistedSecrets(secretsPath)
      : {};
  const envApiToken = (processEnv.API_TOKEN || '').trim();
  const envAppSecret = (processEnv.APP_SECRET || '').trim();

  if (!existsSync(envPath)) {
    let content = existsSync(envExamplePath)
      ? readFileSync(envExamplePath, 'utf8')
      : 'API_TOKEN=\nAPP_SECRET=\n';
    const reusedFromVolume = Boolean(
      (isDocker || existsSync(secretsPath)) &&
      !envAppSecret &&
      (persisted.appSecret || persisted.apiToken),
    );
    const apiToken =
      envApiToken || persisted.apiToken || randomBytes(32).toString('hex');
    const appSecret =
      envAppSecret || persisted.appSecret || randomBytes(32).toString('base64');

    content = upsertEnvKey(content, 'API_TOKEN', apiToken);
    content = upsertEnvKey(content, 'APP_SECRET', appSecret);

    if (!envApiToken) processEnv.API_TOKEN = apiToken;
    if (!envAppSecret) processEnv.APP_SECRET = appSecret;

    const wroteEnv = tryWriteEnvFile(envPath, content);

    if (isDocker || !wroteEnv) {
      syncPersistedSecrets(secretsPath, {
        apiToken: envApiToken ? undefined : apiToken,
        appSecret: envAppSecret ? undefined : appSecret,
      });
    }

    if (!wroteEnv) {
      log(
        '[Bootstrap] Root .env path is read-only; persisted generated tokens to data/security.',
      );
      return;
    }

    log(
      reusedFromVolume
        ? '[Bootstrap] Restored .env tokens from persistent data volume.'
        : '[Bootstrap] Created new .env file with secure tokens.',
    );
    return;
  }

  let content = readFileSync(envPath, 'utf8');
  let modified = false;

  let apiToken = extractEnvValue(content, 'API_TOKEN');
  if (!apiToken) {
    apiToken =
      envApiToken || persisted.apiToken || randomBytes(32).toString('hex');
    content = upsertEnvKey(content, 'API_TOKEN', apiToken);
    modified = true;
  }

  let appSecret = extractEnvValue(content, 'APP_SECRET');
  if (!appSecret) {
    appSecret =
      envAppSecret || persisted.appSecret || randomBytes(32).toString('base64');
    content = upsertEnvKey(content, 'APP_SECRET', appSecret);
    modified = true;
  }

  if (!envApiToken) processEnv.API_TOKEN = apiToken;
  if (!envAppSecret) processEnv.APP_SECRET = appSecret;

  let wroteEnv = true;
  if (modified) {
    wroteEnv = tryWriteEnvFile(envPath, content);
    if (wroteEnv) {
      log('[Bootstrap] Generated missing secure tokens in existing .env file.');
    } else {
      log(
        '[Bootstrap] Existing .env is read-only; keeping generated tokens in memory and data/security.',
      );
    }
  }

  if (isDocker || !wroteEnv) {
    syncPersistedSecrets(secretsPath, {
      apiToken: envApiToken ? undefined : apiToken,
      appSecret: envAppSecret ? undefined : appSecret,
    });
  }
}
