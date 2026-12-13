import { describe, expect, it } from 'vitest';
import { buildSystemReport } from './systemReport';

describe('buildSystemReport', () => {
  it('formats full system, feature, and per-server diagnostics without demo mentions', () => {
    const report = buildSystemReport({
      now: new Date('2026-12-13T08:30:00.000Z'),
      timeZone: 'UTC',
      version: '1.3.1',
      build: 'a1b2c3d',
      latestVersion: null,
      statusText: 'NOMINAL',
      nodeVersion: 'v22.14.0',
      hostOs: 'linux',
      isDocker: true,
      uptimeSeconds: 7380,
      diagnostics: {
        role: 'administrator',
        deployment: {
          tlsEnabled: true,
          trustProxy: 'auto',
          dockerVolumesCount: 2,
        },
        host: {
          arch: 'x64',
          osRelease: '6.8.0-45-generic',
          cpuCores: 4,
          cpuPercent: 18,
          ramTotalBytes: 8 * 1024 * 1024 * 1024,
          ramFreeBytes: 5 * 1024 * 1024 * 1024,
          diskTotalBytes: 100 * 1024 * 1024 * 1024,
          diskFreeBytes: 42 * 1024 * 1024 * 1024,
          uptimeSeconds: 86400,
        },
        process: {
          rssBytes: 150 * 1024 * 1024,
          heapUsedBytes: 64 * 1024 * 1024,
          heapTotalBytes: 96 * 1024 * 1024,
        },
        features: {
          publicPageEnabled: true,
          globalChatEnabled: true,
          schedulesActive: 2,
          schedulesTotal: 3,
          backupPoliciesActive: 1,
          backupPoliciesTotal: 2,
        },
        servers: [
          {
            index: 1,
            status: 'running',
            gameVersion: '2.0.72',
            hasSpaceAge: true,
            modsCount: 14,
            modBadges: ['krastorio2'],
            onlinePlayers: 3,
            maxPlayers: 32,
            uptimeSeconds: 3661,
            flags: ['autostart', 'metrics', 'panel-public'],
          },
          {
            index: 2,
            status: 'ready',
            gameVersion: '2.0.72',
            hasSpaceAge: false,
            modsCount: 0,
            modBadges: [],
            onlinePlayers: 0,
            maxPlayers: 0,
            uptimeSeconds: null,
            flags: [],
          },
        ],
      },
      socket: {
        connected: true,
        transport: 'websocket',
      },
      ui: {
        lang: 'ru',
        theme: 'fcc_classic',
        scalePref: 'auto',
        scalePercent: 125,
        effectsDisabled: false,
        viewportWidth: 2560,
        viewportHeight: 1440,
        devicePixelRatio: 1.25,
      },
      userAgent: 'Mozilla/5.0 TestAgent',
    });

    expect(report).toContain('### Factorio Control Center System Report');
    expect(report).toContain('- **Version:** 1.3.1 (build a1b2c3d) — NOMINAL');
    expect(report).toContain(
      '- **Deployment:** Docker (2 volumes) | HTTPS: on | Trust Proxy: auto',
    );
    expect(report).toContain(
      '- **Host:** linux x64 (6.8.0-45-generic) | CPU: 4 cores (18%)',
    );
    expect(report).toContain(
      '- **Features:** Global Chat: on | Schedules: 2 active / 3 total | Auto-Backups: 1 active / 2 total | Public Page: on',
    );
    expect(report).toContain(
      '- **Servers:** 2 total (1 running, 1 ready) | Online players: 3',
    );
    expect(report).toContain(
      '  - **#1:** status=`running` | Factorio `2.0.72` (Space Age) | mods: 14 (`krastorio2`) | players: 3/32 | uptime: 1h 01m | flags: `autostart`, `metrics`, `panel-public`',
    );
    expect(report).toContain(
      '  - **#2:** status=`ready` | Factorio `2.0.72` (Base) | mods: 0 | flags: default',
    );
    expect(report).toContain(
      '- **Session & WS:** Role: administrator | Socket: connected (websocket)',
    );
    expect(report).not.toMatch(/demo/i);
    expect(report).not.toContain('Instances:');
  });

  it('handles zero servers and missing backend diagnostics', () => {
    const report = buildSystemReport({
      now: new Date('2026-12-13T08:30:00.000Z'),
      timeZone: 'UTC',
      version: '1.3.1',
      build: '—',
      latestVersion: '1.3.2',
      statusText: 'UPDATE READY',
      nodeVersion: null,
      hostOs: 'windows',
      isDocker: false,
      uptimeSeconds: null,
      diagnostics: {
        role: 'moderator',
        deployment: {
          tlsEnabled: false,
          trustProxy: 'false',
          dockerVolumesCount: 0,
        },
        host: {
          arch: 'x64',
          osRelease: '10.0.22631',
          cpuCores: 8,
          cpuPercent: null,
          ramTotalBytes: 0,
          ramFreeBytes: 0,
          diskTotalBytes: 0,
          diskFreeBytes: 0,
          uptimeSeconds: 0,
        },
        process: {
          rssBytes: 100 * 1024 * 1024,
          heapUsedBytes: 50 * 1024 * 1024,
          heapTotalBytes: 80 * 1024 * 1024,
        },
        features: {
          publicPageEnabled: false,
          globalChatEnabled: false,
          schedulesActive: null,
          schedulesTotal: null,
          backupPoliciesActive: null,
          backupPoliciesTotal: null,
        },
        servers: [],
      },
      socket: {
        connected: false,
        transport: null,
      },
      ui: {
        lang: 'en',
        theme: 'dark_space',
        scalePref: '1.5',
        scalePercent: 150,
        effectsDisabled: true,
        viewportWidth: 1920,
        viewportHeight: 1080,
        devicePixelRatio: 1,
      },
      userAgent: 'TestBrowser',
    });

    expect(report).toContain(
      '- **Version:** 1.3.1 — UPDATE READY (latest: 1.3.2)',
    );
    expect(report).toContain('- **Servers:** 0 configured');
    expect(report).toContain(
      '- **Session & WS:** Role: moderator | Socket: disconnected',
    );
    expect(report).toContain(
      '- **UI:** Lang: en | Theme: dark_space | Scale: 150% | Effects: reduced | Viewport: 1920x1080 @ 1x',
    );
    expect(report).not.toMatch(/demo/i);
  });
});
