import type { Request, Response } from 'express';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { SystemController } from './system.controller';
import { ApiBridgeService } from '../api-bridge.service';
import { LocaleService } from '../../locale/locale.service';
import { FccConfigService } from '../../config/fcc-config.service';
import { UsersService } from '../../auth/users.service';
import { SessionService } from '../../auth/session.service';
import { InstancesService } from '../../instances/instances.service';
import { AuthGuard, AUTH_USER_KEY } from '../../auth/auth.guard';
import { SessionUser } from '../../common/types';

describe('SystemController', () => {
  let controller: SystemController;
  let mockBridge: {
    submit: jest.Mock<
      Promise<Record<string, unknown>>,
      [string, Record<string, unknown>?, string?]
    >;
    webActor: jest.Mock<string, [{ username?: string }?]>;
  };
  let mockLocale: {
    getLocale: jest.Mock;
    listAvailableLanguages: jest.Mock;
  };
  let mockConfig: {
    sharedTheme: string;
    langCode: string;
    webPanel: {
      web_disable_effects?: boolean;
      toast_duration_sec?: number;
      public_page_enabled?: boolean;
      public_page_route?: string;
      public_page_title?: string;
      public_page_subtitle?: string;
      public_page_theme?: string;
      public_page_hide_title?: boolean;
      public_page_hide_subtitle?: boolean;
      public_page_allow_mod_downloads?: boolean;
      public_page_show_players?: boolean;
      public_page_contact_link?: string;
      public_url?: string;
      public_host?: string;
      public_port?: string;
      listen_host?: string;
      listen_port?: number;
      tls_enabled?: boolean;
      api_token?: string;
    };
  };
  let mockUsers: {
    hasAnyUser: jest.Mock;
  };
  let mockInstances: {
    getById: jest.Mock;
    withInstance: jest.Mock;
    load: jest.Mock;
  };
  let mockSessions: {
    resolve: jest.Mock;
  };

  const createMockReq = (
    username = 'alice',
    headers: Record<string, string> = { 'x-fcc-ui-lang': 'en' },
    ip = '127.0.0.1',
  ): Request =>
    ({
      [AUTH_USER_KEY]: {
        username,
        role: 'administrator',
        tabs: ['instances'],
        instance_ids: ['*'],
        enabled: true,
      } as SessionUser,
      headers,
      ip,
      socket: { remoteAddress: ip },
    }) as unknown as Request;

  beforeEach(() => {
    mockBridge = {
      submit: jest
        .fn<
          Promise<Record<string, unknown>>,
          [string, Record<string, unknown>?, string?]
        >()
        .mockResolvedValue({ ok: true }),
      webActor: jest
        .fn<string, [{ username?: string }?]>()
        .mockImplementation((u?: { username?: string }) => u?.username || ''),
    };

    mockLocale = {
      getLocale: jest.fn().mockReturnValue({ lang: 'en', strings: {} }),
      listAvailableLanguages: jest.fn().mockReturnValue(['en', 'ru']),
    };

    mockConfig = {
      sharedTheme: 'dark',
      langCode: 'en',
      webPanel: {
        web_disable_effects: false,
        toast_duration_sec: 5,
        public_page_enabled: true,
        public_page_route: '/public',
        public_page_title: 'Factorio Public Servers',
        public_page_subtitle: 'Welcome',
        public_page_theme: 'dark',
        public_page_hide_title: false,
        public_page_hide_subtitle: false,
        public_page_allow_mod_downloads: true,
        public_page_show_players: true,
        public_page_contact_link: 'https://example.com',
        public_url: '',
        public_host: '1.2.3.4',
        public_port: '443',
        listen_host: '127.0.0.1',
        listen_port: 8080,
        tls_enabled: false,
        api_token: 'secret-api-token',
      },
    };

    mockUsers = {
      hasAnyUser: jest.fn().mockResolvedValue(true),
    };

    mockInstances = {
      getById: jest.fn(),
      withInstance: jest
        .fn()
        .mockImplementation((_id, fn: () => unknown) => fn()),
      load: jest.fn().mockReturnValue({
        version: 2,
        selectedId: 'srv-1',
        items: [
          {
            id: 'srv-1',
            name: 'Secret Server Name',
            serverPath: '/secret/path',
            autostartServer: true,
            collectGameMetrics: true,
          },
          {
            id: 'srv-2',
            name: 'Other Server',
            serverPath: '/other/path',
            experimentalUpdates: true,
          },
        ],
      }),
    };

    mockSessions = {
      resolve: jest.fn().mockResolvedValue(null),
    };

    controller = new SystemController(
      mockBridge as unknown as ApiBridgeService,
      mockLocale as unknown as LocaleService,
      mockConfig as unknown as FccConfigService,
      mockUsers as unknown as UsersService,
      mockInstances as unknown as InstancesService,
      mockSessions as unknown as SessionService,
    );
  });

  describe('health and bootstrap', () => {
    it('health returns only ok and version for unauthenticated requests', async () => {
      const res = await controller.health();
      expect(res).toEqual({
        ok: true,
        version: expect.any(String) as string,
      });
      expect('host_os' in res).toBe(false);
      expect('host_ips' in res).toBe(false);
      expect('docker_volumes' in res).toBe(false);
      expect('node_version' in res).toBe(false);
    });

    it('health hides runtime details when bearer token is invalid or user is disabled', async () => {
      const invalidRes = await controller.health(
        createMockReq('alice', { authorization: 'Bearer bad-token' }),
      );
      expect('host_ips' in invalidRes).toBe(false);

      mockSessions.resolve.mockResolvedValueOnce({
        username: 'disabled-user',
        role: 'administrator',
        tabs: ['control'],
        instance_ids: ['*'],
        enabled: false,
      } satisfies SessionUser);

      const disabledRes = await controller.health(
        createMockReq('disabled-user', { authorization: 'Bearer sess-tok' }),
      );
      expect('host_ips' in disabledRes).toBe(false);
    });

    it('health returns full platform and runtime payload for active session or api_token', async () => {
      mockSessions.resolve.mockResolvedValueOnce({
        username: 'alice',
        role: 'administrator',
        tabs: ['control'],
        instance_ids: ['*'],
        enabled: true,
      } satisfies SessionUser);

      const sessionRes = (await controller.health(
        createMockReq('alice', { authorization: 'Bearer valid-session' }),
      )) as Record<string, unknown>;
      expect(sessionRes.ok).toBe(true);
      expect(typeof sessionRes.version).toBe('string');
      expect(typeof sessionRes.host_os).toBe('string');
      expect(Array.isArray(sessionRes.host_ips)).toBe(true);
      expect(typeof sessionRes.uptime).toBe('number');
      expect(typeof sessionRes.node_version).toBe('string');
      const diag = sessionRes.diagnostics as {
        role: string;
        servers: { index: number; flags: string[] }[];
      };
      expect(diag.role).toBe('administrator');
      expect(diag.servers).toHaveLength(2);
      expect(JSON.stringify(diag)).not.toContain('Secret Server Name');
      expect(JSON.stringify(diag)).not.toContain('/secret/path');

      mockSessions.resolve.mockResolvedValueOnce({
        username: 'scoped-mod',
        role: 'moderator',
        tabs: ['control'],
        instance_ids: ['srv-2'],
        enabled: true,
      } satisfies SessionUser);

      const scopedRes = (await controller.health(
        createMockReq('scoped-mod', { authorization: 'Bearer mod-session' }),
      )) as {
        diagnostics: { role: string; servers: { flags: string[] }[] };
      };
      expect(scopedRes.diagnostics.role).toBe('moderator');
      expect(scopedRes.diagnostics.servers).toHaveLength(1);
      expect(scopedRes.diagnostics.servers[0].flags).toContain('experimental');

      const tokenRes = (await controller.health(
        createMockReq('api', { authorization: 'Bearer secret-api-token' }),
      )) as Record<string, unknown>;
      expect(tokenRes.ok).toBe(true);
      expect(Array.isArray(tokenRes.host_ips)).toBe(true);
      expect(typeof tokenRes.node_version).toBe('string');
    });

    it('hostIps returns host_ips list', () => {
      const res = controller.hostIps();
      expect(res.ok).toBe(true);
      expect(Array.isArray(res.host_ips)).toBe(true);
    });

    it('enforces AuthGuard on hostIps', () => {
      const hostIpsFn =
        (Object.getOwnPropertyDescriptor(SystemController.prototype, 'hostIps')
          ?.value as object) || {};
      const guards =
        (Reflect.getMetadata('__guards__', hostIpsFn) as unknown[]) || [];
      expect(guards).toContain(AuthGuard);
    });

    it('localeBootstrap returns bootstrap configuration', async () => {
      const res = await controller.localeBootstrap('ru');
      expect(res.ok).toBe(true);
      expect(res.lang).toBe('en');
      expect(res.needs_setup).toBe(false);
      expect(mockLocale.getLocale).toHaveBeenCalledWith('ru');
    });

    it('getLocale returns locale strings', () => {
      const res = controller.getLocale('en');
      expect(res).toEqual({ lang: 'en', strings: {} });
    });

    it('status dispatches status command', async () => {
      await controller.status();
      expect(mockBridge.submit).toHaveBeenCalledWith('status');
    });
  });

  describe('public servers and mod downloads', () => {
    it('publicServers throws ForbiddenException when public page is disabled', async () => {
      mockConfig.webPanel.public_page_enabled = false;
      await expect(controller.publicServers('en')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('publicServers returns filtered public instances', async () => {
      mockBridge.submit.mockResolvedValueOnce({
        ok: true,
        items: [
          { id: 'inst-1', isPublic: true, name: 'Public Server 1' },
          { id: 'inst-2', isPublic: false, name: 'Private Server' },
        ],
      });

      const res = await controller.publicServers('en');
      expect(res.ok).toBe(true);
      expect(res.items).toHaveLength(1);
      expect(res.items[0].id).toBe('inst-1');
    });

    it('downloadInstanceModsPublic throws ForbiddenException when public downloads disabled', async () => {
      mockConfig.webPanel.public_page_allow_mod_downloads = false;
      const req = createMockReq('alice');
      const res = {} as Response;
      await expect(
        controller.downloadInstanceModsPublic('inst-1', res, req),
      ).rejects.toThrow(ForbiddenException);
    });

    it('downloadInstanceModsPublic throws NotFoundException when server not public', async () => {
      mockInstances.getById.mockReturnValue(null);
      const req = createMockReq('alice');
      const res = {} as Response;
      await expect(
        controller.downloadInstanceModsPublic('inst-1', res, req),
      ).rejects.toThrow(NotFoundException);
    });

    it('enforces rate limit of 3 requests per 15 minutes', async () => {
      mockInstances.getById.mockReturnValue({ isPublic: true });
      mockInstances.withInstance.mockResolvedValue({ path: '' });
      const req = createMockReq('alice', {}, '192.168.1.100');
      const res = {} as Response;

      // 3 requests should succeed up to the archive check (NotFoundException since path is empty)
      for (let i = 0; i < 3; i++) {
        await expect(
          controller.downloadInstanceModsPublic('inst-1', res, req),
        ).rejects.toThrow(NotFoundException);
      }

      // 4th request must be rejected with rate limit ForbiddenException
      await expect(
        controller.downloadInstanceModsPublic('inst-1', res, req),
      ).rejects.toThrow(
        new ForbiddenException(
          'Rate limit exceeded. Please try again in 15 minutes.',
        ),
      );
    });

    it('purges expired rate limit entries and deletes empty IP records', async () => {
      const internal = controller as unknown as {
        downloadRateLimits: Map<string, number[]>;
      };
      const staleTime = Date.now() - 16 * 60 * 1000;
      internal.downloadRateLimits.set('stale-ip', [staleTime]);
      internal.downloadRateLimits.set('mixed-ip', [staleTime, Date.now()]);

      mockInstances.getById.mockReturnValue(null);
      const req = createMockReq('alice', {}, 'new-ip');
      const res = {} as Response;

      // Invoking endpoint triggers prune
      await expect(
        controller.downloadInstanceModsPublic('inst-1', res, req),
      ).rejects.toThrow(NotFoundException);

      expect(internal.downloadRateLimits.has('stale-ip')).toBe(false);
      expect(internal.downloadRateLimits.get('mixed-ip')?.length).toBe(1);
    });
  });

  describe('server settings and chat', () => {
    it('serverSettings and serverSettingsWrite dispatch settings commands', async () => {
      await controller.serverSettings();
      expect(mockBridge.submit).toHaveBeenCalledWith('read_server_settings');

      const req = createMockReq('alice');
      await controller.serverSettingsWrite({ name: 'my-server' }, req);
      expect(mockBridge.submit).toHaveBeenCalledWith('write_server_settings', {
        data: { name: 'my-server' },
        actor: 'alice',
      });
    });

    it('chatSend validates empty message and dispatches', async () => {
      expect(() => controller.chatSend({ message: '   ' })).toThrow(
        BadRequestException,
      );

      await controller.chatSend({ message: 'Hello server' });
      expect(mockBridge.submit).toHaveBeenCalledWith('chat_send_text', {
        message: 'Hello server',
      });
    });

    it('chatLog dispatches chat_log_tail with parsed tail', async () => {
      await controller.chatLog('100');
      expect(mockBridge.submit).toHaveBeenCalledWith('chat_log_tail', {
        tail: 100,
      });
    });
  });

  describe('commands catalog', () => {
    it('commandsCatalog and commandsPut dispatch catalog operations with ui_lang', async () => {
      const req = createMockReq('alice', { 'x-fcc-ui-lang': 'ru' });

      await controller.commandsCatalog(req);
      expect(mockBridge.submit).toHaveBeenCalledWith('read_commands_catalog', {
        ui_lang: 'ru',
      });

      await controller.commandsPut({ commands: [] }, req);
      expect(mockBridge.submit).toHaveBeenCalledWith('write_commands_catalog', {
        data: { commands: [] },
        ui_lang: 'ru',
        web_actor: 'alice',
      });
    });
  });

  describe('factorio update endpoints', () => {
    it('factorioCheck and factorioCheckAll dispatch checks', async () => {
      await controller.factorioCheck();
      expect(mockBridge.submit).toHaveBeenCalledWith('factorio_update_check');

      await controller.factorioCheckAll();
      expect(mockBridge.submit).toHaveBeenCalledWith(
        'factorio_update_check_all',
      );
    });

    it('factorioReleases dispatches factorio_releases', async () => {
      await controller.factorioReleases();
      expect(mockBridge.submit).toHaveBeenCalledWith('factorio_releases');
    });

    it('factorioUpdate dispatches factorio_update with actor', async () => {
      const req = createMockReq('alice');
      await controller.factorioUpdate({ target_version: '2.0.25' }, req);
      expect(mockBridge.submit).toHaveBeenCalledWith('factorio_update', {
        target_version: '2.0.25',
        actor: 'alice',
      });
    });

    it('factorioUpdateStatus and factorioUpdateStop dispatch controls', async () => {
      await controller.factorioUpdateStatus();
      expect(mockBridge.submit).toHaveBeenCalledWith('factorio_update_status');

      await controller.factorioUpdateStop();
      expect(mockBridge.submit).toHaveBeenCalledWith('factorio_update_stop');
    });
  });

  describe('proxyDiagnostics', () => {
    const prevTrustProxy = process.env.TRUST_PROXY;

    afterEach(() => {
      if (prevTrustProxy === undefined) {
        delete process.env.TRUST_PROXY;
      } else {
        process.env.TRUST_PROXY = prevTrustProxy;
      }
    });

    it('reports resolved client IP, proxy headers, and HTTPS state behind a trusted loopback proxy', () => {
      delete process.env.TRUST_PROXY;
      const req = createMockReq(
        'alice',
        {
          host: 'panel.example.com',
          'x-forwarded-host': 'panel.example.com',
          'x-forwarded-proto': 'https',
          'x-forwarded-for': '203.0.113.42, 127.0.0.1',
          'x-real-ip': '203.0.113.42',
        },
        '::ffff:127.0.0.1',
      );

      const res = controller.proxyDiagnostics(req);

      expect(res.ok).toBe(true);
      expect(res.directIp).toBe('127.0.0.1');
      expect(res.resolvedClientIp).toBe('203.0.113.42');
      expect(res.trustProxyMode).toBe('auto');
      expect(res.directIpIsPrivateOrLoopback).toBe(true);
      expect(res.proxyTrusted).toBe(true);
      expect(res.isSecure).toBe(true);
      expect(res.proxyHeadersPresent).toBe(true);
      expect(res.headers).toMatchObject({
        host: 'panel.example.com',
        xForwardedHost: 'panel.example.com',
        xForwardedProto: 'https',
        xForwardedFor: '203.0.113.42, 127.0.0.1',
        xRealIp: '203.0.113.42',
      });
      expect(res.warnings).toEqual([]);
    });

    it('emits warnings when proxy headers are ignored, proto is not https, public host is empty, or bind is 0.0.0.0', () => {
      process.env.TRUST_PROXY = 'false';
      mockConfig.webPanel.public_host = '';
      mockConfig.webPanel.listen_host = '0.0.0.0';
      const req = createMockReq(
        'alice',
        {
          host: 'panel.example.com',
          'x-forwarded-proto': 'http',
          'x-forwarded-for': '198.51.100.7',
        },
        '127.0.0.1',
      );

      const res = controller.proxyDiagnostics(req);

      expect(res.proxyTrusted).toBe(false);
      expect(res.resolvedClientIp).toBe('127.0.0.1');
      expect(res.isSecure).toBe(false);
      expect(res.warnings).toContain('proxy_headers_ignored');
      expect(res.warnings).toContain('https_proto_missing');
      expect(res.warnings).toContain('public_host_unset');
    });

    it('uses PUBLIC_URL for effectivePublicUrl and clears public_host_unset warning', () => {
      delete process.env.TRUST_PROXY;
      mockConfig.webPanel.public_url = 'https://factorio.raiden.company';
      mockConfig.webPanel.public_host = '';
      mockConfig.webPanel.public_port = '';
      const req = createMockReq(
        'alice',
        {
          host: 'factorio.raiden.company',
          'x-forwarded-proto': 'https',
          'x-forwarded-for': '203.0.113.10',
        },
        '127.0.0.1',
      );

      const res = controller.proxyDiagnostics(req);

      expect(res.publicUrl).toBe('https://factorio.raiden.company');
      expect(res.effectivePublicUrl).toBe('https://factorio.raiden.company/');
      expect(res.warnings).not.toContain('public_host_unset');
    });
  });
});
