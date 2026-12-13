jest.mock('archiver', () => jest.fn());

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Request } from 'express';
import { AUTH_USER_KEY } from '../auth/auth.guard';
import type { SessionUser } from '../common/types';
import { ServerBackupController } from './server-backup.controller';
import type { ServerBackupService } from './server-backup.service';
import type { ServerBackupSchedulerService } from './server-backup-scheduler.service';

function mockReq(user: SessionUser): Request {
  return {
    [AUTH_USER_KEY]: user,
    headers: {},
  } as unknown as Request;
}

describe('ServerBackupController RBAC', () => {
  let backupsMock: {
    listRecords: jest.Mock;
    getCheckStates: jest.Mock;
    getRecordByIdOrThrow: jest.Mock;
    restoreBackup: jest.Mock;
    countInstanceBackups: jest.Mock;
    runInstanceBackup: jest.Mock;
    uploadBackup: jest.Mock;
  };
  let schedulerMock: {
    createPolicy: jest.Mock;
  };
  let controller: ServerBackupController;

  beforeEach(() => {
    backupsMock = {
      listRecords: jest.fn(() =>
        Promise.resolve({ items: [], totalVaultBytes: 0, pinnedCount: 0 }),
      ),
      getCheckStates: jest.fn(() => ({})),
      getRecordByIdOrThrow: jest.fn((id: string) =>
        Promise.resolve({
          id,
          sourceInstanceId: id === 'bkp-own' ? 'srv-1' : 'srv-other',
          sourceServerName: 'Server',
        }),
      ),
      restoreBackup: jest.fn(() =>
        Promise.resolve({
          ok: true,
          targetInstanceId: 'srv-2',
          targetServerName: 'Server 2',
          restoredSections: ['save'],
          restoredSaveName: 'world.zip',
          downloadedMods: [],
          restarted: false,
        }),
      ),
      countInstanceBackups: jest.fn(() =>
        Promise.resolve({ count: 3, totalBytes: 1024 }),
      ),
      runInstanceBackup: jest.fn((opts: { instanceId: string }) =>
        Promise.resolve({ ok: true, instanceId: opts.instanceId }),
      ),
      uploadBackup: jest.fn(() =>
        Promise.resolve({ id: 'bkp-uploaded', sourceInstanceId: 'srv-1' }),
      ),
    };
    schedulerMock = {
      createPolicy: jest.fn(),
    };

    controller = new ServerBackupController(
      backupsMock as unknown as ServerBackupService,
      schedulerMock as unknown as ServerBackupSchedulerService,
    );
  });

  it('rejects moderators without maintenance tab permission', async () => {
    const req = mockReq({
      username: 'mod1',
      role: 'moderator',
      tabs: ['players', 'history'],
      instance_ids: ['srv-1'],
    });

    await expect(controller.list(req)).rejects.toThrow(ForbiddenException);
  });

  it('scopes server_engineer with maintenance tab strictly to allowed instances', async () => {
    const engReq = mockReq({
      username: 'eng1',
      role: 'server_engineer',
      tabs: ['control', 'maintenance'],
      instance_ids: ['srv-1', 'srv-2'],
    });

    await controller.list(engReq);
    expect(backupsMock.listRecords).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedInstanceIds: ['srv-1', 'srv-2'],
      }),
    );

    // Allowed restore between srv-1 and srv-2
    await expect(
      controller.restore(engReq, 'bkp-own', {
        targetInstanceId: 'srv-2',
        restoreSave: true,
      }),
    ).resolves.toMatchObject({ ok: true });

    // Forbidden restore into srv-forbidden
    await expect(
      controller.restore(engReq, 'bkp-own', {
        targetInstanceId: 'srv-forbidden',
        restoreSave: true,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Forbidden reading/restoring backup from srv-other
    await expect(
      controller.restore(engReq, 'bkp-foreign', {
        targetInstanceId: 'srv-1',
        restoreSave: true,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces instance access and input validation on instanceStats and runManual', async () => {
    const engReq = mockReq({
      username: 'eng1',
      role: 'server_engineer',
      tabs: ['maintenance'],
      instance_ids: ['srv-1'],
    });

    await expect(controller.instanceStats(engReq, 'srv-1')).resolves.toEqual({
      ok: true,
      count: 3,
      totalBytes: 1024,
    });
    await expect(controller.instanceStats(engReq, 'srv-other')).rejects.toThrow(
      ForbiddenException,
    );

    await expect(controller.runManual(engReq, {})).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      controller.runManual(engReq, { instanceIds: ['srv-1', 'srv-other'] }),
    ).rejects.toThrow(ForbiddenException);

    const runRes = await controller.runManual(engReq, {
      instanceId: 'srv-1',
      modBackupMode: 'full_folder',
      skipIfUnchanged: true,
    });
    expect(runRes).toEqual({
      ok: true,
      results: [{ ok: true, instanceId: 'srv-1' }],
    });
    expect(backupsMock.runInstanceBackup).toHaveBeenCalledWith(
      expect.objectContaining({
        instanceId: 'srv-1',
        modBackupMode: 'full_folder',
        skipIfUnchanged: true,
        force: false,
        actor: 'User: eng1',
      }),
    );
  });

  it('validates upload target, enforces RBAC, and always cleans up temporary uploaded files', async () => {
    const engReq = mockReq({
      username: 'eng1',
      role: 'server_engineer',
      tabs: ['maintenance'],
      instance_ids: ['srv-1'],
    });
    const tempDir = mkdtempSync(join(tmpdir(), 'fcc-bkp-upload-'));

    try {
      const tmpMissingId = join(tempDir, 'a.zip');
      writeFileSync(tmpMissingId, 'zipdata');
      await expect(
        controller.upload(
          engReq,
          [{ path: tmpMissingId, originalname: 'a.zip', size: 7 }],
          {},
        ),
      ).rejects.toThrow(BadRequestException);
      expect(existsSync(tmpMissingId)).toBe(false);

      const tmpForbidden = join(tempDir, 'b.zip');
      writeFileSync(tmpForbidden, 'zipdata');
      await expect(
        controller.upload(
          engReq,
          [{ path: tmpForbidden, originalname: 'b.zip', size: 7 }],
          { instanceId: 'srv-other' },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(existsSync(tmpForbidden)).toBe(false);

      const tmpAllowed = join(tempDir, 'c.zip');
      writeFileSync(tmpAllowed, 'zipdata');
      const res = await controller.upload(
        engReq,
        [{ path: tmpAllowed, originalname: 'world.zip', size: 7 }],
        { instanceId: 'srv-1', pinned: '1', customLabel: 'Pre-update' },
      );
      expect(res).toEqual({
        ok: true,
        record: { id: 'bkp-uploaded', sourceInstanceId: 'srv-1' },
      });
      expect(backupsMock.uploadBackup).toHaveBeenCalledWith(
        expect.objectContaining({
          instanceId: 'srv-1',
          pinned: true,
          customLabel: 'Pre-update',
          actor: 'User: eng1',
        }),
      );
      expect(existsSync(tmpAllowed)).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
