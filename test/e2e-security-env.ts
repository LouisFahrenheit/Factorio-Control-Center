import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const prevDataDir = process.env.FCC_DATA_DIR;
const prevLogsDir = process.env.FCC_LOGS_DIR;
const prevAppSecret = process.env.APP_SECRET;
const prevApiToken = process.env.API_TOKEN;
const prevNodeEnv = process.env.NODE_ENV;

export const securityE2eTempDir = fs.mkdtempSync(
  path.join(os.tmpdir(), 'fcc-e2e-sec-'),
);
export const securityE2eDataDir = path.join(securityE2eTempDir, 'data');
export const securityE2eLogsDir = path.join(securityE2eTempDir, 'logs');

process.env.FCC_DATA_DIR = securityE2eDataDir;
process.env.FCC_LOGS_DIR = securityE2eLogsDir;
process.env.APP_SECRET = 'e2e-security-app-secret-key-0123456789';
process.env.API_TOKEN = 'e2e-external-api-token-0123456789abcdef';
process.env.NODE_ENV = 'production';

export function cleanupSecurityE2eEnv(): void {
  if (prevDataDir === undefined) delete process.env.FCC_DATA_DIR;
  else process.env.FCC_DATA_DIR = prevDataDir;

  if (prevLogsDir === undefined) delete process.env.FCC_LOGS_DIR;
  else process.env.FCC_LOGS_DIR = prevLogsDir;

  if (prevAppSecret === undefined) delete process.env.APP_SECRET;
  else process.env.APP_SECRET = prevAppSecret;

  if (prevApiToken === undefined) delete process.env.API_TOKEN;
  else process.env.API_TOKEN = prevApiToken;

  if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prevNodeEnv;

  try {
    fs.rmSync(securityE2eTempDir, { recursive: true, force: true });
  } catch {
    /* ignore Windows SQLite WAL handle release delay */
  }
}
