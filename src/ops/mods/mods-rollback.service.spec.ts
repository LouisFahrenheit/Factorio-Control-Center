import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { InstanceItem } from '../../common/types';
import type { PathsService } from '../../config/paths.service';
import type { InstancesService } from '../../instances/instances.service';
import type { ModSettingsSchemaService } from '../files/mod-settings-schema.service';
import type { RuntimeService } from '../runtime.service';
import {
  MAX_MOD_ROLLBACK_POINTS,
  type ModRollbackSummaryDto,
  ModsRollbackService,
} from './mods-rollback.service';

describe('ModsRollbackService', () => {
  let tempDir: string;
  let serverDir: string;
  let modsDir: string;
  let modRollbacksDir: string;
  let modpacksDir: string;

  let service: ModsRollbackService;
  let mockInstances: Partial<InstancesService>;
  let mockRuntime: { isRunning: jest.Mock<boolean, [string]> };
  let mockSchema: { invalidateInstance: jest.Mock<void, [string]> };

  const inst: InstanceItem = {
    id: 'inst-rb-1',
    name: 'Rollback Test Server',
    serverPath: '',
    ip: '0.0.0.0',
    port: '34197',
    rconPort: 27015,
    rconPassword: 'pass',
    autostartServer: false,
    autoEnterPanel: false,
    launchSave: 'latest',
  };

  function writeModList(
    mods: { name: string; enabled: boolean; version?: string }[],
  ): void {
    fs.writeFileSync(
      path.join(modsDir, 'mod-list.json'),
      JSON.stringify({ mods }, null, 2) + '\n',
      'utf-8',
    );
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fcc-mod-rollback-'));
    serverDir = path.join(tempDir, 'server');
    modsDir = path.join(serverDir, 'mods');
    modRollbacksDir = path.join(tempDir, 'storage', 'mod_rollbacks');
    modpacksDir = path.join(tempDir, 'storage', 'modpacks');

    fs.mkdirSync(modsDir, { recursive: true });
    fs.mkdirSync(modRollbacksDir, { recursive: true });
    fs.mkdirSync(modpacksDir, { recursive: true });
    inst.serverPath = serverDir;
    inst.modRollbacksEnabled = true;

    mockInstances = {
      getSelected: jest.fn().mockReturnValue(inst),
      getSelectedId: jest.fn().mockReturnValue(inst.id),
      getById: jest.fn((id: string) => (id === inst.id ? inst : undefined)),
    };
    mockRuntime = {
      isRunning: jest.fn<boolean, [string]>().mockReturnValue(false),
    };
    mockSchema = {
      invalidateInstance: jest.fn<void, [string]>(),
    };

    const mockPaths: Partial<PathsService> = {
      modRollbacksDir,
      modpacksDir,
    };

    service = new ModsRollbackService(
      mockPaths as PathsService,
      mockInstances as InstancesService,
      mockRuntime as unknown as RuntimeService,
      mockSchema as unknown as ModSettingsSchemaService,
    );
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('stores only delta zips, discards no-op captures, and performs reversible rollback', () => {
    fs.writeFileSync(path.join(modsDir, 'keep_1.0.0.zip'), 'keep-content');
    fs.writeFileSync(path.join(modsDir, 'alpha_1.0.0.zip'), 'alpha-v1');
    fs.writeFileSync(path.join(modsDir, 'mod-settings.dat'), 'settings-v1');
    writeModList([
      { name: 'base', enabled: true },
      { name: 'keep', enabled: true },
      { name: 'alpha', enabled: true },
    ]);

    // 1. No-op capture produces no snapshot
    const noopHandle = service.beginCapture(inst.id, serverDir, {
      trigger: 'update_all',
    });
    expect(service.commitCapture(noopHandle)).toBeNull();
    expect(service.countForInstance(inst.id)).toBe(0);

    // 2. Simulate updating alpha 1.0.0 -> 1.1.0 and adding dependency flib 0.15.0
    const handle = service.beginCapture(inst.id, serverDir, {
      trigger: 'update_all',
      actor: 'User: alice',
      candidateModNames: ['alpha', 'flib'],
    });
    fs.unlinkSync(path.join(modsDir, 'alpha_1.0.0.zip'));
    fs.writeFileSync(path.join(modsDir, 'alpha_1.1.0.zip'), 'alpha-v2');
    fs.writeFileSync(path.join(modsDir, 'flib_0.15.0.zip'), 'flib-v1');
    fs.writeFileSync(path.join(modsDir, 'mod-settings.dat'), 'settings-v2');
    writeModList([
      { name: 'base', enabled: true },
      { name: 'keep', enabled: true },
      { name: 'alpha', enabled: true },
      { name: 'flib', enabled: true },
    ]);

    const manifest = service.commitCapture(handle);
    expect(manifest).not.toBeNull();
    expect(service.countForInstance(inst.id)).toBe(1);

    // Unchanged `keep_1.0.0.zip` was not stored in the snapshot delta folder
    const snapFilesDir = path.join(
      modRollbacksDir,
      inst.id,
      manifest!.id,
      'files',
    );
    expect(fs.readdirSync(snapFilesDir)).toEqual(['alpha_1.0.0.zip']);

    const listRes = service.list();
    expect(listRes.ok).toBe(true);
    const items = listRes.items as ModRollbackSummaryDto[];
    expect(items).toHaveLength(1);
    expect(items[0].changes).toEqual([
      {
        name: 'alpha',
        change: 'updated',
        beforeVersion: '1.0.0',
        afterVersion: '1.1.0',
        beforeEnabled: true,
        afterEnabled: true,
      },
      {
        name: 'flib',
        change: 'added',
        afterVersion: '0.15.0',
        afterEnabled: true,
      },
    ]);

    // 3. Rollback restores alpha 1.0.0, removes flib 0.15.0, restores mod-settings.dat,
    // and creates a reversible `rollback` point
    const restoreRes = service.restore(manifest!.id, 'User: alice');
    expect(restoreRes.ok).toBe(true);
    expect(restoreRes.applied_changes).toEqual([
      {
        name: 'alpha',
        change: 'updated',
        beforeVersion: '1.1.0',
        afterVersion: '1.0.0',
        beforeEnabled: true,
        afterEnabled: true,
      },
      {
        name: 'flib',
        change: 'removed',
        beforeVersion: '0.15.0',
        beforeEnabled: true,
      },
    ]);
    expect(mockSchema.invalidateInstance).toHaveBeenCalledWith(inst.id);
    expect(fs.existsSync(path.join(modsDir, 'alpha_1.0.0.zip'))).toBe(true);
    expect(
      fs.readFileSync(path.join(modsDir, 'alpha_1.0.0.zip'), 'utf-8'),
    ).toBe('alpha-v1');
    expect(fs.existsSync(path.join(modsDir, 'alpha_1.1.0.zip'))).toBe(false);
    expect(fs.existsSync(path.join(modsDir, 'flib_0.15.0.zip'))).toBe(false);
    expect(
      fs.readFileSync(path.join(modsDir, 'mod-settings.dat'), 'utf-8'),
    ).toBe('settings-v1');

    // 4. Undo the rollback via the newly created reversible point
    const afterRollbackItems = service.list().items as ModRollbackSummaryDto[];
    expect(afterRollbackItems).toHaveLength(1);
    expect(afterRollbackItems[0].trigger).toBe('rollback');

    const undoRes = service.restore(afterRollbackItems[0].id, 'User: alice');
    expect(undoRes.ok).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'alpha_1.1.0.zip'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'flib_0.15.0.zip'))).toBe(true);
    expect(
      fs.readFileSync(path.join(modsDir, 'mod-settings.dat'), 'utf-8'),
    ).toBe('settings-v2');
  });

  it('enforces FIFO limit of 3 snapshots and blocks restore while server or mod job is running', () => {
    fs.writeFileSync(path.join(modsDir, 'm_1.0.0.zip'), 'v1');
    writeModList([
      { name: 'base', enabled: true },
      { name: 'm', enabled: true },
    ]);

    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_798_582_207_462);
    const createdIds: string[] = [];
    try {
      for (let v = 2; v <= 5; v += 1) {
        const h = service.beginCapture(inst.id, serverDir, {
          trigger: 'update_one',
          triggerDetail: 'm',
          candidateModNames: ['m'],
        });
        fs.unlinkSync(path.join(modsDir, `m_${v - 1}.0.0.zip`));
        fs.writeFileSync(path.join(modsDir, `m_${v}.0.0.zip`), `v${v}`);
        const m = service.commitCapture(h);
        expect(m).not.toBeNull();
        createdIds.push(m!.id);
      }
    } finally {
      nowSpy.mockRestore();
    }

    expect(service.countForInstance(inst.id)).toBe(MAX_MOD_ROLLBACK_POINTS);
    const items = service.list().items as ModRollbackSummaryDto[];
    expect(items.map((x) => x.id)).toEqual([
      createdIds[3],
      createdIds[2],
      createdIds[1],
    ]);

    // Guard: server running
    mockRuntime.isRunning.mockReturnValueOnce(true);
    expect(service.restore(items[0].id)).toEqual({
      ok: false,
      error: 'server_running',
    });

    // Guard: mod job running
    expect(service.restore(items[0].id, 'Web', () => true)).toEqual({
      ok: false,
      error: 'mod_job_already_running',
    });
  });

  it('preserves active modpack pointer on rollback', () => {
    const packADir = path.join(modpacksDir, 'PackA');
    const packBDir = path.join(modpacksDir, 'PackB');
    fs.mkdirSync(packADir, { recursive: true });
    fs.mkdirSync(packBDir, { recursive: true });
    const activePtr = path.join(modpacksDir, `.active-${inst.id}.txt`);
    fs.writeFileSync(activePtr, 'PackA', 'utf-8');
    fs.writeFileSync(path.join(modsDir, 'packa_1.0.0.zip'), 'a');
    writeModList([
      { name: 'base', enabled: true },
      { name: 'packa', enabled: true },
    ]);

    const h = service.beginCapture(inst.id, serverDir, {
      trigger: 'modpack_activate',
      triggerDetail: 'PackB',
    });
    fs.unlinkSync(path.join(modsDir, 'packa_1.0.0.zip'));
    fs.writeFileSync(path.join(modsDir, 'packb_1.0.0.zip'), 'b');
    fs.writeFileSync(activePtr, 'PackB', 'utf-8');
    writeModList([
      { name: 'base', enabled: true },
      { name: 'packb', enabled: true },
    ]);
    const m = service.commitCapture(h);

    expect(service.restore(m!.id).ok).toBe(true);
    expect(fs.readFileSync(activePtr, 'utf-8').trim()).toBe('PackA');
    expect(fs.existsSync(path.join(modsDir, 'packa_1.0.0.zip'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'packb_1.0.0.zip'))).toBe(false);
  });

  it('skips snapshot capture when modRollbacksEnabled is false and clears stored points', () => {
    fs.writeFileSync(path.join(modsDir, 'm_1.0.0.zip'), 'v1');
    writeModList([
      { name: 'base', enabled: true },
      { name: 'm', enabled: true },
    ]);

    // Capture 1 point while enabled
    const h1 = service.beginCapture(inst.id, serverDir, {
      trigger: 'update_one',
      triggerDetail: 'm',
      candidateModNames: ['m'],
    });
    fs.unlinkSync(path.join(modsDir, 'm_1.0.0.zip'));
    fs.writeFileSync(path.join(modsDir, 'm_2.0.0.zip'), 'v2');
    expect(service.commitCapture(h1)).not.toBeNull();
    expect(service.countForInstance(inst.id)).toBe(1);

    // Disable per-instance rollback creation
    inst.modRollbacksEnabled = false;
    const hDisabled = service.beginCapture(inst.id, serverDir, {
      trigger: 'update_one',
      triggerDetail: 'm',
      candidateModNames: ['m'],
    });
    expect(hDisabled).toBeNull();
    expect(service.countForInstance(inst.id)).toBe(1);

    // Guard clear while mod job is running
    expect(service.clear(() => true)).toEqual({
      ok: false,
      error: 'mod_job_already_running',
    });

    // Clear all stored points
    const clearRes = service.clear(() => false);
    expect(clearRes).toEqual({
      ok: true,
      deleted_count: 1,
      rollback_count: 0,
    });
    expect(service.countForInstance(inst.id)).toBe(0);
  });
});
