import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import AdmZip from 'adm-zip';
import type { Repository } from 'typeorm';
import { ServerBackupService } from './server-backup.service';
import type { ServerBackupRecord } from './server-backup-record.entity';
import type { ServerBackupPolicy } from './server-backup-policy.entity';
import type { PathsService } from '../config/paths.service';
import type { FccConfigService } from '../config/fcc-config.service';
import type { InstancesService } from '../instances/instances.service';
import type { RuntimeService } from '../ops/runtime.service';
import type { ModPortalService } from '../ops/mod-portal/mod-portal.service';
import type { ModSettingsSchemaService } from '../ops/files/mod-settings-schema.service';
import type { InstanceHistoryService } from '../ops/instance-history.service';
import type { AuditLogService } from '../maintenance/audit-log.service';
import type { NotificationsService } from '../notifications/notifications.service';

function createInMemoryRepo<T extends { id: string }>(): Repository<T> & {
  rows: T[];
} {
  const rows: T[] = [];
  const repo = {
    rows,
    create: jest.fn((data: Partial<T>) => ({ ...(data as T) })),
    save: jest.fn((input: T | T[]) => {
      const arr = Array.isArray(input) ? input : [input];
      for (const item of arr) {
        const idx = rows.findIndex((r) => r.id === item.id);
        if (idx >= 0) rows[idx] = { ...rows[idx], ...item };
        else rows.push({ ...item });
      }
      return Promise.resolve(input);
    }),
    find: jest.fn(
      (opts?: {
        where?: Partial<T>;
        order?: Record<string, 'ASC' | 'DESC'>;
        take?: number;
      }) => {
        let out = [...rows];
        if (opts?.where) {
          for (const [k, v] of Object.entries(opts.where)) {
            out = out.filter((r) => (r as Record<string, unknown>)[k] === v);
          }
        }
        if (opts?.order?.createdAt === 'DESC') {
          out.sort((a, b) => {
            const ta = new Date(
              String((a as Record<string, unknown>).createdAt),
            ).getTime();
            const tb = new Date(
              String((b as Record<string, unknown>).createdAt),
            ).getTime();
            return tb - ta;
          });
        }
        if (opts?.take) out = out.slice(0, opts.take);
        return Promise.resolve(out);
      },
    ),
    findOneBy: jest.fn((where: Partial<T>) => {
      const found = rows.find((r) =>
        Object.entries(where).every(
          ([k, v]) => (r as Record<string, unknown>)[k] === v,
        ),
      );
      return Promise.resolve(found ?? null);
    }),
    delete: jest.fn((crit: string | string[]) => {
      const ids = new Set(Array.isArray(crit) ? crit : [crit]);
      for (let i = rows.length - 1; i >= 0; i--) {
        if (ids.has(rows[i].id)) rows.splice(i, 1);
      }
      return Promise.resolve({ affected: ids.size });
    }),
  };
  return repo as unknown as Repository<T> & { rows: T[] };
}

function writeFakeSaveZip(filePath: string, payload: string): void {
  const zip = new AdmZip();
  zip.addFile('world/level.dat0', Buffer.from(payload, 'utf-8'));
  zip.writeZip(filePath);
}

describe('ServerBackupService', () => {
  let tempDir = '';
  let vaultDir = '';
  let srvADir = '';
  let srvBDir = '';
  let recordRepo: ReturnType<typeof createInMemoryRepo<ServerBackupRecord>>;
  let policyRepo: ReturnType<typeof createInMemoryRepo<ServerBackupPolicy>>;
  let service: ServerBackupService;
  let runtimeMock: {
    isRunning: jest.Mock;
    get: jest.Mock;
    rconExec: jest.Mock;
    stop: jest.Mock;
    waitUntilStopped: jest.Mock;
    kill: jest.Mock;
    start: jest.Mock;
    appendSystemLog: jest.Mock;
  };
  let auditLogMock: { record: jest.Mock };
  let instanceHistoryMock: { recordBackupRestore: jest.Mock };
  let inspectMock: jest.Mock;
  let portalMock: {
    isBuiltin: jest.Mock;
    loadCredentials: jest.Mock;
    fetchFull: jest.Mock;
    downloadRelease: jest.Mock;
    pruneOldZips: jest.Mock;
    clearVerifyCache: jest.Mock;
  };

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'fcc-srv-bkp-svc-'));
    vaultDir = join(tempDir, 'save_backups');
    srvADir = join(tempDir, 'srv-a');
    srvBDir = join(tempDir, 'srv-b');
    mkdirSync(join(srvADir, 'saves'), { recursive: true });
    mkdirSync(join(srvADir, 'mods'), { recursive: true });
    mkdirSync(join(srvBDir, 'saves'), { recursive: true });
    mkdirSync(join(srvBDir, 'mods'), { recursive: true });

    writeFileSync(
      join(srvADir, 'server-settings.json'),
      JSON.stringify({
        name: 'Alpha Public',
        visibility: { public: true },
        game_password: '',
        max_players: 20,
      }),
    );
    writeFileSync(
      join(srvADir, 'mods', 'mod-list.json'),
      JSON.stringify({
        mods: [
          { name: 'base', enabled: true },
          { name: 'flib', enabled: true },
        ],
      }),
    );
    writeFileSync(join(srvADir, 'mods', 'flib_0.14.2.zip'), 'flib-zip');

    writeFileSync(
      join(srvBDir, 'server-settings.json'),
      JSON.stringify({
        name: 'Beta Private',
        visibility: { public: false },
        game_password: 'secret',
        max_players: 4,
      }),
    );

    recordRepo = createInMemoryRepo<ServerBackupRecord>();
    policyRepo = createInMemoryRepo<ServerBackupPolicy>();

    const instancesMap: Record<
      string,
      { id: string; name: string; serverPath: string; launchSave: string }
    > = {
      'srv-a': {
        id: 'srv-a',
        name: 'Server Alpha',
        serverPath: srvADir,
        launchSave: 'latest',
      },
      'srv-b': {
        id: 'srv-b',
        name: 'Server Beta',
        serverPath: srvBDir,
        launchSave: 'latest',
      },
    };

    const paths = {
      saveBackupsDir: vaultDir,
      announcementsPath: (id: string) => join(tempDir, `ann_${id}.json`),
    } as unknown as PathsService;

    const config = {
      webPanel: {
        global_username: 'admin',
        global_token: 'tok123',
        mod_download_concurrency: 2,
      },
      langCode: 'ru',
      translateModNames: false,
    } as unknown as FccConfigService;

    const instances = {
      getById: jest.fn((id: string) => instancesMap[id]),
      update: jest.fn((id: string, patch: { launchSave?: string }) => {
        if (instancesMap[id] && patch.launchSave) {
          instancesMap[id].launchSave = patch.launchSave;
        }
        return Promise.resolve({ ok: true });
      }),
    } as unknown as InstancesService;

    runtimeMock = {
      isRunning: jest.fn(() => false),
      get: jest.fn(() => undefined),
      rconExec: jest.fn(() => Promise.resolve({ ok: true })),
      stop: jest.fn(() => Promise.resolve({ ok: true })),
      waitUntilStopped: jest.fn(() => Promise.resolve(true)),
      kill: jest.fn(() => Promise.resolve({ ok: true })),
      start: jest.fn(() => Promise.resolve({ ok: true })),
      appendSystemLog: jest.fn(),
    };
    const runtime = runtimeMock as unknown as RuntimeService;

    inspectMock = jest.fn(() =>
      Promise.resolve({
        path: '',
        header: {
          factorio_version: [2, 0, 32, 0],
          campaign: '',
          level_name: 'freeplay',
          base_mod: 'space-age',
          difficulty: 0,
          mods: [
            { name: 'base', version: [2, 0, 32], crc: 1 },
            { name: 'flib', version: [0, 14, 2], crc: 2 },
          ],
        },
        header_error: null,
        header_source: 'level.dat0',
        members: [],
        has_level_dat: true,
        has_level_init: true,
        script_output_files: [],
      }),
    );

    portalMock = {
      isBuiltin: jest.fn((n: string) => n === 'base' || n === 'space-age'),
      loadCredentials: jest.fn(() => ({ user: 'admin', token: 'tok123' })),
      fetchFull: jest.fn(() =>
        Promise.resolve({
          releases: [{ version: '0.14.2', download_url: '/dl/flib' }],
        }),
      ),
      downloadRelease: jest.fn((_rel: unknown, modsDir: string) => {
        writeFileSync(join(modsDir, 'flib_0.14.2.zip'), 'downloaded-flib');
        return Promise.resolve('flib_0.14.2.zip');
      }),
      pruneOldZips: jest.fn(),
      clearVerifyCache: jest.fn(),
    };

    const modSettingsSchema = {
      invalidateInstance: jest.fn(),
    } as unknown as ModSettingsSchemaService;

    auditLogMock = {
      record: jest.fn(),
    };
    const auditLog = auditLogMock as unknown as AuditLogService;

    const notifications = {
      onServerBackupSuccess: jest.fn(() => Promise.resolve()),
      onServerBackupFailed: jest.fn(() => Promise.resolve()),
    } as unknown as NotificationsService;

    instanceHistoryMock = {
      recordBackupRestore: jest.fn(),
    };

    service = new ServerBackupService(
      recordRepo,
      policyRepo,
      paths,
      config,
      instances,
      runtime,
      { inspectSaveZip: inspectMock },
      portalMock as unknown as ModPortalService,
      modSettingsSchema,
      auditLog,
      notifications,
      instanceHistoryMock as unknown as InstanceHistoryService,
    );
  });

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('creates backup, skips unchanged stat/hash, and creates config_only snapshot when only settings change', async () => {
    const savePath = join(srvADir, 'saves', 'nauvis.zip');
    writeFakeSaveZip(savePath, 'tick-100');

    // 1. Initial full backup
    const r1 = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'scheduled',
      skipIfUnchanged: true,
    });
    expect(r1.status).toBe('backed_up');
    expect(r1.record?.sections).toEqual([
      'save',
      'mod_config',
      'server_config',
    ]);

    // 2. Immediate re-run without changes -> skipped_unchanged (fast stat path)
    const r2 = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'scheduled',
      skipIfUnchanged: true,
    });
    expect(r2.status).toBe('skipped_unchanged');
    expect(r2.reason).toBe('unchanged_stat');

    // 3. Touch save mtime without changing content -> skipped_unchanged (SHA-256 hash path)
    const future = new Date(Date.now() + 10_000);
    utimesSync(savePath, future, future);
    const r3 = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'scheduled',
      skipIfUnchanged: true,
    });
    expect(r3.status).toBe('skipped_unchanged');
    expect(r3.reason).toBe('unchanged_hash');

    // 4. Modify server-settings.json while save remains identical -> lightweight config_only snapshot!
    writeFileSync(
      join(srvADir, 'server-settings.json'),
      JSON.stringify({
        name: 'Alpha Public',
        visibility: { public: true },
        game_password: '',
        max_players: 50,
      }),
    );
    const r4 = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'scheduled',
      skipIfUnchanged: true,
      snapshotConfigsWhenSaveUnchanged: true,
    });
    expect(r4.status).toBe('backed_up');
    expect(r4.record?.sections).toEqual(['mod_config', 'server_config']);
    expect(r4.record?.saveSizeBytes).toBe(0);
  });

  it('recovers pinned & renamed backups from .meta.json when SQLite DB is rolled back', async () => {
    writeFakeSaveZip(join(srvADir, 'saves', 'world.zip'), 'tick-500');
    const res = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'manual',
    });
    const id = res.record!.id;

    await service.renameBackup(id, 'Before Gleba Landing');
    await service.setPin(id, true, 'Milestone');

    // Simulate SQLite DB wipe / rollback
    recordRepo.rows.length = 0;
    expect((await service.listRecords()).items).toHaveLength(0);

    const recStats = await service.reconcileDiskAndDb();
    expect(recStats.recovered).toBe(1);

    const list = (await service.listRecords()).items;
    expect(list).toHaveLength(1);
    expect(list[0].displayName).toBe('Before Gleba Landing');
    expect(list[0].pinned).toBe(true);
    expect(list[0].pinNote).toBe('Milestone');
  });

  it('restores cross-server with exact Mod Portal download and preserves target server identity', async () => {
    writeFakeSaveZip(join(srvADir, 'saves', 'space_age.zip'), 'tick-999');
    const created = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'manual',
    });
    const backupId = created.record!.id;

    const restoreRes = await service.restoreBackup(backupId, {
      targetInstanceId: 'srv-b',
      restoreSave: true,
      restoreModConfig: true,
      restoreServerConfig: true,
      downloadMissingMods: true,
      preserveTargetIdentity: true,
      postAction: 'set_launch',
    });

    expect(restoreRes.ok).toBe(true);
    expect(restoreRes.restoredSaveName).toBe('space_age.zip');
    expect(restoreRes.downloadedMods).toEqual(['flib@0.14.2']);
    expect(existsSync(join(srvBDir, 'saves', 'space_age.zip'))).toBe(true);
    expect(existsSync(join(srvBDir, 'mods', 'flib_0.14.2.zip'))).toBe(true);

    // Target server kept its own name, visibility, and game_password, but got Alpha's max_players=20!
    const betaSettings = JSON.parse(
      readFileSync(join(srvBDir, 'server-settings.json'), 'utf-8'),
    ) as Record<string, unknown>;
    expect(betaSettings.name).toBe('Beta Private');
    expect(betaSettings.visibility).toEqual({ public: false });
    expect(betaSettings.game_password).toBe('secret');
    expect(betaSettings.max_players).toBe(20);
  });

  it('uploads combined save and config zip archives as a pinned uploaded record and rejects invalid zips', async () => {
    const tmpSave = join(tempDir, 'ext_world.zip');
    writeFakeSaveZip(tmpSave, 'uploaded-tick');

    const tmpCfg = join(tempDir, 'ext.configs.zip');
    const cfgZip = new AdmZip();
    cfgZip.addFile(
      'server_config/server-settings.json',
      Buffer.from(JSON.stringify({ name: 'Uploaded Srv', max_players: 42 })),
    );
    cfgZip.addFile(
      'mod_config/mod-list.json',
      Buffer.from(
        JSON.stringify({
          mods: [
            { name: 'base', enabled: true },
            { name: 'flib', enabled: true },
          ],
        }),
      ),
    );
    cfgZip.writeZip(tmpCfg);

    const rec = await service.uploadBackup({
      instanceId: 'srv-a',
      files: [
        { path: tmpSave, originalname: 'ext_world.zip' },
        { path: tmpCfg, originalname: 'ext.configs.zip' },
      ],
      customLabel: 'Imported Snapshot',
      pinned: true,
      actor: 'User: admin',
    });

    expect(rec.triggerType).toBe('uploaded');
    expect(rec.displayName).toBe('Imported Snapshot');
    expect(rec.pinned).toBe(true);
    expect(rec.sections).toEqual(['save', 'mod_config', 'server_config']);

    // Reject random zip that is neither a valid Factorio save nor an FCC config archive
    const badZipPath = join(tempDir, 'random.zip');
    const badZip = new AdmZip();
    badZip.addFile('readme.txt', Buffer.from('hello'));
    badZip.writeZip(badZipPath);
    inspectMock.mockResolvedValueOnce({
      error: 'not_a_factorio_save',
      header: null,
    });

    await expect(
      service.uploadBackup({
        instanceId: 'srv-a',
        files: [{ path: badZipPath, originalname: 'random.zip' }],
      }),
    ).rejects.toThrow('srv_backup_upload_invalid_zip');
  });

  it('skips backup when RCON /save rewrites ZIP DOS timestamps without changing world data', async () => {
    const savePath = join(srvADir, 'saves', 'paused.zip');
    const z1 = new AdmZip();
    z1.addFile('paused/level.dat0', Buffer.from('paused-tick-42'));
    z1.getEntry('paused/level.dat0')!.header.time = new Date(
      '2026-06-01T10:00:00Z',
    );
    z1.writeZip(savePath);

    const r1 = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'scheduled',
      skipIfUnchanged: true,
    });
    expect(r1.status).toBe('backed_up');

    // Rewrite .zip with a brand-new DOS entry header timestamp and file mtime (changes outer file SHA-256)
    const z2 = new AdmZip();
    z2.addFile('paused/level.dat0', Buffer.from('paused-tick-42'));
    z2.getEntry('paused/level.dat0')!.header.time = new Date(
      '2026-12-07T18:00:00Z',
    );
    z2.writeZip(savePath);
    const future = new Date(Date.now() + 60_000);
    utimesSync(savePath, future, future);

    const r2 = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'scheduled',
      skipIfUnchanged: true,
    });
    expect(r2.status).toBe('skipped_unchanged');
    expect(r2.reason).toBe('unchanged_hash');
  });

  it('marks instance as restoring during stop and protects fresh target without server-settings.json', async () => {
    writeFileSync(
      join(srvADir, 'server-settings.json'),
      JSON.stringify({
        name: 'Alpha Public',
        visibility: { public: true, lan: true },
        token: 'alpha_secret_token',
        admin_password: 'alpha_admin_secret',
        max_players: 32,
      }),
    );
    writeFakeSaveZip(join(srvADir, 'saves', 'world.zip'), 'tick-777');

    const created = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'manual',
    });
    const backupId = created.record!.id;

    // Simulate brand-new target server without server-settings.json on disk, currently running
    rmSync(join(srvBDir, 'server-settings.json'), { force: true });
    runtimeMock.isRunning.mockReturnValue(true);

    let sawRestoringFlagDuringStop = false;
    runtimeMock.stop.mockImplementation(() => {
      sawRestoringFlagDuringStop = service.isRestoringInstance('srv-b');
      return Promise.resolve({ ok: true });
    });

    const res = await service.restoreBackup(backupId, {
      targetInstanceId: 'srv-b',
      restoreSave: true,
      restoreServerConfig: true,
      preserveTargetIdentity: true,
      createPreRestoreBackup: false,
      postAction: 'restart_server',
    });

    expect(res.restarted).toBe(true);
    expect(sawRestoringFlagDuringStop).toBe(true);
    expect(service.isRestoringInstance('srv-b')).toBe(false);

    const betaSettings = JSON.parse(
      readFileSync(join(srvBDir, 'server-settings.json'), 'utf-8'),
    ) as Record<string, unknown>;
    expect(betaSettings.name).toBe('Server Beta');
    expect(betaSettings.visibility).toEqual({ public: false, lan: true });
    expect(betaSettings.username).toBe('admin');
    expect(betaSettings.token).toBe('tok123');
    expect(betaSettings.admin_password).toBeUndefined();
    expect(betaSettings.max_players).toBe(32);

    // Verify server log lines, server history entry, and detailed audit log message
    expect(runtimeMock.appendSystemLog).toHaveBeenCalledWith(
      'srv-b',
      expect.stringContaining('[Backup Restore] Starting restore'),
    );
    expect(runtimeMock.appendSystemLog).toHaveBeenCalledWith(
      'srv-b',
      expect.stringContaining('[Backup Restore] Restore completed:'),
    );
    expect(instanceHistoryMock.recordBackupRestore).toHaveBeenCalledWith(
      srvBDir,
      undefined,
      true,
      expect.any(String),
      expect.objectContaining({
        source_instance_id: 'srv-a',
        source_server_name: 'Server Alpha',
        cross_server: true,
        restored_sections: ['server_config', 'save'],
        restored_save_name: 'world.zip',
        preserve_identity: true,
        restarted: true,
      }),
    );
    expect(auditLogMock.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event_kind: 'server_backup_restore',
        instance_id: 'srv-b',
        success: true,
        detail: expect.objectContaining({
          message: expect.stringContaining('Restored backup (') as unknown,
        }) as unknown,
      }),
    );
  });

  it('archives entire mods/ folder in full_folder mode, skips unchanged, uploads .mods.zip, and restores offline without Mod Portal', async () => {
    // Place an unpacked custom mod and a mod .zip on srv-a
    const customDir = join(srvADir, 'mods', 'custom_private_1.0.0');
    mkdirSync(customDir, { recursive: true });
    writeFileSync(
      join(customDir, 'control.lua'),
      'script.on_init(function() end)',
    );
    writeFakeSaveZip(join(srvADir, 'saves', 'modded.zip'), 'tick-300');

    const r1 = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'scheduled',
      includeSave: true,
      includeModConfig: true,
      modBackupMode: 'full_folder',
      includeServerConfig: false,
      skipIfUnchanged: true,
    });
    expect(r1.status).toBe('backed_up');
    expect(r1.record?.sections).toContain('mods_full');
    expect(r1.record?.modsFileName).toMatch(/\.mods\.zip$/);
    expect(r1.record?.modsSizeBytes).toBeGreaterThan(0);

    // Second run without changes is skipped
    const r2 = await service.runInstanceBackup({
      instanceId: 'srv-a',
      triggerType: 'scheduled',
      includeSave: true,
      includeModConfig: true,
      modBackupMode: 'full_folder',
      includeServerConfig: false,
      skipIfUnchanged: true,
    });
    expect(r2.status).toBe('skipped_unchanged');

    // Add a stale mod on srv-b and disable Mod Portal credentials to prove offline restore from .mods.zip
    writeFileSync(join(srvBDir, 'mods', 'obsolete_0.0.1.zip'), 'old');
    portalMock.loadCredentials.mockReturnValue(null);
    portalMock.fetchFull.mockClear();

    const restoreRes = await service.restoreBackup(r1.record!.id, {
      targetInstanceId: 'srv-b',
      restoreSave: false,
      restoreModConfig: true,
      restoreFullModsFolder: true,
      clearExistingMods: true,
      downloadMissingMods: false,
      restoreServerConfig: false,
      createPreRestoreBackup: false,
      postAction: 'none',
    });

    expect(restoreRes.ok).toBe(true);
    expect(restoreRes.restoredSections).toContain('mods_full');
    expect(portalMock.fetchFull).not.toHaveBeenCalled();
    expect(existsSync(join(srvBDir, 'mods', 'obsolete_0.0.1.zip'))).toBe(false);
    expect(existsSync(join(srvBDir, 'mods', 'flib_0.14.2.zip'))).toBe(true);
    expect(
      existsSync(join(srvBDir, 'mods', 'custom_private_1.0.0', 'control.lua')),
    ).toBe(true);

    // Download .mods.zip and re-upload it standalone via uploadBackup
    const rawRec = await service.getRecordByIdOrThrow(r1.record!.id);
    const dl = service.getModsDownloadFile(rawRec);
    const uploadCopy = join(tempDir, 'reupload.mods.zip');
    writeFileSync(uploadCopy, readFileSync(dl.filePath));

    const uploadedDto = await service.uploadBackup({
      instanceId: 'srv-b',
      files: [{ path: uploadCopy, originalname: dl.downloadName }],
      customLabel: 'Uploaded Full Mods',
    });
    expect(uploadedDto.sections).toContain('mods_full');
    expect(uploadedDto.modsFileName).toMatch(/\.mods\.zip$/);
  });
});
