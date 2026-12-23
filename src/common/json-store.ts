import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { dirname } from 'path';

let tmpWriteCounter = 0;

export function readJsonFile<T>(path: string, fallback: T): T {
  try {
    if (!existsSync(path)) return fallback;
    const raw = readFileSync(path, 'utf-8');
    const data = JSON.parse(raw) as T;
    return data ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeJsonFile(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const serialized = JSON.stringify(data, null, 2) + '\n';
  tmpWriteCounter = (tmpWriteCounter + 1) % 1_000_000;
  const tmpPath = `${path}.tmp-${process.pid}-${tmpWriteCounter}`;

  writeFileSync(tmpPath, serialized, 'utf-8');
  try {
    renameSync(tmpPath, path);
  } catch (err: unknown) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      /* ignore cleanup errors */
    }
    const code = (err as NodeJS.ErrnoException)?.code;
    if (
      code === 'EPERM' ||
      code === 'EBUSY' ||
      code === 'EXDEV' ||
      code === 'ENOENT'
    ) {
      writeFileSync(path, serialized, 'utf-8');
      return;
    }
    throw err;
  }
}
