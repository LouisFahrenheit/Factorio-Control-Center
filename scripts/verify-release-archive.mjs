#!/usr/bin/env node
/**
 * Download and/or verify a Factorio Control Center release archive.
 *
 * Modes:
 *   node scripts/verify-release-archive.mjs --download <assetName> <destPath>
 *   node scripts/verify-release-archive.mjs --local <archivePath>
 */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const DEFAULT_REPO = 'LouisFahrenheit/Factorio-Control-Center';
const USER_AGENT = 'Factorio-Control-Center-Updater';
const HEX64_RE = /^[0-9a-f]{64}$/;

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex').toLowerCase();
}

function parseSha256Text(text) {
  const firstToken = String(text || '')
    .trim()
    .split(/\s+/)[0]
    ?.toLowerCase();
  return firstToken && HEX64_RE.test(firstToken) ? firstToken : '';
}

async function resolveLatestReleaseTag(repo) {
  try {
    const res = await fetch(`https://github.com/${repo}/releases/latest`, {
      method: 'HEAD',
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(10_000),
    });
    const m = String(res.url || '').match(/\/releases\/tag\/([^/?#]+)$/);
    if (m?.[1]) return decodeURIComponent(m[1]);
  } catch {
    // Fall back to /releases/latest URLs below.
  }
  return '';
}

async function fetchExpectedSha256(repo, tag, assetName) {
  const downloadBase = tag
    ? `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`
    : `https://github.com/${repo}/releases/latest/download`;
  const apiUrl = tag
    ? `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`
    : `https://api.github.com/repos/${repo}/releases/latest`;

  try {
    const shaRes = await fetch(`${downloadBase}/${assetName}.sha256`, {
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(10_000),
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
      signal: AbortSignal.timeout(10_000),
    });
    if (apiRes.ok) {
      const rel = await apiRes.json();
      const asset = (rel.assets || []).find((a) => a && a.name === assetName);
      const m = String(asset?.digest || '').match(/^sha256:([0-9a-fA-F]{64})$/);
      if (m?.[1]) return m[1].toLowerCase();
    }
  } catch {
    // Handled by caller.
  }

  return '';
}

async function downloadAndVerify(repo, assetName, destPath) {
  const tag = await resolveLatestReleaseTag(repo);
  const archiveUrl = tag
    ? `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${assetName}`
    : `https://github.com/${repo}/releases/latest/download/${assetName}`;

  const label = tag ? `${assetName} (${tag})` : assetName;
  console.log(`Downloading ${label} from GitHub...`);

  const res = await fetch(archiveUrl, {
    redirect: 'follow',
    headers: { 'User-Agent': USER_AGENT },
  });
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status}): ${archiveUrl}`);
  }

  await pipeline(Readable.fromWeb(res.body), createWriteStream(destPath));

  console.log('Verifying SHA-256 checksum...');
  const expected = await fetchExpectedSha256(repo, tag, assetName);
  if (!expected) {
    rmSync(destPath, { force: true });
    throw new Error(`Could not retrieve expected SHA-256 checksum for ${assetName}.`);
  }

  const actual = sha256File(destPath);
  if (actual !== expected) {
    rmSync(destPath, { force: true });
    throw new Error(`SHA-256 checksum mismatch!\n  Expected: ${expected}\n  Actual:   ${actual}`);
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
    console.log('WARNING: No .sha256 file found next to local archive; skipping SHA-256 check.');
    return;
  }

  console.log(`Verifying local archive against ${shaPath}...`);
  const expected = parseSha256Text(readFileSync(shaPath, 'utf8'));
  if (!expected) {
    throw new Error(`Invalid SHA-256 checksum file: ${shaPath}`);
  }

  const actual = sha256File(archivePath);
  if (actual !== expected) {
    throw new Error(`SHA-256 checksum mismatch!\n  Expected: ${expected}\n  Actual:   ${actual}`);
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

  console.error('Usage:\n  verify-release-archive.mjs --download <assetName> <destPath>\n  verify-release-archive.mjs --local <archivePath>');
  process.exit(2);
}

main().catch((err) => {
  console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

