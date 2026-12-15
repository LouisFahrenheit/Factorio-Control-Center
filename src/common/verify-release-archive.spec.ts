import { execFile, execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { createServer } from 'http';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

describe('verify-release-archive.mjs (--local)', () => {
  const scriptPath = resolve(
    __dirname,
    '..',
    '..',
    'scripts',
    'verify-release-archive.mjs',
  );
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fcc-verify-archive-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function runLocal(archivePath: string): {
    code: number;
    stdout: string;
    stderr: string;
  } {
    try {
      const stdout = execFileSync(
        process.execPath,
        [scriptPath, '--local', archivePath],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      return { code: 0, stdout, stderr: '' };
    } catch (err: unknown) {
      const e = err as {
        status?: number;
        stdout?: string | Buffer;
        stderr?: string | Buffer;
      };
      return {
        code: typeof e.status === 'number' ? e.status : 1,
        stdout:
          typeof e.stdout === 'string' ? e.stdout : String(e.stdout ?? ''),
        stderr:
          typeof e.stderr === 'string' ? e.stderr : String(e.stderr ?? ''),
      };
    }
  }

  it('passes when matching .sha256 sidecar file is present', () => {
    const archive = join(dir, 'factorio-control-center-linux.tar.gz');
    const payload = Buffer.from('test-archive-payload');
    writeFileSync(archive, payload);
    const hash = createHash('sha256').update(payload).digest('hex');
    writeFileSync(
      `${archive}.sha256`,
      `${hash.toUpperCase()}  factorio-control-center-linux.tar.gz\n`,
      'utf8',
    );

    const res = runLocal(archive);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`Checksum verified: ${hash}`);
  });

  it('fails when .sha256 sidecar file does not match archive content', () => {
    const archive = join(dir, 'factorio-control-center-linux.tar.gz');
    writeFileSync(archive, 'corrupted-payload');
    writeFileSync(
      `${archive}.sha256`,
      `${'a'.repeat(64)}  factorio-control-center-linux.tar.gz\n`,
      'utf8',
    );

    const res = runLocal(archive);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('SHA-256 checksum mismatch');
  });

  it('warns and succeeds when .sha256 sidecar file is absent for non-empty local archive', () => {
    const archive = join(dir, 'factorio-control-center-win.zip');
    writeFileSync(archive, 'offline-manual-download');

    const res = runLocal(archive);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('skipping SHA-256 check');
  });

  it('fails when local archive is empty even without .sha256 sidecar', () => {
    const archive = join(dir, 'factorio-control-center-win.zip');
    writeFileSync(archive, '');

    const res = runLocal(archive);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('Archive file is empty');
  });

  it('retries after a stalled stream, resumes download, and verifies SHA-256 (--download)', async () => {
    const assetName = 'factorio-control-center-linux.tar.gz';
    const fullPayload = Buffer.from(
      'A'.repeat(2048) + 'B'.repeat(2048),
      'utf8',
    );
    const expectedSha = createHash('sha256').update(fullPayload).digest('hex');
    let archiveRequests = 0;

    const srv = createServer((req, res) => {
      if (req.url === `/${assetName}`) {
        archiveRequests += 1;
        if (archiveRequests === 1) {
          res.writeHead(200, { 'Content-Length': String(fullPayload.length) });
          res.write(fullPayload.subarray(0, 2048));
          // Leave connection hanging to trigger stall timeout
          return;
        }
        const range = req.headers.range;
        if (range === 'bytes=2048-') {
          const slice = fullPayload.subarray(2048);
          res.writeHead(206, {
            'Content-Length': String(slice.length),
            'Content-Range': `bytes 2048-${fullPayload.length - 1}/${fullPayload.length}`,
          });
          res.end(slice);
          return;
        }
        res.writeHead(200, { 'Content-Length': String(fullPayload.length) });
        res.end(fullPayload);
        return;
      }
      if (req.url === `/${assetName}.sha256`) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(`${expectedSha}  ${assetName}\n`);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolveListen) =>
      srv.listen(0, '127.0.0.1', () => resolveListen()),
    );
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const dest = join(dir, assetName);

    try {
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        [scriptPath, '--download', assetName, dest],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            FCC_RELEASE_BASE_URL: `http://127.0.0.1:${port}`,
            FCC_DOWNLOAD_STALL_TIMEOUT_MS: '300',
            FCC_DOWNLOAD_RETRY_DELAY_MS: '100',
            FCC_DOWNLOAD_ATTEMPTS: '3',
          },
        },
      );
      expect(archiveRequests).toBe(2);
      expect(stderr).toContain('Download stalled');
      expect(stdout).toContain(`Checksum verified: ${expectedSha}`);
      expect(readFileSync(dest)).toEqual(fullPayload);
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((resolveClose) =>
        srv.close(() => resolveClose()),
      );
    }
  });
});
