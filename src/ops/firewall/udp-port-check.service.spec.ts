import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PathsService } from '../../config/paths.service';
import { InstancesService } from '../../instances/instances.service';
import { RuntimeService } from '../runtime.service';
import {
  isCgnatIpv4,
  parseFactorioLogNatStatus,
  UdpPortCheckService,
} from './udp-port-check.service';
import * as winFirewall from './windows-firewall.util';

describe('UdpPortCheckService', () => {
  describe('isCgnatIpv4', () => {
    it('detects RFC 6598 CGNAT addresses (100.64.0.0/10)', () => {
      expect(isCgnatIpv4('100.64.0.1')).toBe(true);
      expect(isCgnatIpv4('100.127.255.254')).toBe(true);
      expect(isCgnatIpv4('100.63.255.254')).toBe(false);
      expect(isCgnatIpv4('100.128.0.1')).toBe(false);
      expect(isCgnatIpv4('203.0.113.10')).toBe(false);
    });
  });

  describe('parseFactorioLogNatStatus', () => {
    it('detects confirmed Own address and matchmaking connection from Factorio log', () => {
      const log = [
        '   0.000 2026-12-27 01:00:00; Factorio 2.0.32 (build 81349, win64, headless)',
        '   1.250 Info UDPSocket.cpp:32: Opening socket at (IP ADDR:({0.0.0.0:34197}))',
        '   2.400 Info ServerRouter.cpp:665: Own address is IP ADDR:({203.0.113.42:34197}) (confirmed by pingpong1)',
        '   2.401 Info ServerRouter.cpp:665: Own address is 203.0.113.42:34197 (confirmed by pingpong1)',
        '   2.800 Info MatchingServer.cpp:120: Matching server connection resumed',
      ].join('\n');

      const parsed = parseFactorioLogNatStatus(log);
      expect(parsed.status).toBe('confirmed');
      expect(parsed.externalAddress).toBe('203.0.113.42:34197');
      expect(parsed.confirmedBy).toBe('pingpong1');
      expect(parsed.matchmakingConnected).toBe(true);
    });

    it('resets state across multiple launches in the same log file', () => {
      const log = [
        '   0.000 2026-12-26 10:00:00; Factorio 2.0.32 (build 81349, win64, headless)',
        '   2.401 Info ServerRouter.cpp:665: Own address is 203.0.113.42:34197 (confirmed by pingpong1)',
        '   0.000 2026-12-27 01:00:00; Factorio 2.0.32 (build 81349, win64, headless)',
        "   5.100 Warning ServerRouter.cpp:700: Couldn't reach pingpong server",
      ].join('\n');

      const parsed = parseFactorioLogNatStatus(log);
      expect(parsed.status).toBe('failed');
      expect(parsed.externalAddress).toBe('');
    });
  });

  describe('checkInstance', () => {
    let tempDir: string;
    const originalFetch = global.fetch;

    beforeEach(() => {
      tempDir = mkdtempSync(join(tmpdir(), 'fcc-udp-check-test-'));
    });

    afterEach(() => {
      global.fetch = originalFetch;
      rmSync(tempDir, { recursive: true, force: true });
      jest.restoreAllMocks();
    });

    it('returns confirmed status when server is running and log confirms pingpong', async () => {
      const serverDir = join(tempDir, 'srv1');
      const dataDir = join(serverDir, 'data');
      const logDir = join(tempDir, 'logs', 'inst-1');
      mkdirSync(dataDir, { recursive: true });
      mkdirSync(logDir, { recursive: true });

      writeFileSync(
        join(dataDir, 'server-settings.json'),
        JSON.stringify({ visibility: { public: true, lan: true } }),
        'utf8',
      );
      const logPath = join(logDir, 'server.log');
      writeFileSync(
        logPath,
        [
          '0.000 Factorio 2.0.32 (build 81349, win64, headless)',
          '2.100 Own address is 203.0.113.42:34197 (confirmed by pingpong2)',
          '2.400 Matching server connection resumed',
        ].join('\n'),
        'utf8',
      );

      jest
        .spyOn(winFirewall, 'windowsAdvfirewallRuleExists')
        .mockResolvedValue(true);

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        text: () => Promise.resolve('203.0.113.42'),
      });

      const mockInstances = {
        load: () => ({
          selectedId: 'inst-1',
          items: [
            {
              id: 'inst-1',
              name: 'Main Factory',
              serverPath: serverDir,
              port: '34197',
            },
          ],
        }),
      } as unknown as InstancesService;

      const mockRuntime = {
        isRunning: jest.fn().mockReturnValue(true),
      } as unknown as RuntimeService;

      const mockPaths = {
        instanceLogPath: jest.fn().mockReturnValue(logPath),
      } as unknown as PathsService;

      const svc = new UdpPortCheckService(
        mockInstances,
        mockRuntime,
        mockPaths,
      );
      const res = await svc.checkInstance('inst-1');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.gamePort).toBe(34197);
        expect(res.serverRunning).toBe(true);
        expect(res.externalStatus).toBe('confirmed');
        expect(res.confirmedExternalAddress).toBe('203.0.113.42:34197');
        expect(res.confirmedBy).toBe('pingpong2');
        expect(res.matchmakingConnected).toBe(true);
        expect(res.publicIpv4).toBe('203.0.113.42');
      }
    });

    it('reports cgnat_detected and server_stopped when server is stopped behind CGNAT', async () => {
      const serverDir = join(tempDir, 'srv2');
      mkdirSync(serverDir, { recursive: true });

      jest
        .spyOn(winFirewall, 'windowsAdvfirewallRuleExists')
        .mockResolvedValue(false);

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        text: () => Promise.resolve('100.64.12.34'),
      });

      const mockInstances = {
        load: () => ({
          selectedId: 'inst-2',
          items: [
            {
              id: 'inst-2',
              name: 'Stopped Server',
              serverPath: serverDir,
              port: '34198',
            },
          ],
        }),
      } as unknown as InstancesService;

      const mockRuntime = {
        isRunning: jest.fn().mockReturnValue(false),
      } as unknown as RuntimeService;

      const mockPaths = {
        instanceLogPath: jest
          .fn()
          .mockReturnValue(join(tempDir, 'missing.log')),
      } as unknown as PathsService;

      const svc = new UdpPortCheckService(
        mockInstances,
        mockRuntime,
        mockPaths,
      );
      const res = await svc.checkInstance('inst-2');

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.externalStatus).toBe('server_stopped');
        expect(res.natTopology).toBe('cgnat');
        expect(res.verdict).toBe('error');
        expect(res.hints).toContain('server_stopped');
        expect(res.hints).toContain('cgnat_detected');
      }
    });
  });
});
