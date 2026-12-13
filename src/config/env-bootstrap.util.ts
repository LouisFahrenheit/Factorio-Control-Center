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

/**
 * Ensures `.env` exists and holds non-empty `API_TOKEN` and `APP_SECRET`.
 *
 * Outside Docker, secrets live exclusively in the root `.env` (separate from
 * `data/`). Inside Docker, any auto-generated secret not supplied via container
 * `environment:` is mirrored to `<dataDir>/security/panel-secrets.json` (`0600`)
 * so `docker compose pull && up -d` preserves encryption keys across image updates.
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
  const persisted = isDocker ? readPersistedSecrets(secretsPath) : {};
  const envApiToken = (processEnv.API_TOKEN || '').trim();
  const envAppSecret = (processEnv.APP_SECRET || '').trim();

  if (!existsSync(envPath) && existsSync(envExamplePath)) {
    let content = readFileSync(envExamplePath, 'utf8');
    const reusedFromVolume = Boolean(
      isDocker && !envAppSecret && (persisted.appSecret || persisted.apiToken),
    );
    const apiToken =
      envApiToken || persisted.apiToken || randomBytes(32).toString('hex');
    const appSecret =
      envAppSecret || persisted.appSecret || randomBytes(32).toString('base64');

    content = content.replace('API_TOKEN=', () => `API_TOKEN=${apiToken}`);
    content = content.replace('APP_SECRET=', () => `APP_SECRET=${appSecret}`);

    writeFileSync(envPath, content, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') {
      try {
        chmodSync(envPath, 0o600);
      } catch {
        /* ignore */
      }
    }

    if (isDocker) {
      syncPersistedSecrets(secretsPath, {
        apiToken: envApiToken ? undefined : apiToken,
        appSecret: envAppSecret ? undefined : appSecret,
      });
    }

    log(
      reusedFromVolume
        ? '[Bootstrap] Restored .env tokens from persistent data volume.'
        : '[Bootstrap] Created new .env file from .env.example with secure tokens.',
    );
    return;
  }

  if (existsSync(envPath)) {
    let content = readFileSync(envPath, 'utf8');
    let modified = false;

    let apiToken = extractEnvValue(content, 'API_TOKEN');
    if (!apiToken) {
      apiToken =
        envApiToken || persisted.apiToken || randomBytes(32).toString('hex');
      const keyRegex = /^\s*#?\s*API_TOKEN\s*=.*$/m;
      if (keyRegex.test(content)) {
        content = content.replace(keyRegex, () => `API_TOKEN=${apiToken}`);
      } else {
        content += `\nAPI_TOKEN=${apiToken}`;
      }
      modified = true;
    }

    let appSecret = extractEnvValue(content, 'APP_SECRET');
    if (!appSecret) {
      appSecret =
        envAppSecret ||
        persisted.appSecret ||
        randomBytes(32).toString('base64');
      const keyRegex = /^\s*#?\s*APP_SECRET\s*=.*$/m;
      if (keyRegex.test(content)) {
        content = content.replace(keyRegex, () => `APP_SECRET=${appSecret}`);
      } else {
        content += `\nAPP_SECRET=${appSecret}`;
      }
      modified = true;
    }

    if (modified) {
      writeFileSync(envPath, content, { encoding: 'utf8', mode: 0o600 });
      if (process.platform !== 'win32') {
        try {
          chmodSync(envPath, 0o600);
        } catch {
          /* ignore */
        }
      }
      log('[Bootstrap] Generated missing secure tokens in existing .env file.');
    }

    if (isDocker) {
      syncPersistedSecrets(secretsPath, {
        apiToken: envApiToken ? undefined : apiToken,
        appSecret: envAppSecret ? undefined : appSecret,
      });
    }
  }
}
