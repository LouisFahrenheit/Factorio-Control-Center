import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { randomBytes } from 'crypto';
import { diskStorage } from 'multer';
import { tmpdir } from 'os';
import { extname } from 'path';

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

/**
 * Maximum accepted upload sizes (bytes) per file kind.
 * Single mods on the portal top out around 300 MB; modpack archives and full
 * `mods/` folder archives can be several GB.
 */
export const UPLOAD_LIMITS = {
  mod: 1 * GB,
  modpack: 4 * GB,
  save: 2 * GB,
  panelBackup: 2 * GB,
  hybridExe: 256 * MB,
  tls: 64 * KB,
  mapPreset: 5 * MB,
} as const;

const SAFE_EXT = /^\.[a-z0-9]{1,8}$/;

/**
 * Multer options that stream the upload to a temp file instead of buffering it
 * in memory, and reject files over `maxBytes` (HTTP 413).
 * The temp file keeps the original (sanitized) extension; callers must delete it.
 */
export function diskUpload(maxBytes: number): MulterOptions {
  return {
    storage: diskStorage({
      destination: tmpdir(),
      filename: (_req, file, cb) => {
        const ext = extname(String(file.originalname || '')).toLowerCase();
        cb(
          null,
          `fcc-upload-${randomBytes(8).toString('hex')}${SAFE_EXT.test(ext) ? ext : ''}`,
        );
      },
    }),
    limits: { fileSize: maxBytes, files: 1 },
  };
}
