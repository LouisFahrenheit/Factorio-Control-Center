import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { FccConfigService } from '../config/fcc-config.service';
import type { InstancesService } from '../instances/instances.service';
import { InstancePropagateService } from './instance-propagate.service';
import type { RuntimeService } from './runtime.service';

describe('InstancePropagateService', () => {
  let tempRoot: string;
  let srvSource: string;
  let srvStopped: string;
  let srvRunning: string;
  let srvInvalid: string;

  let configState: {
    sync_bans_across_instances: boolean;
    sync_admins_across_instances: boolean;
    sync_whitelist_across_instances: boolean;
  };
  let runtimeMock: {
    get: jest.Mock;
    rconExec: jest.Mock<Promise<string>, [string, string]>;
  };
  let instancesMock: {
    load: jest.Mock;
  };
  let service: InstancePropagateService;

  const makeValidFactorioDir = (dir: string): void => {
    mkdirSync(join(dir, 'data', 'base'), { recursive: true });
    writeFileSync(
      join(dir, 'data', 'base', 'info.json'),
      '{"name":"base"}',
      'utf-8',
    );
  };

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'fcc-propagate-'));
    srvSource = join(tempRoot, 'srv-source');
    srvStopped = join(tempRoot, 'srv-stopped');
    srvRunning = join(tempRoot, 'srv-running');
    srvInvalid = join(tempRoot, 'srv-invalid');

    makeValidFactorioDir(srvSource);
    makeValidFactorioDir(srvStopped);
    makeValidFactorioDir(srvRunning);
    mkdirSync(srvInvalid, { recursive: true });

    configState = {
      sync_bans_across_instances: true,
      sync_admins_across_instances: true,
      sync_whitelist_across_instances: true,
    };

    instancesMock = {
      load: jest.fn(() => ({
        items: [
          { id: 'source', serverPath: srvSource },
          { id: 'stopped', serverPath: srvStopped },
          { id: 'running', serverPath: srvRunning },
          { id: 'invalid', serverPath: srvInvalid },
        ],
      })),
    };

    runtimeMock = {
      get: jest.fn((id: string) => {
        if (id === 'running') {
          return { proc: { exitCode: null } };
        }
        return { proc: null };
      }),
      rconExec: jest
        .fn<Promise<string>, [string, string]>()
        .mockResolvedValue('ok'),
    };

    const configMock = {
      get webPanel() {
        return configState;
      },
    };

    service = new InstancePropagateService(
      instancesMock as unknown as InstancesService,
      runtimeMock as unknown as RuntimeService,
      configMock as unknown as FccConfigService,
    );
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('propagates server-banlist.json only to valid peer servers when enabled', () => {
    const bansJson = JSON.stringify([{ username: 'griefer', reason: 'spam' }]);
    writeFileSync(join(srvSource, 'server-banlist.json'), bansJson, 'utf-8');

    configState.sync_bans_across_instances = false;
    service.propagateBanList(srvSource);
    expect(existsSync(join(srvStopped, 'server-banlist.json'))).toBe(false);

    configState.sync_bans_across_instances = true;
    service.propagateBanList(srvSource);
    expect(
      JSON.parse(
        readFileSync(join(srvStopped, 'server-banlist.json'), 'utf-8'),
      ) as unknown,
    ).toEqual([{ username: 'griefer', reason: 'spam' }]);
    expect(
      JSON.parse(
        readFileSync(join(srvRunning, 'server-banlist.json'), 'utf-8'),
      ) as unknown,
    ).toEqual([{ username: 'griefer', reason: 'spam' }]);
    expect(existsSync(join(srvInvalid, 'server-banlist.json'))).toBe(false);
  });

  it('propagates server-whitelist.json (or empty list when source file absent) when enabled', () => {
    configState.sync_whitelist_across_instances = false;
    service.propagateWhitelist(srvSource);
    expect(existsSync(join(srvStopped, 'server-whitelist.json'))).toBe(false);

    configState.sync_whitelist_across_instances = true;
    service.propagateWhitelist(srvSource);
    expect(
      JSON.parse(
        readFileSync(join(srvStopped, 'server-whitelist.json'), 'utf-8'),
      ) as unknown,
    ).toEqual([]);

    writeFileSync(
      join(srvSource, 'server-whitelist.json'),
      JSON.stringify(['alice', 'bob']),
      'utf-8',
    );
    service.propagateWhitelist(srvSource);
    expect(
      JSON.parse(
        readFileSync(join(srvRunning, 'server-whitelist.json'), 'utf-8'),
      ) as unknown,
    ).toEqual(['alice', 'bob']);
    expect(existsSync(join(srvInvalid, 'server-whitelist.json'))).toBe(false);
  });

  it('writes adminlist file on stopped servers and sends RCON promote/demote on running servers', async () => {
    writeFileSync(
      join(srvRunning, 'server-adminlist.json'),
      JSON.stringify(['old_admin', 'kept_admin']),
      'utf-8',
    );

    configState.sync_admins_across_instances = false;
    await service.propagateAdminList('source', ['kept_admin', 'new_admin']);
    expect(runtimeMock.rconExec).not.toHaveBeenCalled();
    expect(existsSync(join(srvStopped, 'server-adminlist.json'))).toBe(false);

    configState.sync_admins_across_instances = true;
    await service.propagateAdminList('source', ['kept_admin', 'new_admin']);

    expect(
      JSON.parse(
        readFileSync(join(srvStopped, 'server-adminlist.json'), 'utf-8'),
      ) as unknown,
    ).toEqual(['kept_admin', 'new_admin']);
    expect(
      JSON.parse(
        readFileSync(join(srvRunning, 'server-adminlist.json'), 'utf-8'),
      ) as unknown,
    ).toEqual(['kept_admin', 'new_admin']);

    expect(runtimeMock.rconExec).toHaveBeenCalledTimes(2);
    expect(runtimeMock.rconExec).toHaveBeenCalledWith(
      'running',
      '/promote new_admin',
    );
    expect(runtimeMock.rconExec).toHaveBeenCalledWith(
      'running',
      '/demote old_admin',
    );
    expect(existsSync(join(srvInvalid, 'server-adminlist.json'))).toBe(false);
  });

  it('propagates additive promote delta without demoting existing admins on sibling servers', async () => {
    writeFileSync(
      join(srvRunning, 'server-adminlist.json'),
      JSON.stringify(['engineer']),
      'utf-8',
    );
    writeFileSync(
      join(srvStopped, 'server-adminlist.json'),
      JSON.stringify(['engineer']),
      'utf-8',
    );

    configState.sync_admins_across_instances = true;
    await service.propagateAdminDelta('source', ['Andy'], []);

    expect(runtimeMock.rconExec).toHaveBeenCalledTimes(1);
    expect(runtimeMock.rconExec).toHaveBeenCalledWith(
      'running',
      '/promote Andy',
    );
    expect(
      JSON.parse(
        readFileSync(join(srvRunning, 'server-adminlist.json'), 'utf-8'),
      ) as unknown,
    ).toEqual(['engineer', 'Andy']);
    expect(
      JSON.parse(
        readFileSync(join(srvStopped, 'server-adminlist.json'), 'utf-8'),
      ) as unknown,
    ).toEqual(['engineer', 'Andy']);

    runtimeMock.rconExec.mockClear();
    await service.propagateAdminDelta('source', [], ['engineer']);
    expect(runtimeMock.rconExec).toHaveBeenCalledTimes(1);
    expect(runtimeMock.rconExec).toHaveBeenCalledWith(
      'running',
      '/demote engineer',
    );
    expect(
      JSON.parse(
        readFileSync(join(srvRunning, 'server-adminlist.json'), 'utf-8'),
      ) as unknown,
    ).toEqual(['Andy']);
  });
});
