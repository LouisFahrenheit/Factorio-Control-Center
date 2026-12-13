import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import { GlobalChatController } from './global-chat.controller';
import { AUTH_USER_KEY } from '../../auth/auth.guard';
import type { SessionUser } from '../../common/types';
import type {
  AuditLogService,
  AuditRecordOptions,
} from '../../maintenance/audit-log.service';
import type { GlobalChatService } from '../../ops/global-chat/global-chat.service';

describe('GlobalChatController', () => {
  let controller: GlobalChatController;
  let globalChatMock: {
    getConfig: jest.Mock;
    getStatuses: jest.Mock;
    saveConfig: jest.Mock;
    handshakeAllRunning: jest.Mock;
    installModOnInstances: jest.Mock;
    getFeed: jest.Mock;
    clearFeed: jest.Mock;
    sendFromPanel: jest.Mock;
    sendBroadcast: jest.Mock;
  };
  let auditMock: {
    record: jest.Mock<void, [AuditRecordOptions]>;
  };

  const makeReq = (username?: string): Request => {
    if (!username) return {} as Request;
    return {
      [AUTH_USER_KEY]: {
        username,
        role: 'administrator',
        tabs: ['*'],
        instance_ids: ['*'],
        enabled: true,
      } satisfies SessionUser,
    } as unknown as Request;
  };

  beforeEach(() => {
    globalChatMock = {
      getConfig: jest.fn(() => ({
        enabled: true,
        allowPm: false,
        channels: [{ id: 'main', name: 'Main' }],
        broadcasts: [],
      })),
      getStatuses: jest.fn(() => ({ srv1: { connected: true } })),
      saveConfig: jest.fn(() =>
        Promise.resolve({
          enabled: true,
          allowPm: true,
          channels: [{ id: 'main', name: 'Main' }],
          broadcasts: [{ id: 'b1' }],
        }),
      ),
      handshakeAllRunning: jest.fn(() =>
        Promise.resolve({ srv1: { connected: true } }),
      ),
      installModOnInstances: jest.fn(),
      getFeed: jest.fn(() => [{ id: 'm1', text: 'hello' }]),
      clearFeed: jest.fn(),
      sendFromPanel: jest.fn(),
      sendBroadcast: jest.fn(),
    };
    auditMock = {
      record: jest.fn<void, [AuditRecordOptions]>(),
    };

    controller = new GlobalChatController(
      globalChatMock as unknown as GlobalChatService,
      auditMock as unknown as AuditLogService,
    );
  });

  it('reads and saves config while recording audit event', async () => {
    const readRes = controller.getConfig();
    expect(readRes).toEqual({
      ok: true,
      config: expect.objectContaining({ enabled: true }) as unknown,
      statuses: { srv1: { connected: true } },
    });

    const saveRes = await controller.saveConfig(makeReq('alice'), {
      enabled: true,
    });
    expect(saveRes.ok).toBe(true);
    expect(globalChatMock.saveConfig).toHaveBeenCalledWith({ enabled: true });
    expect(auditMock.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event_kind: 'global_chat_config',
        actor: 'alice',
        trigger: 'manual',
        success: true,
      }),
    );
  });

  it('runs handshake and manages chat feed with trimmed channel filter', async () => {
    const hs = await controller.handshakeAll();
    expect(hs).toEqual({
      ok: true,
      statuses: { srv1: { connected: true } },
    });

    controller.getFeed('  main  ');
    expect(globalChatMock.getFeed).toHaveBeenCalledWith('main');

    controller.getFeed('   ');
    expect(globalChatMock.getFeed).toHaveBeenCalledWith(undefined);

    const cleared = controller.clearFeed(makeReq());
    expect(cleared).toEqual({ ok: true });
    expect(globalChatMock.clearFeed).toHaveBeenCalled();
    expect(auditMock.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event_kind: 'global_chat_feed_clear',
        actor: 'Admin',
        success: true,
      }),
    );
  });

  it('validates installMod payload and records per-instance or failure audits', async () => {
    await expect(controller.installMod(makeReq('alice'), null)).rejects.toThrow(
      BadRequestException,
    );
    await expect(controller.installMod(makeReq('alice'), [])).rejects.toThrow(
      BadRequestException,
    );

    globalChatMock.installModOnInstances.mockResolvedValueOnce({
      ok: false,
      error: 'portal_unreachable',
    });
    await expect(
      controller.installMod(makeReq('alice'), {
        instanceIds: ['srv1'],
        restartRunning: true,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(auditMock.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event_kind: 'global_chat_mod_install',
        success: false,
        error: 'portal_unreachable',
      }),
    );

    auditMock.record.mockClear();
    globalChatMock.installModOnInstances.mockResolvedValueOnce({
      ok: true,
      results: [
        {
          instanceId: 'srv1',
          instanceName: 'Alpha',
          ok: true,
          version: '1.2.0',
          restarted: true,
        },
        {
          instanceId: 'srv2',
          instanceName: 'Beta',
          ok: false,
          error: 'disk_full',
          restarted: false,
        },
      ],
    });

    const res = await controller.installMod(makeReq('alice'), {
      instanceIds: ['srv1', 'srv2'],
      restartRunning: 1,
    });
    expect(res.ok).toBe(true);
    expect(globalChatMock.installModOnInstances).toHaveBeenLastCalledWith(
      ['srv1', 'srv2'],
      true,
    );
    expect(auditMock.record).toHaveBeenCalledTimes(2);
    expect(auditMock.record).toHaveBeenCalledWith(
      expect.objectContaining({
        instance_id: 'srv1',
        success: true,
      }),
    );
    expect(auditMock.record).toHaveBeenCalledWith(
      expect.objectContaining({
        instance_id: 'srv2',
        success: false,
        error: 'disk_full',
      }),
    );
  });

  it('sends panel message, truncates long audit snippets, and throws on service error', async () => {
    await expect(
      controller.sendFromPanel(makeReq('alice'), 'bad'),
    ).rejects.toThrow(BadRequestException);

    const longText = 'x'.repeat(140);
    globalChatMock.sendFromPanel.mockResolvedValueOnce({
      ok: true,
      entry: { channelName: 'General' },
    });

    const okRes = await controller.sendFromPanel(makeReq('alice'), {
      channelId: 'main',
      message: longText,
    });
    expect(okRes.ok).toBe(true);
    expect(globalChatMock.sendFromPanel).toHaveBeenCalledWith(
      'main',
      longText,
      'alice',
    );
    const recorded = auditMock.record.mock.calls[0]?.[0];
    expect(recorded?.event_kind).toBe('global_chat_message');
    expect(String(recorded?.detail?.message)).toContain(`${'x'.repeat(120)}…`);

    globalChatMock.sendFromPanel.mockResolvedValueOnce({
      ok: false,
      error: 'chat_disabled',
    });
    await expect(
      controller.sendFromPanel(makeReq('alice'), {
        channelId: 'main',
        message: 'hi',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('broadcasts announcements, handles fallback audit title, and throws on failure', async () => {
    await expect(
      controller.sendBroadcast(makeReq('alice'), []),
    ).rejects.toThrow(BadRequestException);

    globalChatMock.sendBroadcast.mockResolvedValueOnce({
      ok: true,
      deliveredCount: 2,
    });
    const okRes = await controller.sendBroadcast(makeReq('alice'), {
      title: '   ',
      message: 'Server reboot in 5m',
      level: 'warning',
      textColor: '#FFD166',
    });
    expect(okRes).toEqual({ ok: true, deliveredCount: 2 });
    expect(globalChatMock.sendBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({
        textColor: '#FFD166',
      }),
    );
    expect(auditMock.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event_kind: 'global_chat_broadcast',
        success: true,
        detail: {
          message: 'Announcement "Server reboot in 5m" sent to 2 server(s)',
          target: 'all',
        },
      }),
    );

    globalChatMock.sendBroadcast.mockResolvedValueOnce({
      ok: false,
      deliveredCount: 0,
      error: 'no_targets',
    });
    await expect(
      controller.sendBroadcast(makeReq('alice'), {
        title: 'Alert',
        message: 'Body',
        target: 'srv1',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
