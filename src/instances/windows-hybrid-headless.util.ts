import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from 'fs';
import { dirname, join, resolve } from 'path';
import { tmpdir } from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { safeTrim } from '../common/trim.util';

const execFileAsync = promisify(execFile);

export type WindowsClientSourceKind =
  | 'steam'
  | 'instance'
  | 'system'
  | 'custom'
  | 'zip';

export interface WindowsClientCandidate {
  path: string;
  binDir: string;
  version: string;
  source: WindowsClientSourceKind;
  hasSteamApi: boolean;
  label?: string;
}

export interface ExtractedWindowsBinary {
  version: string;
  exePath: string;
  hasSteamApi: boolean;
}

export function parseFactorioExeVersionOutput(output: string): string {
  const m = /Version:\s*(\d+\.\d+\.\d+(?:\.\d+)?)/i.exec(output);
  return m ? m[1] : '';
}

export function parseSteamLibraryFoldersVdf(vdfContent: string): string[] {
  const paths: string[] = [];
  const re = /"path"\s+"([^"]+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(vdfContent)) !== null) {
    const raw = match[1].replace(/\\\\/g, '\\').trim();
    if (raw) paths.push(raw);
  }
  return paths;
}

export function readBaseDataVersion(serverRoot: string): string {
  const infoPath = join(serverRoot, 'data', 'base', 'info.json');
  if (!existsSync(infoPath)) return '';
  try {
    const parsed = JSON.parse(readFileSync(infoPath, 'utf-8')) as {
      version?: unknown;
    };
    return safeTrim(parsed.version);
  } catch {
    return '';
  }
}

function hasPeMzHeader(exePath: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(exePath, 'r');
    const header = Buffer.alloc(2);
    const bytesRead = readSync(fd, header, 0, 2, 0);
    return bytesRead === 2 && header[0] === 0x4d && header[1] === 0x5a;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

export async function readFactorioExeVersion(exePath: string): Promise<string> {
  if (!existsSync(exePath) || !hasPeMzHeader(exePath)) return '';
  try {
    const { stdout, stderr } = await execFileAsync(exePath, ['--version'], {
      timeout: 15_000,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    });
    const combined = `${String(stdout || '')}\n${String(stderr || '')}`;
    const ver = parseFactorioExeVersionOutput(combined);
    if (ver) return ver;
  } catch (err: unknown) {
    const e = err as { stdout?: unknown; stderr?: unknown };
    const combined = `${typeof e.stdout === 'string' ? e.stdout : ''}\n${typeof e.stderr === 'string' ? e.stderr : ''}`;
    const ver = parseFactorioExeVersionOutput(combined);
    if (ver) return ver;
  }
  const probableRoot = resolve(dirname(exePath), '..', '..');
  return readBaseDataVersion(probableRoot);
}

async function querySteamPathFromRegistry(): Promise<string> {
  if (process.platform !== 'win32') return '';
  try {
    const { stdout } = await execFileAsync(
      'reg',
      ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
      {
        timeout: 4_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
    );
    const m = /SteamPath\s+REG_\w+\s+(.+)/i.exec(String(stdout || ''));
    return m ? m[1].trim().replace(/\//g, '\\') : '';
  } catch {
    return '';
  }
}

function compareVersionDesc(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function discoverWindowsFactorioClients(
  existingInstances: { name?: string; serverPath?: string }[] = [],
): Promise<WindowsClientCandidate[]> {
  if (process.platform !== 'win32') return [];

  const rawCandidates: {
    root: string;
    source: WindowsClientSourceKind;
    label?: string;
  }[] = [];

  const steamPath = await querySteamPathFromRegistry();
  if (steamPath) {
    rawCandidates.push({
      root: join(steamPath, 'steamapps', 'common', 'Factorio'),
      source: 'steam',
      label: 'Steam',
    });
    const vdfPath = join(steamPath, 'steamapps', 'libraryfolders.vdf');
    if (existsSync(vdfPath)) {
      try {
        const libs = parseSteamLibraryFoldersVdf(
          readFileSync(vdfPath, 'utf-8'),
        );
        for (const lib of libs) {
          rawCandidates.push({
            root: join(lib, 'steamapps', 'common', 'Factorio'),
            source: 'steam',
            label: 'Steam',
          });
        }
      } catch {
        /* ignore unreadable vdf */
      }
    }
  }

  for (const envDir of [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.APPDATA,
    process.env.LOCALAPPDATA,
  ]) {
    if (envDir) {
      rawCandidates.push({
        root: join(envDir, 'Factorio'),
        source: 'system',
      });
    }
  }

  for (const drive of ['C:', 'D:', 'E:']) {
    rawCandidates.push(
      { root: join(drive, 'Games', 'Factorio'), source: 'system' },
      { root: join(drive, 'Factorio'), source: 'system' },
    );
  }

  for (const inst of existingInstances) {
    const sp = safeTrim(inst.serverPath);
    if (sp) {
      rawCandidates.push({
        root: sp,
        source: 'instance',
        label: safeTrim(inst.name) || undefined,
      });
    }
  }

  const seenPaths = new Set<string>();
  const results: WindowsClientCandidate[] = [];

  for (const cand of rawCandidates) {
    const resolvedRoot = resolve(cand.root);
    const binDir = join(resolvedRoot, 'bin', 'x64');
    const exePath = join(binDir, 'factorio.exe');
    const key = exePath.toLowerCase();
    if (seenPaths.has(key) || !existsSync(exePath)) continue;
    seenPaths.add(key);

    const version =
      readBaseDataVersion(resolvedRoot) ||
      (await readFactorioExeVersion(exePath));
    if (!version) continue;

    results.push({
      path: resolvedRoot,
      binDir,
      version,
      source: cand.source,
      hasSteamApi: existsSync(join(binDir, 'steam_api64.dll')),
      label: cand.label,
    });
  }

  results.sort((a, b) => compareVersionDesc(a.version, b.version));
  return results;
}

function resolveBinDirFromFolderOrExe(sourcePath: string): string | null {
  const abs = resolve(sourcePath);
  if (!existsSync(abs)) return null;
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(abs);
  } catch {
    return null;
  }
  if (st.isFile()) {
    if (abs.toLowerCase().endsWith('factorio.exe')) {
      return dirname(abs);
    }
    return null;
  }
  if (existsSync(join(abs, 'bin', 'x64', 'factorio.exe'))) {
    return join(abs, 'bin', 'x64');
  }
  if (existsSync(join(abs, 'factorio.exe'))) {
    return abs;
  }
  return null;
}

export async function extractWindowsBinaryFromSource(
  sourcePath: string,
  destBinDir: string,
): Promise<ExtractedWindowsBinary> {
  const trimmed = safeTrim(sourcePath);
  if (!trimmed) throw new Error('instance_hybrid_client_not_found');
  const abs = resolve(trimmed);
  if (!existsSync(abs)) throw new Error('instance_hybrid_client_not_found');

  mkdirSync(destBinDir, { recursive: true });

  const isFile = (() => {
    try {
      return statSync(abs).isFile();
    } catch {
      return false;
    }
  })();

  const isZip = isFile && abs.toLowerCase().endsWith('.zip');
  const isExe = isFile && abs.toLowerCase().endsWith('.exe');

  if (isZip) {
    await extractFactorioExeFromZip(abs, destBinDir);
  } else if (isExe) {
    copyFileSync(abs, join(destBinDir, 'factorio.exe'));
    const steamDll = join(dirname(abs), 'steam_api64.dll');
    if (existsSync(steamDll)) {
      copyFileSync(steamDll, join(destBinDir, 'steam_api64.dll'));
    }
  } else {
    const srcBinDir = resolveBinDirFromFolderOrExe(abs);
    if (!srcBinDir) throw new Error('instance_hybrid_client_not_found');
    copyFileSync(
      join(srcBinDir, 'factorio.exe'),
      join(destBinDir, 'factorio.exe'),
    );
    const steamDll = join(srcBinDir, 'steam_api64.dll');
    if (existsSync(steamDll)) {
      copyFileSync(steamDll, join(destBinDir, 'steam_api64.dll'));
    }
  }

  const destExe = join(destBinDir, 'factorio.exe');
  if (!existsSync(destExe)) {
    throw new Error('instance_hybrid_client_not_found');
  }

  const version = await readFactorioExeVersion(destExe);
  if (!version) {
    throw new Error('instance_hybrid_version_read_failed');
  }

  return {
    version,
    exePath: destExe,
    hasSteamApi: existsSync(join(destBinDir, 'steam_api64.dll')),
  };
}

/** Windows hybrid builds omit Factorio.pdb, which --apply-update requires. */
export function isWindowsHybridHeadlessInstall(
  serverPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'win32' || !serverPath) return false;
  const exe = join(serverPath, 'bin', 'x64', 'factorio.exe');
  const pdb = join(serverPath, 'bin', 'x64', 'Factorio.pdb');
  return existsSync(exe) && !existsSync(pdb);
}

async function extractFactorioExeFromZip(
  zipPath: string,
  destBinDir: string,
): Promise<void> {
  let listOut = '';
  try {
    const { stdout } = await execFileAsync('tar', ['-tf', zipPath], {
      timeout: 120_000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    listOut = String(stdout || '');
  } catch {
    throw new Error('instance_hybrid_zip_read_failed');
  }

  const entries = listOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const exeEntry = entries.find((e) =>
    e.replace(/\\/g, '/').toLowerCase().endsWith('bin/x64/factorio.exe'),
  );
  if (!exeEntry) {
    throw new Error('instance_hybrid_client_not_found');
  }
  const steamEntry = entries.find((e) =>
    e.replace(/\\/g, '/').toLowerCase().endsWith('bin/x64/steam_api64.dll'),
  );

  const stageDir = join(tmpdir(), `fcc_hybrid_zip_${Date.now()}`);
  mkdirSync(stageDir, { recursive: true });
  try {
    const targets = steamEntry ? [exeEntry, steamEntry] : [exeEntry];
    await execFileAsync('tar', ['-xf', zipPath, '-C', stageDir, ...targets], {
      timeout: 300_000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });

    const extractedExe = join(stageDir, exeEntry);
    if (!existsSync(extractedExe)) {
      throw new Error('instance_hybrid_client_not_found');
    }
    copyFileSync(extractedExe, join(destBinDir, 'factorio.exe'));

    if (steamEntry) {
      const extractedDll = join(stageDir, steamEntry);
      if (existsSync(extractedDll)) {
        copyFileSync(extractedDll, join(destBinDir, 'steam_api64.dll'));
      }
    }
  } finally {
    try {
      rmSync(stageDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

function findLocal7ZipExe(): string | null {
  const candidates = [
    process.env.ProgramFiles
      ? join(process.env.ProgramFiles, '7-Zip', '7z.exe')
      : '',
    process.env['ProgramFiles(x86)']
      ? join(process.env['ProgramFiles(x86)'], '7-Zip', '7z.exe')
      : '',
  ].filter(Boolean);

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

export async function extractTarXzArchive(
  archivePath: string,
  targetDir: string,
): Promise<void> {
  const root = resolve(targetDir);
  try {
    await execFileAsync('tar', ['-xf', archivePath, '-C', root], {
      timeout: 1_800_000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    return;
  } catch {
    /* fall through to 7-Zip fallback on Windows */
  }

  if (process.platform !== 'win32') {
    throw new Error('instance_template_extract_failed');
  }

  const sevenZip = findLocal7ZipExe();
  if (!sevenZip) {
    throw new Error('instance_hybrid_xz_unsupported');
  }

  const stageDir = join(tmpdir(), `fcc_hybrid_xz_${Date.now()}`);
  mkdirSync(stageDir, { recursive: true });
  try {
    await execFileAsync(sevenZip, ['x', archivePath, `-o${stageDir}`, '-y'], {
      timeout: 600_000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    const tarFile = join(
      stageDir,
      archivePath.replace(/\\/g, '/').split('/').pop()!.replace(/\.xz$/i, ''),
    );
    if (!existsSync(tarFile)) {
      throw new Error('instance_hybrid_xz_unsupported');
    }
    await execFileAsync('tar', ['-xf', tarFile, '-C', root], {
      timeout: 1_800_000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
  } finally {
    try {
      rmSync(stageDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

export async function verifyHybridServerIntegrity(
  serverRoot: string,
): Promise<{ exeVersion: string; dataVersion: string }> {
  const exePath = join(serverRoot, 'bin', 'x64', 'factorio.exe');
  const exeVersion = await readFactorioExeVersion(exePath);
  const dataVersion = readBaseDataVersion(serverRoot);
  if (!exeVersion || !dataVersion || exeVersion !== dataVersion) {
    const err = new Error('instance_hybrid_version_mismatch') as Error & {
      errorArgs?: unknown[];
    };
    err.errorArgs = [exeVersion || '?', dataVersion || '?'];
    throw err;
  }
  return { exeVersion, dataVersion };
}
