import { describe, it, expect, beforeEach } from 'vitest';
import {
  applyDemoOverlay,
  isDemoModeEnabled,
  setDemoModeEnabled,
  toggleDemoMode,
} from './demoMode';
import type { InstancesListResponse } from '../types/instance';
import type { PanelStatus } from '../types/panel';
import type { PlayersSummary } from '../types/players';

describe('demoMode', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    const mockStorage: Storage = {
      length: 0,
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: () => null,
      removeItem: (key: string) => store.delete(key),
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      writable: true,
      configurable: true,
    });
    setDemoModeEnabled(false);
  });

  it('toggles demo mode state in localStorage', () => {
    expect(isDemoModeEnabled()).toBe(false);
    expect(toggleDemoMode()).toBe(true);
    expect(isDemoModeEnabled()).toBe(true);
    expect(toggleDemoMode()).toBe(false);
    expect(isDemoModeEnabled()).toBe(false);
  });

  it('returns original data unchanged when demo mode is disabled', () => {
    const raw: InstancesListResponse = {
      ok: true,
      selectedId: 'srv-1',
      items: [{ id: 'srv-1', name: 'Main', status: 'stopped', onlineCount: 0 }],
    };
    expect(applyDemoOverlay('/api/instances', raw)).toBe(raw);
  });

  it('overlays running status, uptime, and consistent players across endpoints', () => {
    setDemoModeEnabled(true);

    const instRes = applyDemoOverlay<InstancesListResponse>('/api/instances', {
      ok: true,
      selectedId: 'srv-1',
      items: [
        {
          id: 'srv-1',
          name: 'Space Age',
          status: 'stopped',
          onlineCount: 0,
          hasSpaceAge: true,
          gameVersion: '2.0.72',
        },
        {
          id: 'srv-2',
          name: 'Vanilla',
          status: 'ready',
          onlineCount: 0,
          gameVersion: '2.0.72',
        },
      ],
    });

    expect(instRes.items).toHaveLength(2);
    const first = instRes.items?.[0];
    expect(first?.status).toBe('running');
    expect((first?.uptimeSeconds || 0) > 0).toBe(true);
    expect((first?.onlineCount || 0) >= 2).toBe(true);
    expect(first?.publicPlayers?.length).toBe(first?.onlineCount);
    expect(first?.activeSave).toBe('space_age.zip');

    const status = applyDemoOverlay<PanelStatus>('/api/status', {
      server_running: false,
      status_kind: 'stopped',
    });
    expect(status.server_running).toBe(true);
    expect(status.status_kind).toBe('running');
    expect(status.online_players).toEqual(first?.publicPlayers);

    const players = applyDemoOverlay<PlayersSummary>('/api/players/summary', {
      ok: true,
      online: [],
      player_stats_rows: [],
    });
    expect(players.online?.map((p) => p.name)).toEqual(first?.publicPlayers);
    expect(players.player_stats_rows?.filter((r) => r.online).length).toBe(
      first?.onlineCount,
    );

    const metrics = applyDemoOverlay<Record<string, unknown>[]>(
      '/api/metrics/srv-1?range=6h',
      [],
    );
    expect(metrics.length).toBe(60);
    expect(metrics[metrics.length - 1]?.players).toBe(first?.onlineCount);

    const live = applyDemoOverlay<Record<string, unknown>>(
      '/api/metrics/srv-1/live',
      {},
    );
    expect(live.active).toBe(true);
  });

  it('includes stopped and starting servers plus host CPU/RAM load when >= 3 servers exist', () => {
    setDemoModeEnabled(true);

    const instRes = applyDemoOverlay<InstancesListResponse>('/api/instances', {
      ok: true,
      selectedId: 'srv-1',
      items: [
        { id: 'srv-1', name: 'Main', status: 'stopped', gameVersion: '2.0.72' },
        {
          id: 'srv-2',
          name: 'Modded',
          status: 'stopped',
          gameVersion: '2.0.72',
        },
        {
          id: 'srv-3',
          name: 'Vanilla',
          status: 'stopped',
          gameVersion: '2.0.72',
        },
        {
          id: 'srv-4',
          name: 'Sandbox',
          status: 'stopped',
          gameVersion: '2.0.72',
        },
      ],
    });

    const statuses = (instRes.items || []).map((it) => it.status);
    expect(statuses[0]).toBe('running');
    expect(statuses.filter((s) => s === 'ready')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'starting')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'running')).toHaveLength(2);

    const stoppedItem = instRes.items?.find((it) => it.status === 'ready');
    expect(stoppedItem?.onlineCount).toBe(0);
    expect(stoppedItem?.uptimeSeconds).toBeUndefined();

    const startingItem = instRes.items?.find((it) => it.status === 'starting');
    expect(startingItem?.onlineCount).toBe(0);
    expect(startingItem?.uptimeSeconds).toBeUndefined();

    expect(instRes.hostCpu?.percent).toBeGreaterThanOrEqual(18);
    expect(instRes.hostCpu?.percent).toBeLessThanOrEqual(78);
    expect((instRes.hostCpu?.cores || 0) > 0).toBe(true);
    expect((instRes.hostMemory?.total || 0) > 0).toBe(true);
    expect((instRes.hostMemory?.used || 0) > 0).toBe(true);
    expect(
      (instRes.hostMemory?.used || 0) + (instRes.hostMemory?.free || 0),
    ).toBe(instRes.hostMemory?.total);
  });

  it('includes stopped and starting servers plus host CPU/RAM load when >= 3 servers exist', () => {
    setDemoModeEnabled(true);

    const instRes = applyDemoOverlay<InstancesListResponse>('/api/instances', {
      ok: true,
      selectedId: 'srv-1',
      items: [
        { id: 'srv-1', name: 'Main', status: 'stopped', gameVersion: '2.0.72' },
        {
          id: 'srv-2',
          name: 'Modded',
          status: 'stopped',
          gameVersion: '2.0.72',
        },
        {
          id: 'srv-3',
          name: 'Vanilla',
          status: 'stopped',
          gameVersion: '2.0.72',
        },
        {
          id: 'srv-4',
          name: 'Sandbox',
          status: 'stopped',
          gameVersion: '2.0.72',
        },
      ],
    });

    const statuses = (instRes.items || []).map((it) => it.status);
    expect(statuses[0]).toBe('running');
    expect(statuses.filter((s) => s === 'ready')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'starting')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'running')).toHaveLength(2);

    const stoppedItem = instRes.items?.find((it) => it.status === 'ready');
    expect(stoppedItem?.onlineCount).toBe(0);
    expect(stoppedItem?.uptimeSeconds).toBeUndefined();

    const startingItem = instRes.items?.find((it) => it.status === 'starting');
    expect(startingItem?.onlineCount).toBe(0);
    expect(startingItem?.uptimeSeconds).toBeUndefined();

    expect(instRes.hostCpu?.percent).toBeGreaterThanOrEqual(18);
    expect(instRes.hostCpu?.percent).toBeLessThanOrEqual(78);
    expect((instRes.hostCpu?.cores || 0) > 0).toBe(true);
    expect((instRes.hostMemory?.total || 0) > 0).toBe(true);
    expect((instRes.hostMemory?.used || 0) > 0).toBe(true);
    expect(
      (instRes.hostMemory?.used || 0) + (instRes.hostMemory?.free || 0),
    ).toBe(instRes.hostMemory?.total);

    const diskTotal = instRes.hostDisk?.total || 0;
    const diskUsed = instRes.hostDisk?.used || 0;
    const diskFree = instRes.hostDisk?.free || 0;
    expect(diskTotal).toBeGreaterThan(0);
    expect(diskUsed + diskFree).toBe(diskTotal);
    const diskPct = (diskUsed / diskTotal) * 100;
    expect(diskPct).toBeGreaterThanOrEqual(40);
    expect(diskPct).toBeLessThanOrEqual(69.5);
    expect(diskFree).toBeGreaterThanOrEqual(25 * 1024 * 1024 * 1024);
  });
});
