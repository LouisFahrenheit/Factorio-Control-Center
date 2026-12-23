import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  scryptSync,
} from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const SCRYPT_SALT = 'factorio-control-center-salt';
const HEX_RE = /^[0-9a-f]*$/i;

let cachedSecret = '';
let cachedKey: Buffer | null = null;

/**
 * Derives a consistent 32-byte key from any secret string using scrypt,
 * memoizing the most recently used secret to avoid repeated blocking KDF runs.
 */
function deriveKey(secret: string): Buffer {
  const trimmed = (secret || '').trim();
  if (!trimmed) {
    throw new Error('APP_SECRET is required for secret encryption');
  }
  if (cachedKey && cachedSecret === trimmed) {
    return cachedKey;
  }
  const derived = scryptSync(trimmed, SCRYPT_SALT, 32);
  cachedSecret = trimmed;
  cachedKey = derived;
  return derived;
}

/**
 * Encrypts a plaintext string using AES-256-GCM.
 * @param plaintext The text to encrypt
 * @param secret The APP_SECRET used for encryption
 * @returns A string in the format "enc:iv(hex):authTag(hex):ciphertext(hex)"
 */
export function encryptString(plaintext: string, secret: string): string {
  if (!plaintext) return '';
  const key = deriveKey(secret);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `enc:${iv.toString('hex')}:${authTag}:${encrypted}`;
}

/**
 * Decrypts a previously encrypted string.
 * @param encryptedText The encrypted string in the "enc:iv:authTag:ciphertext" format
 * @param secret The APP_SECRET used for decryption
 * @returns The decrypted plaintext, or an empty string if decryption fails or format is invalid.
 */
export function decryptString(encryptedText: string, secret: string): string {
  if (!encryptedText || !encryptedText.startsWith('enc:')) {
    return encryptedText;
  }

  try {
    const key = deriveKey(secret);
    const parts = encryptedText.split(':');
    if (parts.length !== 4) return '';

    const [, ivHex, authTagHex, ciphertextHex] = parts;
    if (
      ivHex.length !== IV_LENGTH * 2 ||
      authTagHex.length !== AUTH_TAG_LENGTH * 2 ||
      ciphertextHex.length % 2 !== 0 ||
      !HEX_RE.test(ivHex) ||
      !HEX_RE.test(authTagHex) ||
      !HEX_RE.test(ciphertextHex)
    ) {
      return '';
    }

    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH) {
      return '';
    }

    const decipher = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH,
    });
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(ciphertextHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
  } catch {
    return '';
  }
}
