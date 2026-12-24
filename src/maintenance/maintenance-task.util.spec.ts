import {
  MAINTENANCE_PANEL_ACTOR,
  buildEmptyTargetReport,
  computeIntervalNextFireMs,
  isTaskInScope,
  normalizeMaintenanceOptions,
  normalizeMaintenanceTask,
  parseMaintenanceScope,
  reconcileTasksWithInstanceIds,
  resolveReportWebActor,
  type MaintenanceTask,
} from './maintenance-task.util';

describe('maintenance-task.util', () => {
  describe('normalizeMaintenanceOptions', () => {
    it('returns default restart options for non-object or array values', () => {
      const expected = {
        run_rcon: false,
        restart_server: true,
        update_mods: false,
        update_factorio: false,
        maintenance: false,
        skip_if_players_online: false,
        restart_only_if_updates: false,
      };
      expect(normalizeMaintenanceOptions(null)).toEqual(expected);
      expect(normalizeMaintenanceOptions('invalid')).toEqual(expected);
      expect(normalizeMaintenanceOptions([])).toEqual(expected);
    });

    it('handles explicit checklist and suppresses restart_server when maintenance is enabled', () => {
      expect(
        normalizeMaintenanceOptions({
          run_rcon: true,
          rcon_command: ' /save ',
          update_factorio: true,
          update_mods: true,
          restart_server: true,
          maintenance: true,
        }),
      ).toEqual({
        run_rcon: true,
        update_factorio: true,
        update_mods: true,
        restart_server: false,
        maintenance: true,
        rcon_command: '/save',
        mods_game_version_policy: 'force',
        skip_if_players_online: false,
      });
    });

    it('maps legacy action_type values', () => {
      expect(
        normalizeMaintenanceOptions({
          action_type: 'rcon_command',
          rcon_command: '/players',
        }),
      ).toMatchObject({
        run_rcon: true,
        restart_server: false,
        maintenance: false,
        rcon_command: '/players',
      });

      expect(
        normalizeMaintenanceOptions({ action_type: 'maintenance' }),
      ).toMatchObject({
        maintenance: true,
        restart_server: false,
      });

      expect(
        normalizeMaintenanceOptions({ action_type: 'restart' }),
      ).toMatchObject({
        restart_server: true,
        update_mods: false,
        update_factorio: false,
      });

      expect(
        normalizeMaintenanceOptions({ action_type: 'update' }),
      ).toMatchObject({
        restart_server: true,
        update_mods: false,
        update_factorio: false,
      });

      expect(
        normalizeMaintenanceOptions({
          action_type: 'update',
          update_mods: true,
        }),
      ).toMatchObject({
        restart_server: false,
        update_mods: true,
        mods_game_version_policy: 'skip',
      });
    });

    it('clamps interval and defer parameters and truncates task_name to 80 chars', () => {
      const longName = 'A'.repeat(120);
      expect(
        normalizeMaintenanceOptions({
          task_name: longName,
          schedule_mode: 'interval',
          interval_minutes: 1,
          skip_if_players_online: true,
          players_online_policy: 'defer',
          defer_interval_minutes: 999,
          defer_max_attempts: 0,
        }),
      ).toEqual({
        task_name: 'A'.repeat(80),
        schedule_mode: 'interval',
        interval_minutes: 5,
        run_rcon: false,
        update_factorio: false,
        update_mods: false,
        restart_server: true,
        maintenance: false,
        skip_if_players_online: true,
        players_online_policy: 'defer',
        defer_interval_minutes: 60,
        defer_max_attempts: 1,
      });

      expect(
        normalizeMaintenanceOptions({
          schedule_mode: 'interval',
          interval_minutes: 99999,
        }),
      ).toMatchObject({
        schedule_mode: 'interval',
        interval_minutes: 10080,
      });
    });
  });

  describe('normalizeMaintenanceTask', () => {
    it('deduplicates and sorts valid weekdays and collapses oneshot tasks', () => {
      const weekly = normalizeMaintenanceTask({
        id: 't-1',
        name: 'Nightly',
        time_hhmm: '03:15',
        weekdays: [5, 2, 2, -1, 7, '0'],
        repeat_weekly: true,
        instance_ids: ['inst-1'],
        timezone: 'Invalid/Timezone',
      });
      expect(weekly.id).toBe('t-1');
      expect(weekly.name).toBe('Nightly');
      expect(weekly.options.task_name).toBe('Nightly');
      expect(weekly.weekdays).toEqual([0, 2, 5]);
      expect(weekly.repeat_weekly).toBe(true);
      expect(weekly.timezone).toBe('');

      const oneshot = normalizeMaintenanceTask({
        id: 't-2',
        weekdays: [4, 1],
        repeat_weekly: false,
        instance_ids: ['inst-1'],
      });
      expect(oneshot.weekdays).toEqual([1]);

      const manual = normalizeMaintenanceTask({
        id: 't-3',
        manual_only: true,
        weekdays: [1, 2],
        repeat_weekly: true,
        timezone: 'UTC',
      });
      expect(manual.weekdays).toEqual([]);
      expect(manual.repeat_weekly).toBe(false);
      expect(manual.timezone).toBe('UTC');
    });
  });

  describe('computeIntervalNextFireMs', () => {
    const baseTask: MaintenanceTask = {
      id: 'int-1',
      active: true,
      time_hhmm: '04:00',
      weekdays: [],
      repeat_weekly: false,
      manual_only: false,
      instance_ids: ['inst-1'],
      options: { schedule_mode: 'interval', interval_minutes: 30 },
    };

    it('returns null for inactive, manual_only, or clock tasks', () => {
      const anchors = new Map<string, number>();
      expect(
        computeIntervalNextFireMs(
          { ...baseTask, active: false },
          1000,
          anchors,
        ),
      ).toBeNull();
      expect(
        computeIntervalNextFireMs(
          { ...baseTask, manual_only: true },
          1000,
          anchors,
        ),
      ).toBeNull();
      expect(
        computeIntervalNextFireMs(
          { ...baseTask, options: { schedule_mode: 'clock' } },
          1000,
          anchors,
        ),
      ).toBeNull();
    });

    it('restores anchor from last_run_key and initializes to nowMs when absent', () => {
      const anchors = new Map<string, number>();
      const restored = computeIntervalNextFireMs(
        { ...baseTask, last_run_key: 'interval:5000' },
        99_000,
        anchors,
      );
      expect(restored).toBe(5000 + 30 * 60_000);
      expect(anchors.get('int-1')).toBe(5000);

      const anchorsFresh = new Map<string, number>();
      const fresh = computeIntervalNextFireMs(baseTask, 123_456, anchorsFresh);
      expect(fresh).toBe(123_456 + 30 * 60_000);
      expect(anchorsFresh.get('int-1')).toBe(123_456);
    });
  });

  describe('parseMaintenanceScope & isTaskInScope', () => {
    const makeTask = (instanceIds: string[]): MaintenanceTask => ({
      id: 't',
      active: true,
      time_hhmm: '04:00',
      weekdays: [],
      repeat_weekly: false,
      manual_only: true,
      instance_ids: instanceIds,
      options: {},
    });

    it('returns null scope when absent and allows all tasks', () => {
      expect(parseMaintenanceScope({})).toBeNull();
      expect(parseMaintenanceScope({ _scope: 'bad' })).toBeNull();
      expect(isTaskInScope(makeTask(['__all__']), null)).toBe(true);
      expect(isTaskInScope(makeTask([]), null)).toBe(true);
    });

    it('restricts scoped users to concrete allowed instances only', () => {
      const scope = parseMaintenanceScope({
        _scope: { all: false, ids: [' inst-1 ', ''] },
      });
      expect(isTaskInScope(makeTask(['inst-1']), scope)).toBe(true);
      expect(isTaskInScope(makeTask(['inst-1', 'inst-2']), scope)).toBe(false);
      expect(isTaskInScope(makeTask(['__all__']), scope)).toBe(false);
      expect(isTaskInScope(makeTask([]), scope)).toBe(false);

      const allScope = parseMaintenanceScope({
        _scope: { all: true, ids: [] },
      });
      expect(isTaskInScope(makeTask(['inst-2']), allScope)).toBe(true);
      expect(isTaskInScope(makeTask(['__all__']), allScope)).toBe(false);
    });
  });

  describe('reconcileTasksWithInstanceIds', () => {
    it('deactivates tasks with stale IDs and preserves __all__ tasks', () => {
      const tasks: MaintenanceTask[] = [
        {
          id: 'all-task',
          active: true,
          time_hhmm: '04:00',
          weekdays: [],
          repeat_weekly: false,
          manual_only: false,
          instance_ids: ['__all__'],
          options: {},
        },
        {
          id: 'stale-task',
          active: true,
          time_hhmm: '04:00',
          weekdays: [],
          repeat_weekly: false,
          manual_only: false,
          instance_ids: ['inst-1', 'removed-inst'],
          options: {},
        },
        {
          id: 'valid-task',
          active: true,
          time_hhmm: '04:00',
          weekdays: [],
          repeat_weekly: false,
          manual_only: false,
          instance_ids: ['inst-1'],
          options: {},
        },
      ];

      const res = reconcileTasksWithInstanceIds(tasks, ['inst-1']);
      expect(res.changed).toBe(true);
      expect(res.tasks[0]).toMatchObject({
        id: 'all-task',
        active: true,
        instance_ids: ['__all__'],
      });
      expect(res.tasks[1]).toMatchObject({
        id: 'stale-task',
        active: false,
        instance_ids: ['inst-1'],
      });
      expect(res.tasks[2]).toMatchObject({
        id: 'valid-task',
        active: true,
        instance_ids: ['inst-1'],
      });
    });
  });

  describe('resolveReportWebActor & buildEmptyTargetReport', () => {
    it('uses initiator for manual runs and default actor for scheduled runs', () => {
      expect(
        resolveReportWebActor('2026-06-01T00:00:00Z-manual', 'Alice'),
      ).toBe('Alice');
      expect(resolveReportWebActor('2026-06-01T00:00:00Z-manual', '   ')).toBe(
        MAINTENANCE_PANEL_ACTOR,
      );
      expect(resolveReportWebActor('2026-06-01T00:00:00Z', 'Alice')).toBe(
        MAINTENANCE_PANEL_ACTOR,
      );
    });

    it('builds failure report with no_targets error', () => {
      const task: MaintenanceTask = {
        id: 'empty',
        active: true,
        time_hhmm: '04:00',
        weekdays: [],
        repeat_weekly: false,
        manual_only: true,
        instance_ids: [],
        options: { restart_server: true },
      };
      const rep = buildEmptyTargetReport(
        'empty',
        '2026-06-01T00:00:00Z-manual',
        task,
        'Admin',
      );
      expect(rep).toMatchObject({
        task_id: 'empty',
        run_id: '2026-06-01T00:00:00Z-manual',
        instance_id: '',
        success: false,
        error: 'no_targets',
        run_trigger: 'manual',
        web_actor: 'Admin',
      });
    });
  });
});
