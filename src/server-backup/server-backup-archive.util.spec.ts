import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import AdmZip from 'adm-zip';
import {
  buildRedactedConfigsZipBuffer,
  collectConfigBundleFiles,
  computeModsFolderHash,
  computeRecordIdsToPrune,
  computeSaveZipContentHash,
  extractModsFolderZipStream,
  inspectUploadedModsZip,
  mergeServerSettingsPreservingIdentity,
  readConfigsZipEntries,
  stripBackupTimestampPrefix,
  writeConfigsZipAtomic,
  writeModsFolderZipAtomic,
} from './server-backup-archive.util';

describe('server-backup-archive.util', () => {
  let tempRoot = '';

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'fcc-srv-bkp-util-'));
  });

  afterEach(() => {
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  describe('computeRecordIdsToPrune', () => {
    it('exempts pinned backups and excludes them from maxCountPerServer', () => {
      const now = 1_700_000_000_000;
      const records = [
        {
          id: 'u1',
          pinned: false,
          sections: ['save' as const],
          totalSizeBytes: 100,
          createdAtMs: now - 1000,
        },
        {
          id: 'p1',
          pinned: true,
          sections: ['save' as const],
          totalSizeBytes: 500,
          createdAtMs: now - 2000,
        },
        {
          id: 'u2',
          pinned: false,
          sections: ['save' as const],
          totalSizeBytes: 100,
          createdAtMs: now - 3000,
        },
        {
          id: 'p2',
          pinned: true,
          sections: ['save' as const],
          totalSizeBytes: 500,
          createdAtMs: now - 4000,
        },
        {
          id: 'u3',
          pinned: false,
          sections: ['save' as const],
          totalSizeBytes: 100,
          createdAtMs: now - 5000,
        },
      ];

      const pruned = computeRecordIdsToPrune(records, {
        maxCountPerServer: 2,
        maxAgeDays: null,
        maxTotalSizeMbPerServer: null,
        nowMs: now,
      });

      expect(pruned).toEqual(['u3']);
    });

    it('never prunes the single newest save backup due to age or size quota', () => {
      const dayMs = 24 * 60 * 60 * 1000;
      const now = 1_700_000_000_000;
      const mb = 1024 * 1024;
      const records = [
        {
          id: 'cfg-newest',
          pinned: false,
          sections: ['server_config' as const],
          totalSizeBytes: 1 * mb,
          createdAtMs: now - 40 * dayMs,
        },
        {
          id: 'save-only-remaining',
          pinned: false,
          sections: ['save' as const],
          totalSizeBytes: 500 * mb,
          createdAtMs: now - 60 * dayMs,
        },
        {
          id: 'save-ancient',
          pinned: false,
          sections: ['save' as const],
          totalSizeBytes: 100 * mb,
          createdAtMs: now - 90 * dayMs,
        },
      ];

      const pruned = computeRecordIdsToPrune(records, {
        maxCountPerServer: 10,
        maxAgeDays: 7,
        maxTotalSizeMbPerServer: 50,
        nowMs: now,
      });

      expect(pruned).toContain('cfg-newest');
      expect(pruned).toContain('save-ancient');
      expect(pruned).not.toContain('save-only-remaining');
    });
  });

  describe('config bundle collection & token redaction', () => {
    it('collects mod locks from mods/*.zip and redacts tokens for non-admins', () => {
      const srvDir = join(tempRoot, 'server');
      const modsDir = join(srvDir, 'mods');
      mkdirSync(modsDir, { recursive: true });

      writeFileSync(
        join(modsDir, 'mod-list.json'),
        JSON.stringify({
          mods: [
            { name: 'base', enabled: true },
            { name: 'Krastorio2', enabled: true },
            { name: 'helmod', enabled: false },
          ],
        }),
      );
      writeFileSync(join(modsDir, 'Krastorio2_1.3.24.zip'), 'dummy');
      writeFileSync(join(modsDir, 'helmod_0.12.19.zip'), 'dummy');

      writeFileSync(
        join(srvDir, 'server-settings.json'),
        JSON.stringify({
          name: 'Prod Server',
          token: 'super_secret_token',
          'service-token': 'another_secret',
          max_players: 32,
        }),
      );

      const bundle = collectConfigBundleFiles({
        serverPath: srvDir,
        announcementsPath: join(tempRoot, 'ann.json'),
        includeModConfig: true,
        includeServerConfig: true,
      });

      expect(bundle.sectionsPresent).toEqual(['mod_config', 'server_config']);
      expect(bundle.sha256).toBeTruthy();
      expect(bundle.modLocks).toEqual([
        {
          name: 'helmod',
          enabled: false,
          version: '0.12.19',
          fileName: 'helmod_0.12.19.zip',
        },
        {
          name: 'Krastorio2',
          enabled: true,
          version: '1.3.24',
          fileName: 'Krastorio2_1.3.24.zip',
        },
      ]);

      const cfgZipPath = join(tempRoot, 'test.configs.zip');
      writeConfigsZipAtomic(cfgZipPath, bundle.entries);
      const parsed = readConfigsZipEntries(cfgZipPath);
      expect(parsed.modLocks).toHaveLength(2);

      const redactedBuf = buildRedactedConfigsZipBuffer(cfgZipPath);
      const redactedZip = new AdmZip(redactedBuf);
      const settingsEntry = redactedZip.getEntry(
        'server_config/server-settings.json',
      );
      expect(settingsEntry).toBeDefined();
      const settingsDoc = JSON.parse(
        settingsEntry!.getData().toString('utf-8'),
      ) as Record<string, unknown>;
      expect(settingsDoc.token).toBe('');
      expect(settingsDoc['service-token']).toBe('');
      expect(settingsDoc.max_players).toBe(32);
    });
  });

  describe('mergeServerSettingsPreservingIdentity', () => {
    it('keeps target server identity, visibility, and credentials while applying gameplay settings', () => {
      const backupDoc = {
        name: 'Main Public 24/7',
        description: 'Public cluster',
        visibility: { public: true, lan: true },
        username: 'source_account',
        password: 'source_account_pw',
        game_password: 'source_join_pw',
        admin_password: 'source_admin_pw',
        token: 'old_token',
        'service-token': 'old_service_token',
        autosave_interval: 15,
        max_players: 64,
      };
      const targetDoc = {
        name: 'Private Sandbox',
        visibility: { public: false, lan: true },
        game_password: 'test_password',
        token: 'fresh_token',
        autosave_interval: 5,
        max_players: 4,
      };

      const merged = mergeServerSettingsPreservingIdentity(
        backupDoc,
        targetDoc,
      );
      expect(merged.name).toBe('Private Sandbox');
      expect(merged.visibility).toEqual({ public: false, lan: true });
      expect(merged.game_password).toBe('test_password');
      expect(merged.token).toBe('fresh_token');
      expect(merged.description).toBeUndefined();
      expect(merged.username).toBeUndefined();
      expect(merged.password).toBeUndefined();
      expect(merged.admin_password).toBeUndefined();
      expect(merged['service-token']).toBeUndefined();
      expect(merged.autosave_interval).toBe(15);
      expect(merged.max_players).toBe(64);
    });
  });

  describe('computeSaveZipContentHash', () => {
    it('matches identical inner files regardless of ZIP entry timestamps or top-level save folder', async () => {
      const zipA = new AdmZip();
      zipA.addFile('_autosave1/level.dat0', Buffer.from('same-world-state'));
      const entryA = zipA.getEntry('_autosave1/level.dat0')!;
      entryA.header.time = new Date('2026-01-01T00:00:00Z');
      const pathA = join(tempRoot, '_autosave1.zip');
      zipA.writeZip(pathA);

      const zipB = new AdmZip();
      zipB.addFile('_autosave2/level.dat0', Buffer.from('same-world-state'));
      const entryB = zipB.getEntry('_autosave2/level.dat0')!;
      entryB.header.time = new Date('2026-12-07T12:30:00Z');
      const pathB = join(tempRoot, '_autosave2.zip');
      zipB.writeZip(pathB);

      const hashA = await computeSaveZipContentHash(pathA);
      const hashB = await computeSaveZipContentHash(pathB);
      expect(hashA).toMatch(/^zipcrc:[a-f0-9]{64}$/);
      expect(hashB).toBe(hashA);

      const zipC = new AdmZip();
      zipC.addFile('_autosave2/level.dat0', Buffer.from('advanced-tick-state'));
      const pathC = join(tempRoot, '_autosave3.zip');
      zipC.writeZip(pathC);
      const hashC = await computeSaveZipContentHash(pathC);
      expect(hashC).not.toBe(hashA);
    });
  });

  describe('stripBackupTimestampPrefix', () => {
    it('strips timestamp and short id suffix cleanly', () => {
      expect(
        stripBackupTimestampPrefix(
          '20261206_180000__nauvis_main__a1b2c3d4.zip',
        ),
      ).toBe('nauvis_main.zip');
    });
  });

  describe('streaming full mods/ folder archive, inspection & extraction', () => {
    it('streams mods/*.zip and unpacked mod subdirectories into .mods.zip and restores cleanly', async () => {
      const srcMods = join(tempRoot, 'src-mods');
      const customModDir = join(srcMods, 'my_unpacked_mod_0.2.1');
      mkdirSync(customModDir, { recursive: true });

      writeFileSync(
        join(srcMods, 'mod-list.json'),
        JSON.stringify({
          mods: [
            { name: 'base', enabled: true },
            { name: 'flib', enabled: true },
            { name: 'my_unpacked_mod', enabled: false },
          ],
        }),
      );
      const flibZip = new AdmZip();
      flibZip.addFile('flib_0.14.2/info.json', Buffer.from('{"name":"flib"}'));
      flibZip.writeZip(join(srcMods, 'flib_0.14.2.zip'));
      writeFileSync(
        join(customModDir, 'info.json'),
        '{"name":"my_unpacked_mod","version":"0.2.1"}',
      );
      // Temp file must be ignored
      writeFileSync(join(srcMods, 'downloading.tmp'), 'partial');

      const hash1 = await computeModsFolderHash(srcMods);
      const hash2 = await computeModsFolderHash(srcMods);
      expect(hash1).toMatch(/^modsdir:[a-f0-9]{64}$/);
      expect(hash2).toBe(hash1);

      const archivePath = join(tempRoot, 'test.mods.zip');
      const archived = await writeModsFolderZipAtomic(srcMods, archivePath);
      expect(archived.filesCount).toBe(3);
      expect(archived.sizeBytes).toBeGreaterThan(0);

      const inspected = await inspectUploadedModsZip(archivePath);
      expect(inspected.valid).toBe(true);
      expect(inspected.filesCount).toBe(3);
      expect(inspected.modLocks).toEqual([
        {
          name: 'flib',
          enabled: true,
          version: '0.14.2',
          fileName: 'flib_0.14.2.zip',
        },
      ]);

      const dstMods = join(tempRoot, 'dst-mods');
      mkdirSync(dstMods, { recursive: true });
      writeFileSync(join(dstMods, 'stale_old_mod_9.9.9.zip'), 'stale');

      const extracted = await extractModsFolderZipStream(archivePath, dstMods, {
        clearExisting: true,
      });
      expect(extracted.extractedFilesCount).toBe(3);
      expect(existsSync(join(dstMods, 'stale_old_mod_9.9.9.zip'))).toBe(false);
      expect(existsSync(join(dstMods, 'flib_0.14.2.zip'))).toBe(true);
      expect(
        readFileSync(
          join(dstMods, 'my_unpacked_mod_0.2.1', 'info.json'),
          'utf-8',
        ),
      ).toContain('my_unpacked_mod');
    });
  });
});
