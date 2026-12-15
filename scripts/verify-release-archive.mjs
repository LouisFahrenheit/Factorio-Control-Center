#!/usr/bin/env node
/**
 * Download and/or verify a Factorio Control Center release archive.
 *
 * Modes:
 *   node scripts/verify-release-archive.mjs --download <assetName> <destPath>
 *   node scripts/verify-release-archive.mjs --local <archivePath>
 */
import { createHash } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';

const DEFAULT_REPO = 'LouisFahrenheit/Factorio-Control-Center';
const USER_AGENT = 'Factorio-Control-Center-Updater';
const HEX64_RE = /^[0-9a-f]{64}$/;

const MAX_ATTEMPTS = Number(process.env.FCC_DOWNLOAD_ATTEMPTS) || 4;
const CONNECT_TIMEOUT_MS =
  Number(process.env.FCC_DOWNLOAD_CONNECT_TIMEOUT_MS) || 15_000;
const STALL_TIMEOUT_MS =
  Number(process.env.FCC_DOWNLOAD_STALL_TIMEOUT_MS) || 20_000;
const RETRY_DELAY_MS = Number(process.env.FCC_DOWNLOAD_RETRY_DELAY_MS) || 2_500;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSpeed(bytesPerSec) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.round(bytesPerSec / 1024)} KB/s`;
}

function renderProgressBar(received, total, speedBps) {
  const width = 24;
  if (total > 0) {
    const ratio = Math.min(1, Math.max(0, received / total));
    const filled = Math.round(ratio * width);
    const bar = `${'#'.repeat(filled)}${'-'.repeat(width - filled)}`;
    const pct = String(Math.floor(ratio * 100)).padStart(3, ' ');
    return `  [${bar}] ${pct}%  ${formatMB(received)} / ${formatMB(total)}  (${formatSpeed(speedBps)})`;
  }
  return `  Downloaded ${formatMB(received)}  (${formatSpeed(speedBps)})`;
}

function sha256File(filePath) {
  return createHash('sha256')
    .update(readFileSync(filePath))
    .digest('hex')
    .toLowerCase();
}

function parseSha256Text(text) {
  const firstToken = String(text || '')
    .trim()
    .split(/\s+/)[0]
    ?.toLowerCase();
  return firstToken && HEX64_RE.test(firstToken) ? firstToken : '';
}

function baseBaseUrls(repo, tag) {
  const baseUrl = process.env.FCC_RELEASE_BASE_URL;
  if (baseUrl) {
    const clean = baseUrl.replace(/\/+$/, '');
    return { downloadBase: clean, apiUrl: `${clean}/api` };
  }
  const downloadBase = tag
    ? `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`
    : `https://github.com/${repo}/releases/latest/download`;
  const apiUrl = tag
    ? `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`
    : `https://api.github.com/repos/${repo}/releases/latest`;
  return { downloadBase, apiUrl };
}

async function resolveLatestReleaseTag(repo) {
  if (process.env.FCC_RELEASE_BASE_URL) return '';
  try {
    const res = await fetch(`https://github.com/${repo}/releases/latest`, {
      method: 'HEAD',
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
    });
    const m = String(res.url || '').match(/\/releases\/tag\/([^/?#]+)$/);
    if (m?.[1]) return decodeURIComponent(m[1]);
  } catch {
    // Fall back to /releases/latest URLs below.
  }
  return '';
}

async function fetchExpectedSha256(repo, tag, assetName) {
  const { downloadBase, apiUrl } = baseBaseUrls(repo, tag);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const shaRes = await fetch(`${downloadBase}/${assetName}.sha256`, {
        redirect: 'follow',
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      });
      if (shaRes.ok) {
        const parsed = parseSha256Text(await shaRes.text());
        if (parsed) return parsed;
      }
    } catch {
      // Fall back to GitHub Releases API asset digest.
    }

    try {
      const apiRes = await fetch(apiUrl, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      });
      if (apiRes.ok) {
        const rel = await apiRes.json();
        const asset = (rel.assets || []).find((a) => a && a.name === assetName);
        const m = String(asset?.digest || '').match(
          /^sha256:([0-9a-fA-F]{64})$/,
        );
        if (m?.[1]) return m[1].toLowerCase();
      }
    } catch {
      // Retry below.
    }

    if (attempt < 3) await sleep(1_000);
  }

  return '';
}

async function streamAttempt(archiveUrl, destPath, resumeOffset) {
  const ac = new AbortController();
  let timedOutReason = '';
  let timer = setTimeout(() => {
    timedOutReason = `Connection timed out after ${Math.round(CONNECT_TIMEOUT_MS / 1000)}s`;
    ac.abort();
  }, CONNECT_TIMEOUT_MS);

  const resetStallTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOutReason = `Download stalled (no data for ${Math.round(STALL_TIMEOUT_MS / 1000)}s)`;
      ac.abort();
    }, STALL_TIMEOUT_MS);
  };

  const headers = { 'User-Agent': USER_AGENT };
  if (resumeOffset > 0) {
    headers.Range = `bytes=${resumeOffset}-`;
  }

  let outStream = null;
  const isTTY = Boolean(process.stdout.isTTY);
  let printedProgress = false;

  try {
    const res = await fetch(archiveUrl, {
      redirect: 'follow',
      headers,
      signal: ac.signal,
    });
    resetStallTimer();

    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}`);
    }

    const appending = resumeOffset > 0 && res.status === 206;
    const startBytes = appending ? resumeOffset : 0;
    const contentLen = Number(res.headers.get('content-length') || 0);
    const totalBytes = contentLen > 0 ? startBytes + contentLen : 0;

    outStream = createWriteStream(destPath, { flags: appending ? 'a' : 'w' });
    let receivedBytes = startBytes;
    const startedAt = Date.now();
    let lastRenderAt = 0;
    let lastLoggedPct = -1;

    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      resetStallTimer();
      if (value && value.byteLength > 0) {
        receivedBytes += value.byteLength;
        if (!outStream.write(value)) {
          await new Promise((resolve) => outStream.once('drain', resolve));
        }

        const now = Date.now();
        const elapsedSec = Math.max(0.1, (now - startedAt) / 1000);
        const speedBps = (receivedBytes - startBytes) / elapsedSec;

        if (isTTY && now - lastRenderAt >= 200) {
          lastRenderAt = now;
          printedProgress = true;
          process.stdout.write(
            `\r${renderProgressBar(receivedBytes, totalBytes, speedBps)}   `,
          );
        } else if (!isTTY && totalBytes > 0) {
          const stepPct = Math.floor((receivedBytes / totalBytes) * 4) * 25;
          if (stepPct > lastLoggedPct && stepPct < 100) {
            lastLoggedPct = stepPct;
            console.log(
              `  Progress: ${stepPct}% (${formatMB(receivedBytes)} / ${formatMB(totalBytes)})`,
            );
          }
        }
      }
    }

    clearTimeout(timer);
    await new Promise((resolve, reject) => {
      outStream.end((err) => (err ? reject(err) : resolve()));
    });
    outStream = null;

    if (isTTY) {
      const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
      const speedBps = (receivedBytes - startBytes) / elapsedSec;
      process.stdout.write(
        `\r${renderProgressBar(receivedBytes, totalBytes || receivedBytes, speedBps)}   \n`,
      );
    }
  } catch (err) {
    clearTimeout(timer);
    if (outStream) {
      outStream.destroy();
    }
    if (printedProgress && isTTY) {
      process.stdout.write('\n');
    }
    if (timedOutReason) {
      throw new Error(timedOutReason);
    }
    throw err;
  }
}

async function downloadWithRetries(archiveUrl, destPath) {
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      console.log(`  Retrying download (${attempt}/${MAX_ATTEMPTS})...`);
      await sleep(RETRY_DELAY_MS);
    }
    let resumeOffset = 0;
    if (attempt > 1 && attempt < MAX_ATTEMPTS && existsSync(destPath)) {
      try {
        resumeOffset = statSync(destPath).size;
      } catch {
        resumeOffset = 0;
      }
    } else if (attempt === MAX_ATTEMPTS) {
      rmSync(destPath, { force: true });
    }

    try {
      await streamAttempt(archiveUrl, destPath, resumeOffset);
      return;
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `WARNING: Download attempt ${attempt}/${MAX_ATTEMPTS} failed: ${msg}`,
      );
    }
  }
  rmSync(destPath, { force: true });
  throw new Error(
    `Download failed after ${MAX_ATTEMPTS} attempts (${lastError instanceof Error ? lastError.message : String(lastError)})`,
  );
}

async function downloadAndVerify(repo, assetName, destPath) {
  const tag = await resolveLatestReleaseTag(repo);
  const { downloadBase } = baseBaseUrls(repo, tag);
  const archiveUrl = `${downloadBase}/${assetName}`;

  const label = tag ? `${assetName} (${tag})` : assetName;
  console.log(`Downloading ${label}...`);

  await downloadWithRetries(archiveUrl, destPath);

  console.log('Verifying SHA-256 checksum...');
  const expected = await fetchExpectedSha256(repo, tag, assetName);
  if (!expected) {
    rmSync(destPath, { force: true });
    throw new Error(
      `Could not retrieve expected SHA-256 checksum for ${assetName}.`,
    );
  }

  const actual = sha256File(destPath);
  if (actual !== expected) {
    rmSync(destPath, { force: true });
    throw new Error(
      `SHA-256 checksum mismatch!\n  Expected: ${expected}\n  Actual:   ${actual}`,
    );
  }

  console.log(`Checksum verified: ${actual}`);
}

function verifyLocalArchive(archivePath) {
  if (!existsSync(archivePath)) {
    throw new Error(`Archive not found: ${archivePath}`);
  }
  const st = statSync(archivePath);
  if (!st.isFile() || st.size <= 0) {
    throw new Error(`Archive file is empty: ${archivePath}`);
  }

  const shaPath = `${archivePath}.sha256`;
  if (!existsSync(shaPath)) {
    console.log(
      'WARNING: No .sha256 file found next to local archive; skipping SHA-256 check.',
    );
    return;
  }

  console.log(`Verifying local archive against ${shaPath}...`);
  const expected = parseSha256Text(readFileSync(shaPath, 'utf8'));
  if (!expected) {
    throw new Error(`Invalid SHA-256 checksum file: ${shaPath}`);
  }

  const actual = sha256File(archivePath);
  if (actual !== expected) {
    throw new Error(
      `SHA-256 checksum mismatch!\n  Expected: ${expected}\n  Actual:   ${actual}`,
    );
  }

  console.log(`Checksum verified: ${actual}`);
}

async function main() {
  const repo = process.env.FCC_GITHUB_REPO || DEFAULT_REPO;
  const [mode, arg1, arg2] = process.argv.slice(2);

  if (mode === '--download' && arg1 && arg2) {
    await downloadAndVerify(repo, arg1, arg2);
    return;
  }
  if (mode === '--local' && arg1) {
    verifyLocalArchive(arg1);
    return;
  }

  console.error(
    'Usage:\n  verify-release-archive.mjs --download <assetName> <destPath>\n  verify-release-archive.mjs --local <archivePath>',
  );
  process.exit(2);
}

main().catch((err) => {
  console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
