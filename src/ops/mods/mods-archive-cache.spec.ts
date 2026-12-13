import AdmZip from 'adm-zip';
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ModsArchiveCache } from './mods-archive-cache';

describe('ModsArchiveCache', () => {
  let dir: string;
  let cache: ModsArchiveCache;
  const created: string[] = [];

  const mod = (name: string, content: string) => {
    const abs = join(dir, name);
    writeFileSync(abs, content);
    return { abs, name };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mods-cache-'));
    cache = new ModsArchiveCache();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const p of created.splice(0)) rmSync(p, { force: true });
  });

  it('builds a zip containing the given files', async () => {
    const a = mod('a_1.0.0.zip', 'AAA');
    const b = mod('b_1.0.0.zip', 'BBBB');
    const out = await cache.get('k', [a, b]);
    created.push(out);

    const names = new AdmZip(out).getEntries().map((e) => e.entryName);
    expect(names.sort()).toEqual(['a_1.0.0.zip', 'b_1.0.0.zip']);
    expect(new AdmZip(out).readAsText('b_1.0.0.zip')).toBe('BBBB');
  });

  it('reuses the archive while files are unchanged', async () => {
    const a = mod('a_1.0.0.zip', 'AAA');
    const first = await cache.get('k', [a]);
    const second = await cache.get('k', [a]);
    created.push(first);
    expect(second).toBe(first);
  });

  it('rebuilds and removes the old archive when a file changes', async () => {
    const a = mod('a_1.0.0.zip', 'AAA');
    const first = await cache.get('k', [a]);
    writeFileSync(a.abs, 'AAAA-changed');
    utimesSync(a.abs, new Date(), new Date(Date.now() + 5000));

    const second = await cache.get('k', [a]);
    created.push(second);
    expect(second).not.toBe(first);
    expect(existsSync(first)).toBe(false);
    expect(new AdmZip(second).readAsText('a_1.0.0.zip')).toBe('AAAA-changed');
  });

  it('rebuilds when the set of included files changes', async () => {
    const a = mod('a_1.0.0.zip', 'AAA');
    const b = mod('b_1.0.0.zip', 'BBB');
    const first = await cache.get('k', [a]);
    const second = await cache.get('k', [a, b]);
    created.push(second);
    expect(second).not.toBe(first);
  });

  it('shares one build between concurrent requests', async () => {
    const a = mod('a_1.0.0.zip', 'AAA');
    const [x, y] = await Promise.all([
      cache.get('k', [a]),
      cache.get('k', [a]),
    ]);
    created.push(x);
    expect(y).toBe(x);
  });

  it('keeps separate archives per key', async () => {
    const a = mod('a_1.0.0.zip', 'AAA');
    const one = await cache.get('inst-1', [a]);
    const two = await cache.get('inst-2', [a]);
    created.push(one, two);
    expect(two).not.toBe(one);
  });
});
