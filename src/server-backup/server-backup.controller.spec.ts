jest.mock('archiver', () => jest.fn());

import { ForbiddenException } from '@nestjs/common';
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
});
