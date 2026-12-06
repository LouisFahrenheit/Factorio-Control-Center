import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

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
});
