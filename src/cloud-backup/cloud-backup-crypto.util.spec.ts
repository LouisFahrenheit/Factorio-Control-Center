import { randomBytes } from 'crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  decryptFileStreamToPath,
  encryptFileStreamToPath,
  hashFileSha256Stream,
  isEncryptedFccBackupFile,
} from './cloud-backup-crypto.util';

describe('cloud-backup-crypto.util (streaming AES-256-GCM)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'fcc-cloud-crypto-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('encrypts and decrypts multi-chunk binary payloads with matching SHA-256', async () => {
    const srcPath = join(tempDir, 'world.zip');
    const encPath = join(tempDir, 'world.zip.fccenc');
    const outPath = join(tempDir, 'world.restored.zip');

    const payload = randomBytes(256 * 1024 + 37);
    writeFileSync(srcPath, payload);

    expect(isEncryptedFccBackupFile(srcPath)).toBe(false);

    const encRes = await encryptFileStreamToPath(
      srcPath,
      encPath,
      'StrongPass!2026',
    );
    expect(isEncryptedFccBackupFile(encPath)).toBe(true);
    expect(encRes.storedSizeBytes).toBe(payload.length + 52);

    const expectedSha = await hashFileSha256Stream(srcPath);
    expect(encRes.plainSha256).toBe(expectedSha);

    const decRes = await decryptFileStreamToPath(
      encPath,
      outPath,
      'StrongPass!2026',
    );
    expect(decRes.plainSizeBytes).toBe(payload.length);
    expect(decRes.plainSha256).toBe(expectedSha);
    expect(readFileSync(outPath).equals(payload)).toBe(true);
  });

  it('handles empty 0-byte payloads and rejects wrong password or tampered auth tag', async () => {
    const srcPath = join(tempDir, 'empty.zip');
    const encPath = join(tempDir, 'empty.zip.fccenc');
    const outPath = join(tempDir, 'empty.out.zip');
    writeFileSync(srcPath, Buffer.alloc(0));

    await encryptFileStreamToPath(srcPath, encPath, 'pass-1');
    const decEmpty = await decryptFileStreamToPath(encPath, outPath, 'pass-1');
    expect(decEmpty.plainSizeBytes).toBe(0);
    expect(readFileSync(outPath).length).toBe(0);

    const badPassOut = join(tempDir, 'bad-pass.zip');
    await expect(
      decryptFileStreamToPath(encPath, badPassOut, 'wrong-password'),
    ).rejects.toThrow('cloud_backup_decrypt_failed');
    expect(existsSync(badPassOut)).toBe(false);

    // Tamper with final GCM auth tag byte
    const rawEnc = readFileSync(encPath);
    rawEnc[rawEnc.length - 1] ^= 0xff;
    writeFileSync(encPath, rawEnc);

    await expect(
      decryptFileStreamToPath(encPath, badPassOut, 'pass-1'),
    ).rejects.toThrow('cloud_backup_decrypt_failed');
    expect(existsSync(badPassOut)).toBe(false);
  });
});
