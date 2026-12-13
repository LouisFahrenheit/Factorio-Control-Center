import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  GlobalChatService,
  sanitizeHexColor,
  sanitizePlainText,
  sanitizeServerTag,
} from './global-chat.service';
import type { Repository } from 'typeorm';
import type { SystemPreference } from '../../config/system-preference.entity';
import type { InstancesService } from '../../instances/instances.service';
import type { RuntimeService } from '../runtime.service';
import type { FccConfigService } from '../../config/fcc-config.service';
import type { ModPortalService } from '../mod-portal/mod-portal.service';
import type { ModPlanService } from '../mods/mod-plan.service';

describe('GlobalChatService', () => {
  let tmpDir: string;
  let service: GlobalChatService;
  let instances: InstancesService;
  let runtime: RuntimeService;
  let sysPrefs: Repository<SystemPreference>;
  let prefsStore: Map<string, string>;
  let rconCalls: Array<{ id: string; cmd: string }>;
  let runningSet: Set<string>;
  let onlineByInstance: Record<string, string[]>;
  let handshakeTokenByInstance: Record<string, string>;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'fcc-gc-test-'));
    rconCalls = [];
    runningSet = new Set(['inst_a', 'inst_b', 'inst_c']);
    onlineByInstance = {
      inst_a: ['Vasya'],
      inst_b: ['Petya'],
      inst_c: ['Masha'],
    };
    handshakeTokenByInstance = {};
    prefsStore = new Map();

    sysPrefs = {
      findOneBy: jest.fn(({ key }: { key: string }) => {
        const val = prefsStore.get(key);
        return Promise.resolve(
          val !== undefined ? ({ key, value: val } as SystemPreference) : null,
        );
      }),
      upsert: jest.fn((entity: { key: string; value: string | null }) => {
        prefsStore.set(entity.key, entity.value ?? '');
        return Promise.resolve();
      }),
    } as unknown as Repository<SystemPreference>;

    const srvA = join(tmpDir, 'srv_a');
    const srvB = join(tmpDir, 'srv_b');
    const srvC = join(tmpDir, 'srv_c');

    const instanceList = [
      { id: 'inst_a', name: 'Space Age', serverPath: srvA },
      { id: 'inst_b', name: 'Krastorio', serverPath: srvB },
      { id: 'inst_c', name: 'Private', serverPath: srvC },
    ];

    instances = {
      list: () => ({
        ok: true,
        version: 1,
        selectedId: 'inst_a',
        items: instanceList,
      }),
      getById: (id: string) => instanceList.find((x) => x.id === id) ?? null,
    } as unknown as InstancesService;

    runtime = {
      setGlobalChatHooks: jest.fn(),
      isRunning: (id: string) => runningSet.has(id),
      getOnlinePlayersSnapshot: () => onlineByInstance,
      rconExec: jest.fn((id: string, cmd: string) => {
        rconCalls.push({ id, cmd });
        if (cmd.startsWith('/fcc-gc-init ')) {
          handshakeTokenByInstance[id] = cmd.slice('/fcc-gc-init '.length);
          return Promise.resolve({
            ok: true,
            output: 'fcc-global-chat:ok:1.0.0',
          });
        }
        return Promise.resolve({ ok: true, output: '' });
      }),
    } as unknown as RuntimeService;

    service = new GlobalChatService(instances, runtime, sysPrefs);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function decodeDeliveries(): Array<{
    id: string;
    payload: Record<string, unknown>;
  }> {
    return rconCalls
      .filter((c) => c.cmd.startsWith('/fcc-gc-deliver '))
      .map((c) => {
        const b64 = c.cmd.slice('/fcc-gc-deliver '.length);
        const decoded = Buffer.from(b64, 'base64').toString('utf-8');
        return {
          id: c.id,
          payload: JSON.parse(decoded) as Record<string, unknown>,
        };
      });
  }

  describe('sanitizers', () => {
    it('strips all rich-text tags, nested tags, and control chars', () => {
      const dirty =
        'Hello [color=red][font=default-bold]ADMIN[/font][/color] [[item=iron-plate]]\r\n/ban all';
      expect(sanitizePlainText(dirty, 300)).toBe('Hello ADMIN /ban all');
    });

    it('truncates long messages and validates hex colors', () => {
      expect(sanitizePlainText('a'.repeat(400), 100)).toHaveLength(100);
      expect(sanitizeServerTag('[SpaceAgeLong]')).toBe('');
      expect(sanitizeServerTag('SpaceAgeLong')).toBe('SpaceAge');
      expect(sanitizeHexColor('#ff9f43', '#000000')).toBe('#FF9F43');
      expect(sanitizeHexColor('red', '#FF9F43')).toBe('#FF9F43');
    });
  });

  describe('config normalization & database persistence', () => {
    it('enforces 1 server <= 1 channel rule and reloads saved config and broadcasts from SystemPreference', async () => {
      const saved = await service.saveConfig({
        enabled: true,
        allowPm: true,
        channels: [
          {
            id: 'ch_1',
            name: 'Main',
            enabled: true,
            chatColor: '#ff9f43',
            instanceIds: ['inst_a', 'inst_b'],
          },
          {
            id: 'ch_2',
            name: 'Second',
            enabled: true,
            chatColor: '#38bdf8',
            instanceIds: ['inst_b', 'inst_c'],
          },
        ],
        serverMeta: {
          inst_a: { tag: 'SA', color: '#38bdf8' },
        },
        broadcasts: [
          {
            id: 'bc_saved',
            title: 'Notice',
            message: 'Persisted in DB',
            level: 'info',
            ttlSec: 20,
            target: 'all',
            showBanner: true,
            sendChat: true,
            autoRepeat: false,
            intervalMinutes: 60,
            skipWhenNoPlayers: true,
            lastAutoSentAt: 0,
          },
        ],
      });

      expect(saved.channels[0]?.instanceIds).toEqual(['inst_a', 'inst_b']);
      expect(saved.channels[1]?.instanceIds).toEqual(['inst_c']);
      expect(saved.channels[0]?.chatColor).toBe('#FF9F43');
      expect(saved.panelTag).toBe('FCC');
      expect(saved.serverMeta.inst_a).toEqual({ tag: 'SA', color: '#38BDF8' });

      const customTagSaved = await service.saveConfig({
        ...saved,
        panelTag: 'ADMIN',
      });
      expect(customTagSaved.panelTag).toBe('ADMIN');
      await service.saveConfig(saved);

      const reloaded = new GlobalChatService(instances, runtime, sysPrefs);
      await reloaded.onModuleInit();
      reloaded.onModuleDestroy();
      expect(reloaded.getConfig()).toEqual(saved);
    });
  });

  describe('routing, security, and anti-spam', () => {
    beforeEach(async () => {
      await service.saveConfig({
        enabled: true,
        allowPm: true,
        rateLimitMax: 2,
        rateLimitWindowSec: 10,
        maxMessageLength: 300,
        channels: [
          {
            id: 'ch_main',
            name: 'Main',
            enabled: true,
            chatColor: '#FF9F43',
            instanceIds: ['inst_a', 'inst_b'],
          },
        ],
        serverMeta: {
          inst_a: { tag: 'SA', color: '#38BDF8' },
          inst_b: { tag: 'K2', color: '#A78BFA' },
          inst_c: { tag: 'PRV', color: '#34D399' },
        },
      });
      await service.handshakeAllRunning();
      rconCalls = [];
    });

    it('rejects spoofed stdout lines with wrong token', () => {
      const handled = service.handleStdoutLine(
        'inst_a',
        '[FCC-GC:00000000000000000000000000000000] {"t":"g","p":"Hacker","m":"spoof"}',
      );
      expect(handled).toBe(false);
      expect(rconCalls).toHaveLength(0);
    });

    it('routes /g messages only to channel members using Base64 transport', async () => {
      const token = handshakeTokenByInstance.inst_a;
      const handled = service.handleStdoutLine(
        'inst_a',
        `[FCC-GC:${token}] {"t":"g","p":"Vasya","m":"Hi [color=red]all[/color]\\n/sc evil"}`,
      );
      expect(handled).toBe(true);
      await new Promise((r) => setImmediate(r));

      const deliveries = decodeDeliveries();
      expect(deliveries).toHaveLength(2);
      expect(deliveries.map((d) => d.id).sort()).toEqual(['inst_a', 'inst_b']);
      expect(deliveries[0]?.payload).toEqual({
        k: 'g',
        tag: 'SA',
        tc: '#38BDF8',
        p: 'Vasya',
        m: 'Hi all /sc evil',
        cc: '#FF9F43',
      });

      const feed = service.getFeed('ch_main');
      expect(feed).toHaveLength(1);
      expect(feed[0]).toMatchObject({
        channelId: 'ch_main',
        tag: 'SA',
        author: 'Vasya',
        message: 'Hi all /sc evil',
      });
      service.clearFeed();
      expect(service.getFeed()).toHaveLength(0);
    });

    it('routes /gw PM across all connected servers regardless of channel', async () => {
      const token = handshakeTokenByInstance.inst_a;
      service.handleStdoutLine(
        'inst_a',
        `[FCC-GC:${token}] {"t":"pm","p":"Vasya","to":"masha","m":"Secret hello"}`,
      );
      await new Promise((r) => setImmediate(r));

      const deliveries = decodeDeliveries();
      expect(deliveries).toHaveLength(2);
      const toRecipient = deliveries.find((d) => d.id === 'inst_c');
      const toSender = deliveries.find((d) => d.id === 'inst_a');
      expect(toRecipient?.payload).toEqual({
        k: 'pm_in',
        tag: 'SA',
        tc: '#38BDF8',
        p: 'Vasya',
        to: 'Masha',
        m: 'Secret hello',
      });
      expect(toSender?.payload).toEqual({
        k: 'pm_out',
        tag: 'PRV',
        tc: '#34D399',
        p: 'Vasya',
        to: 'Masha',
        m: 'Secret hello',
      });
    });

    it('enforces deduplication and rate limiting', async () => {
      const token = handshakeTokenByInstance.inst_a;
      service.handleStdoutLine(
        'inst_a',
        `[FCC-GC:${token}] {"t":"g","p":"Vasya","m":"Msg 1"}`,
      );
      // Duplicate within 3s should be ignored
      service.handleStdoutLine(
        'inst_a',
        `[FCC-GC:${token}] {"t":"g","p":"Vasya","m":"Msg 1"}`,
      );
      service.handleStdoutLine(
        'inst_a',
        `[FCC-GC:${token}] {"t":"g","p":"Vasya","m":"Msg 2"}`,
      );
      // Third unique message exceeds rateLimitMax=2 -> rate_limited sys notice
      service.handleStdoutLine(
        'inst_a',
        `[FCC-GC:${token}] {"t":"g","p":"Vasya","m":"Msg 3"}`,
      );
      await new Promise((r) => setImmediate(r));

      const deliveries = decodeDeliveries();
      const globalDeliveries = deliveries.filter((d) => d.payload.k === 'g');
      const sysDeliveries = deliveries.filter((d) => d.payload.k === 'sys');
      expect(globalDeliveries).toHaveLength(4); // 2 messages x 2 servers
      expect(sysDeliveries).toHaveLength(1);
      expect(sysDeliveries[0]?.payload).toEqual({
        k: 'sys',
        to: 'Vasya',
        code: 'rate_limited',
      });
    });

    it('detects mod installed or missing on disk regardless of server state', () => {
      runningSet.clear();

      // inst_a: zip installed and enabled
      const modsA = join(tmpDir, 'srv_a', 'mods');
      mkdirSync(modsA, { recursive: true });
      writeFileSync(join(modsA, 'fcc-global-chat_1.0.0.zip'), 'zip');

      // inst_b: zip installed but explicitly disabled in mod-list.json
      const modsB = join(tmpDir, 'srv_b', 'mods');
      mkdirSync(modsB, { recursive: true });
      writeFileSync(join(modsB, 'fcc-global-chat_1.0.0.zip'), 'zip');
      writeFileSync(
        join(modsB, 'mod-list.json'),
        JSON.stringify({
          mods: [{ name: 'fcc-global-chat', enabled: false }],
        }),
      );

      // inst_c: no mod
      const statuses = service.getStatuses();
      expect(statuses).toEqual([
        {
          instanceId: 'inst_a',
          state: 'installed',
          modVersion: '1.0.0',
          running: false,
          portalAuthorized: false,
        },
        {
          instanceId: 'inst_b',
          state: 'missing',
          modVersion: null,
          running: false,
          portalAuthorized: false,
        },
        {
          instanceId: 'inst_c',
          state: 'missing',
          modVersion: null,
          running: false,
          portalAuthorized: false,
        },
      ]);
    });

    it('limits who replies to the requester channel when PM is off and throttles repeated requests', async () => {
      await service.saveConfig({
        ...service.getConfig(),
        allowPm: false,
      });
      const token = handshakeTokenByInstance.inst_a;
      rconCalls = [];
      service.handleStdoutLine(
        'inst_a',
        `[FCC-GC:${token}] {"t":"who","p":"Vasya"}`,
      );
      await new Promise((r) => setImmediate(r));
      const first = decodeDeliveries().filter((d) => d.payload.k === 'who');
      expect(first).toHaveLength(1);
      expect(first[0]?.payload.servers).toEqual([
        { tag: 'SA', tc: '#38BDF8', players: ['Vasya'] },
        { tag: 'K2', tc: '#A78BFA', players: ['Petya'] },
      ]);

      rconCalls = [];
      service.handleStdoutLine(
        'inst_a',
        `[FCC-GC:${token}] {"t":"who","p":"Vasya"}`,
      );
      await new Promise((r) => setImmediate(r));
      expect(decodeDeliveries().filter((d) => d.payload.k === 'who')).toEqual(
        [],
      );

      await service.saveConfig({
        ...service.getConfig(),
        enabled: false,
        allowPm: false,
      });
      rconCalls = [];
      service.handleStdoutLine(
        'inst_b',
        `[FCC-GC:${handshakeTokenByInstance.inst_b}] {"t":"who","p":"Petya"}`,
      );
      await new Promise((r) => setImmediate(r));
      expect(decodeDeliveries().filter((d) => d.payload.k === 'who')).toEqual(
        [],
      );
    });

    it('handles who requests and sendFromPanel broadcasts', async () => {
      const token = handshakeTokenByInstance.inst_a;
      service.handleStdoutLine(
        'inst_a',
        `[FCC-GC:${token}] {"t":"who","p":"Vasya"}`,
      );
      await new Promise((r) => setImmediate(r));

      const whoDelivery = decodeDeliveries().find(
        (d) => d.id === 'inst_a' && d.payload.k === 'who',
      );
      expect(whoDelivery?.payload).toEqual({
        k: 'who',
        to: 'Vasya',
        servers: [
          { tag: 'SA', tc: '#38BDF8', players: ['Vasya'] },
          { tag: 'K2', tc: '#A78BFA', players: ['Petya'] },
          { tag: 'PRV', tc: '#34D399', players: ['Masha'] },
        ],
      });

      rconCalls = [];
      await service.saveConfig({
        ...service.getConfig(),
        panelTag: 'PANEL',
      });
      rconCalls = [];
      const res = await service.sendFromPanel(
        'ch_main',
        'Hello [color=red]players[/color]',
        'AdminUser',
      );
      expect(res.ok).toBe(true);
      expect(res.entry).toMatchObject({
        channelId: 'ch_main',
        tag: 'PANEL',
        author: 'AdminUser',
        message: 'Hello players',
      });

      const webDeliveries = decodeDeliveries().filter(
        (d) => d.payload.k === 'g',
      );
      expect(webDeliveries).toHaveLength(2);
      expect(webDeliveries[0]?.payload).toEqual({
        k: 'g',
        tag: 'PANEL',
        tc: '#94A3B8',
        p: 'AdminUser',
        m: 'Hello players',
        cc: '#FF9F43',
      });
    });

    it('sends broadcast banners and runs scheduled auto-repeat broadcasts', async () => {
      rconCalls = [];
      const bcRes = await service.sendBroadcast({
        title: 'Maintenance',
        message: 'Line 1\nLine 2 [color=red]alert[/color]',
        level: 'critical',
        ttlSec: 30,
        target: 'all',
      });
      expect(bcRes).toEqual({ ok: true, deliveredCount: 3 });

      const bcDeliveries = decodeDeliveries();
      expect(bcDeliveries).toHaveLength(3);
      expect(bcDeliveries[0]?.payload).toEqual({
        k: 'broadcast',
        title: 'Maintenance',
        m: 'Line 1\nLine 2 alert',
        level: 'critical',
        ttl: 30,
        banner: true,
        chat: true,
        cc: '#6EC8C8',
      });

      // Scheduled auto-repeat test
      await service.saveConfig({
        ...service.getConfig(),
        broadcasts: [
          {
            id: 'bc_sched',
            title: 'Auto',
            message: 'Reminder',
            level: 'info',
            textColor: '#ff55aa',
            ttlSec: 15,
            target: 'channel:ch_main',
            showBanner: false,
            sendChat: true,
            autoRepeat: true,
            intervalMinutes: 10,
            skipWhenNoPlayers: true,
            lastAutoSentAt: Date.now() - 11 * 60_000,
          },
        ],
      });
      rconCalls = [];
      await service.tickScheduledBroadcasts();

      const schedDeliveries = decodeDeliveries();
      expect(schedDeliveries).toHaveLength(2);
      expect(schedDeliveries[0]?.payload).toEqual({
        k: 'broadcast',
        title: 'Auto',
        m: 'Reminder',
        level: 'info',
        ttl: 15,
        banner: false,
        chat: true,
        cc: '#FF55AA',
      });

      const noModeRes = await service.sendBroadcast({
        message: 'Hidden',
        showBanner: false,
        sendChat: false,
      });
      expect(noModeRes).toEqual({
        ok: false,
        error: 'no_delivery_mode',
        deliveredCount: 0,
      });

      // Multi-server explicit target selection
      rconCalls = [];
      const multiRes = await service.sendBroadcast({
        title: 'Subset',
        message: 'Rebooting A & C',
        level: 'warn',
        ttlSec: 10,
        target: 'instances:inst_a,inst_c',
      });
      expect(multiRes).toEqual({ ok: true, deliveredCount: 2 });
      expect(decodeDeliveries().map((d) => d.id)).toEqual(['inst_a', 'inst_c']);
    });
  });

  describe('installModOnInstances', () => {
    it('checks portal authorization, installs mod, enables in mod-list.json, and optionally restarts running instances', async () => {
      const srvA = join(tmpDir, 'inst_a_srv');
      const srvB = join(tmpDir, 'inst_b_srv');
      mkdirSync(join(srvA, 'mods'), { recursive: true });
      mkdirSync(join(srvB, 'mods'), { recursive: true });
      writeFileSync(
        join(srvA, 'mods', 'mod-list.json'),
        JSON.stringify({
          mods: [{ name: 'fcc-global-chat', enabled: false }],
        }),
      );

      const instList = [
        {
          id: 'inst_a',
          name: 'Server A',
          serverPath: srvA,
          maintenanceLock: false,
        },
        {
          id: 'inst_b',
          name: 'Server B',
          serverPath: srvB,
          maintenanceLock: false,
        },
      ];

      const instances = {
        list: () => ({
          ok: true,
          version: 1,
          selectedId: 'inst_a',
          items: instList,
        }),
        getById: (id: string) => instList.find((x) => x.id === id) ?? null,
        update: jest.fn().mockResolvedValue({ ok: true }),
      } as unknown as InstancesService;

      const stopMock = jest.fn((id: string) => {
        runningSet.delete(id);
        return Promise.resolve({ ok: true });
      });
      const startMock = jest.fn((inst: { id: string }) => {
        runningSet.add(inst.id);
        return Promise.resolve({ ok: true });
      });
      const runtime = {
        setGlobalChatHooks: jest.fn(),
        isRunning: (id: string) => runningSet.has(id),
        waitUntilStopped: jest.fn().mockResolvedValue(true),
        kill: jest.fn().mockResolvedValue({ ok: true }),
        stop: stopMock,
        start: startMock,
        getOnlinePlayersSnapshot: () => ({}),
        rconExec: jest.fn().mockResolvedValue({ ok: true, output: '' }),
      } as unknown as RuntimeService;

      const config = {
        webPanel: { global_username: '', global_token: '' },
      } as unknown as FccConfigService;

      const modPortal = {
        loadCredentials: jest.fn((pm: { serverPath: string }) =>
          pm.serverPath === srvA ? { user: 'u', token: 'tok' } : null,
        ),
        downloadRelease: jest.fn((_rel, modsDir: string) => {
          writeFileSync(join(modsDir, 'fcc-global-chat_1.0.0.zip'), 'zip');
          return Promise.resolve('fcc-global-chat_1.0.0.zip');
        }),
        pruneOldZips: jest.fn(),
      } as unknown as ModPortalService;

      const modPlan = {
        planInstall: jest.fn().mockResolvedValue([
          {
            name: 'fcc-global-chat',
            version: '1.0.0',
            release: { version: '1.0.0', download_url: '/dl/1.0.0' },
          },
        ]),
      } as unknown as ModPlanService;

      runningSet = new Set(['inst_a']);

      const installSvc = new GlobalChatService(
        instances,
        runtime,
        sysPrefs,
        config,
        modPortal,
        modPlan,
      );

      expect(installSvc.getStatuses()).toEqual([
        {
          instanceId: 'inst_a',
          state: 'missing',
          modVersion: null,
          running: true,
          portalAuthorized: true,
        },
        {
          instanceId: 'inst_b',
          state: 'missing',
          modVersion: null,
          running: false,
          portalAuthorized: false,
        },
      ]);

      const res = await installSvc.installModOnInstances(
        ['inst_a', 'inst_b'],
        true,
      );
      expect(res.ok).toBe(true);
      expect(res.results).toEqual([
        {
          instanceId: 'inst_a',
          instanceName: 'Server A',
          ok: true,
          version: '1.0.0',
          restarted: true,
        },
        {
          instanceId: 'inst_b',
          instanceName: 'Server B',
          ok: false,
          version: null,
          restarted: false,
          error: 'mod_portal_no_credentials',
        },
      ]);

      expect(stopMock).toHaveBeenCalledWith('inst_a');
      expect(startMock).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'inst_a' }),
      );
      expect(existsSync(join(srvA, 'mods', 'fcc-global-chat_1.0.0.zip'))).toBe(
        true,
      );
      const modListDoc = JSON.parse(
        readFileSync(join(srvA, 'mods', 'mod-list.json'), 'utf-8'),
      ) as { mods: Array<{ name: string; enabled: boolean }> };
      expect(modListDoc.mods).toEqual([
        { name: 'fcc-global-chat', enabled: true },
      ]);
    });
  });

  describe('chat UI shortcut availability sync', () => {
    it('pushes state chat:false only when both enabled and allowPm are off, and keeps PM working when allowPm is on', async () => {
      await service.saveConfig({
        enabled: true,
        allowPm: true,
        rateLimitMax: 4,
        rateLimitWindowSec: 5,
        maxMessageLength: 300,
        channels: [],
        serverMeta: {},
      });
      await service.handshakeAllRunning();
      expect(
        decodeDeliveries().filter((d) => d.payload.k === 'state'),
      ).toHaveLength(3);
      expect(
        decodeDeliveries()
          .filter((d) => d.payload.k === 'state')
          .every((d) => d.payload.chat === true),
      ).toBe(true);

      // Disable global chat only -> allowPm still true => chat remains true and /pm works
      rconCalls = [];
      await service.saveConfig({
        enabled: false,
        allowPm: true,
        rateLimitMax: 4,
        rateLimitWindowSec: 5,
        maxMessageLength: 300,
        channels: [],
        serverMeta: {},
      });
      await new Promise((r) => setImmediate(r));
      expect(
        decodeDeliveries()
          .filter((d) => d.payload.k === 'state')
          .every((d) => d.payload.chat === true),
      ).toBe(true);

      rconCalls = [];
      const token = handshakeTokenByInstance.inst_a;
      service.handleStdoutLine(
        'inst_a',
        `[FCC-GC:${token}] {"t":"pm","p":"Vasya","to":"masha","m":"Still works"}`,
      );
      await new Promise((r) => setImmediate(r));
      expect(
        decodeDeliveries().some(
          (d) => d.id === 'inst_c' && d.payload.k === 'pm_in',
        ),
      ).toBe(true);

      // Disable both enabled and allowPm -> chat:false pushed to connected mods
      rconCalls = [];
      await service.saveConfig({
        enabled: false,
        allowPm: false,
        rateLimitMax: 4,
        rateLimitWindowSec: 5,
        maxMessageLength: 300,
        channels: [],
        serverMeta: {},
      });
      await new Promise((r) => setImmediate(r));
      const offStates = decodeDeliveries().filter(
        (d) => d.payload.k === 'state',
      );
      expect(offStates).toHaveLength(3);
      expect(offStates.every((d) => d.payload.chat === false)).toBe(true);
    });
  });
});
