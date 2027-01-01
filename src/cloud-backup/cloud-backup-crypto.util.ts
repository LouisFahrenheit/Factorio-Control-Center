import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from 'crypto';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'fs';
import { pipeline } from 'stream/promises';

export const FCC_CLOUD_ENC_MAGIC = Buffer.from('FCCENC01', 'ascii');
const SALT_LEN = 16;
const IV_LEN = 12;
const AUTH_TAG_LEN = 16;
const HEADER_LEN = FCC_CLOUD_ENC_MAGIC.length + SALT_LEN + IV_LEN;
const MIN_ENCRYPTED_FILE_LEN = HEADER_LEN + AUTH_TAG_LEN;

function safeRemoveFile(filePath: string): void {
  try {
    if (existsSync(filePath)) unlinkSync(filePath);
  } catch {
    /* ignore cleanup failure */
  }
}

export async function hashFileSha256Stream(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const rs = createReadStream(filePath);
    rs.on('data', (chunk: Buffer) => hash.update(chunk));
    rs.on('end', resolve);
    rs.on('error', reject);
  });
  return hash.digest('hex');
}

export function isEncryptedFccBackupFile(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  let fd: number | null = null;
  try {
    const st = statSync(filePath);
    if (st.size < MIN_ENCRYPTED_FILE_LEN) return false;
    fd = openSync(filePath, 'r');
    const head = Buffer.alloc(FCC_CLOUD_ENC_MAGIC.length);
    const read = readSync(fd, head, 0, head.length, 0);
    return read === head.length && head.equals(FCC_CLOUD_ENC_MAGIC);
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

/**
 * Streams `srcPath` through AES-256-GCM into `destPath` using constant memory.
 * Format: `FCCENC01` (8 B) + scrypt salt (16 B) + GCM IV (12 B) + ciphertext + GCM auth tag (16 B).
 */
export async function encryptFileStreamToPath(
  srcPath: string,
  destPath: string,
  password: string,
): Promise<{ storedSizeBytes: number; plainSha256: string }> {
  const secret = password.trim();
  if (!secret) {
    throw new Error('cloud_backup_encryption_password_required');
  }

  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const key = scryptSync(secret, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LEN,
  });

  const tmpPath = `${destPath}.enc.tmp`;
  safeRemoveFile(tmpPath);
  const plainHash = createHash('sha256');
  let storedSizeBytes = HEADER_LEN + AUTH_TAG_LEN;

  try {
    await new Promise<void>((resolve, reject) => {
      const input = createReadStream(srcPath);
      const output = createWriteStream(tmpPath);

      const onErr = (err: Error) => {
        input.destroy();
        cipher.destroy();
        output.destroy();
        reject(err);
      };

      input.on('error', onErr);
      cipher.on('error', onErr);
      output.on('error', onErr);

      output.write(Buffer.concat([FCC_CLOUD_ENC_MAGIC, salt, iv]));

      input.on('data', (chunk: Buffer) => {
        plainHash.update(chunk);
      });

      cipher.on('data', (chunk: Buffer) => {
        storedSizeBytes += chunk.length;
        if (!output.write(chunk)) {
          input.pause();
          output.once('drain', () => input.resume());
        }
      });

      cipher.on('end', () => {
        const tag = cipher.getAuthTag();
        output.end(tag);
      });

      output.on('finish', resolve);
      input.pipe(cipher);
    });

    renameSync(tmpPath, destPath);
    return {
      storedSizeBytes,
      plainSha256: plainHash.digest('hex'),
    };
  } catch (err: unknown) {
    safeRemoveFile(tmpPath);
    throw err;
  }
}

/**
 * Streams an `FCCENC01` encrypted file from `srcEncPath` through AES-256-GCM into `destPlainPath`.
 * Verifies the 16-byte GCM authentication tag before committing `destPlainPath`.
 */
export async function decryptFileStreamToPath(
  srcEncPath: string,
  destPlainPath: string,
  password: string,
): Promise<{ plainSizeBytes: number; plainSha256: string }> {
  const secret = password.trim();
  if (!secret) {
    throw new Error('cloud_backup_decryption_password_required');
  }
  if (!existsSync(srcEncPath)) {
    throw new Error('backup_file_missing');
  }

  const totalSize = statSync(srcEncPath).size;
  if (totalSize < MIN_ENCRYPTED_FILE_LEN) {
    throw new Error('cloud_backup_decrypt_failed');
  }

  const headerBuf = Buffer.alloc(HEADER_LEN);
  const authTag = Buffer.alloc(AUTH_TAG_LEN);
  let fd: number | null = null;
  try {
    fd = openSync(srcEncPath, 'r');
    const hRead = readSync(fd, headerBuf, 0, HEADER_LEN, 0);
    const tRead = readSync(
      fd,
      authTag,
      0,
      AUTH_TAG_LEN,
      totalSize - AUTH_TAG_LEN,
    );
    if (hRead !== HEADER_LEN || tRead !== AUTH_TAG_LEN) {
      throw new Error('cloud_backup_decrypt_failed');
    }
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }

  const magic = headerBuf.subarray(0, FCC_CLOUD_ENC_MAGIC.length);
  if (!magic.equals(FCC_CLOUD_ENC_MAGIC)) {
    throw new Error('cloud_backup_decrypt_failed');
  }
  const salt = headerBuf.subarray(
    FCC_CLOUD_ENC_MAGIC.length,
    FCC_CLOUD_ENC_MAGIC.length + SALT_LEN,
  );
  const iv = headerBuf.subarray(
    FCC_CLOUD_ENC_MAGIC.length + SALT_LEN,
    HEADER_LEN,
  );

  const key = scryptSync(secret, salt, 32);
  const decipher = createDecipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LEN,
  });
  decipher.setAuthTag(authTag);

  const tmpPath = `${destPlainPath}.dec.tmp`;
  safeRemoveFile(tmpPath);
  const plainHash = createHash('sha256');
  let plainSizeBytes = 0;
  const cipherLen = totalSize - MIN_ENCRYPTED_FILE_LEN;

  try {
    if (cipherLen === 0) {
      const finalChunk = decipher.final();
      plainHash.update(finalChunk);
      plainSizeBytes += finalChunk.length;
      await new Promise<void>((resolve, reject) => {
        const out = createWriteStream(tmpPath);
        out.on('error', reject);
        out.on('finish', resolve);
        out.end(finalChunk);
      });
    } else {
      const input = createReadStream(srcEncPath, {
        start: HEADER_LEN,
        end: totalSize - AUTH_TAG_LEN - 1,
      });
      const output = createWriteStream(tmpPath);
      decipher.on('data', (chunk: Buffer) => {
        plainHash.update(chunk);
        plainSizeBytes += chunk.length;
      });
      await pipeline(input, decipher, output);
    }

    renameSync(tmpPath, destPlainPath);
    return {
      plainSizeBytes,
      plainSha256: plainHash.digest('hex'),
    };
  } catch {
    safeRemoveFile(tmpPath);
    throw new Error('cloud_backup_decrypt_failed');
  }
}
