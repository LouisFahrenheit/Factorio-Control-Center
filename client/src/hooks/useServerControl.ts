import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import {
  isGamePortBusyByAnotherInstance,
  localizeInstanceError,
} from '../lib/instanceUtils';
import {
  isNetworkConfigValid,
  resolveGameBindIp,
  validateGameBindIp,
  validateGamePort,
} from '../lib/networkValidation';
import { modConfirm } from '../lib/modErrorUtils';
import {
  notifyApiError,
  notifyNetworkFetchError,
  resolveApiErrorMessage,
} from '../lib/networkErrors';
import { notifyErr, notifyWarn } from '../lib/notify';
import { resolveStatusKind, type PanelStatus } from '../types/panel';
import type { InstanceItem } from '../types/instance';
import { useSocketLogLines } from './useSocket';
import { isSocketConnected } from '../api/socket';
import { DEMO_MODE_EVENT, isDemoModeEnabled } from '../lib/demoMode';

interface SaveRow {
  name?: string;
}

export function useServerControl(
  enabled: boolean,
  status: PanelStatus | null | undefined,
  instances: InstanceItem[],
  selectedId: string,
  t: (key: string, ...args: (string | number)[]) => string,
) {
  const qc = useQueryClient();
  const [ip, setIp] = useState('0.0.0.0');
  const [port, setPort] = useState('34197');
  const [save, setSave] = useState('latest');
  const [logLines, setLogLines] = useState<string[]>([]);
  const pendingWsLinesRef = useRef<string[]>([]);
  const wsFlushRafRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const logSeqRef = useRef(0);
  const statusStableSinceRef = useRef(Date.now());
  const prevKindRef = useRef<string>('');

  const lastLoadedIdRef = useRef<string>('');

  const configQuery = useQuery({
    queryKey: ['config', 'server', selectedId],
    queryFn: () => {
      const qs = selectedId
        ? `?instance_id=${encodeURIComponent(selectedId)}`
        : '';
      return api<{
        ip?: string;
        port?: string;
        save?: string;
        latest_label?: string;
        host_ips?: string[];
      }>(`/api/config/server${qs}`);
    },
    enabled: enabled && !!selectedId,
  });

  const savesQuery = useQuery({
    queryKey: ['saves', selectedId],
    queryFn: async () => {
      try {
        const qs = selectedId
          ? `?instance_id=${encodeURIComponent(selectedId)}`
          : '';
        return await api<{ saves?: SaveRow[]; ok?: boolean; error?: string }>(
          `/api/saves${qs}`,
        );
      } catch {
        return { saves: [] as SaveRow[] };
      }
    },
    enabled: enabled && !!selectedId,
  });

  const latestLabel = configQuery.data?.latest_label || 'latest';
  const saves = savesQuery.data?.saves || [];
  const kind = resolveStatusKind(status);
  const running = kind === 'running';
  const autoRestarting = kind === 'auto_restarting';
  const busy =
    running || kind === 'starting' || kind === 'stopping' || autoRestarting;
  const maintLocked = kind === 'maintenance';
  const modJobRunning = !!status?.mod_job_running;

  useEffect(() => {
    if (prevKindRef.current !== kind) {
      prevKindRef.current = kind;
      statusStableSinceRef.current = Date.now();
    }
  }, [kind]);

  const inst = instances.find((x) => String(x.id) === selectedId);
  const cfg = configQuery.data;
  const hostIps = useMemo(() => {
    const list = cfg?.host_ips;
    return Array.isArray(list) ? list : [];
  }, [cfg?.host_ips]);

  // Keep launch save in sync when instances or config query updates
  const currentLaunchSave = inst?.launchSave || cfg?.save || latestLabel;
  useEffect(() => {
    if (currentLaunchSave) {
      setSave(String(currentLaunchSave));
    }
  }, [currentLaunchSave]);

  useEffect(() => {
    if (!selectedId) return;

    // Re-initialize network state only on instance change or initial data load
    if (lastLoadedIdRef.current !== selectedId || (!ip && !port)) {
      if (cfg || inst) {
        lastLoadedIdRef.current = selectedId;
        const nextIp = cfg?.ip
          ? String(cfg.ip).trim()
          : inst?.ip
            ? String(inst.ip).trim()
            : '0.0.0.0';
        const nextPort = cfg?.port
          ? String(cfg.port).trim()
          : inst?.port
            ? String(inst.port).trim()
            : '34197';
        setIp(nextIp || '0.0.0.0');
        setPort(nextPort || '34197');
      }
    }
  }, [cfg, inst, selectedId, ip, port]);

  const refreshLogs = useCallback(async () => {
    if (!enabled || !selectedId) return;
    const seq = ++logSeqRef.current;
    try {
      const qs = new URLSearchParams({ tail: '500', instance_id: selectedId });
      const j = await api<{
        lines?: string[];
        instance_log_disabled?: boolean;
      }>(`/api/logs?${qs}`);
      if (seq !== logSeqRef.current) return;
      pendingWsLinesRef.current = [];
      if (wsFlushRafRef.current !== null) {
        window.cancelAnimationFrame(wsFlushRafRef.current);
        wsFlushRafRef.current = null;
      }
      if (j.instance_log_disabled) {
        setLogLines([t('server_log_live_disabled')]);
        return;
      }
      setLogLines(Array.isArray(j.lines) ? j.lines.map(String) : []);
    } catch (e) {
      if (seq !== logSeqRef.current) return;
      if (notifyNetworkFetchError(t('console_label'), e, t)) return;
      setLogLines([resolveApiErrorMessage(e, t)]);
    }
  }, [enabled, selectedId, t]);

  useEffect(() => {
    pendingWsLinesRef.current = [];
    if (wsFlushRafRef.current !== null) {
      window.cancelAnimationFrame(wsFlushRafRef.current);
      wsFlushRafRef.current = null;
    }
  }, [selectedId, enabled]);

  useEffect(() => {
    return () => {
      pendingWsLinesRef.current = [];
      if (wsFlushRafRef.current !== null) {
        window.cancelAnimationFrame(wsFlushRafRef.current);
        wsFlushRafRef.current = null;
      }
    };
  }, []);

  // Buffer incoming WebSocket log bursts and flush once per animation frame
  const appendWsLogLine = useCallback((line: string) => {
    if (isDemoModeEnabled()) return;
    pendingWsLinesRef.current.push(line);
    if (wsFlushRafRef.current !== null) return;
    wsFlushRafRef.current = window.requestAnimationFrame(() => {
      wsFlushRafRef.current = null;
      const batch = pendingWsLinesRef.current;
      if (!batch.length) return;
      pendingWsLinesRef.current = [];
      setLogLines((prev) => {
        const next = prev.concat(batch);
        return next.length > 500 ? next.slice(-500) : next;
      });
    });
  }, []);

  // Subscribe to WS log_line events
  useSocketLogLines(enabled, appendWsLogLine);

  useEffect(() => {
    if (!enabled) return;
    const onDemoChanged = () => {
      void refreshLogs();
    };
    window.addEventListener(DEMO_MODE_EVENT, onDemoChanged);
    return () => window.removeEventListener(DEMO_MODE_EVENT, onDemoChanged);
  }, [enabled, refreshLogs]);

  // Initial load + fallback polling (reduced rate when WS is active)
  useEffect(() => {
    if (!enabled) return;
    void refreshLogs();

    const logPollMs = (): number => {
      // If WebSocket is connected, poll much less frequently (just as a safety net)
      if (isSocketConnected()) return 30_000;
      // Original polling logic when WS is not available
      if (kind === 'starting' || kind === 'stopping') return 450;
      if (
        kind === 'stopped' ||
        kind === 'error' ||
        kind === 'maintenance' ||
        kind === 'maintenance_manual'
      ) {
        return 10_000;
      }
      if (kind === 'running') {
        return Date.now() - statusStableSinceRef.current >= 5000 ? 10_000 : 450;
      }
      return 10_000;
    };

    let timer: number | undefined;
    const schedule = () => {
      timer = window.setTimeout(() => {
        void refreshLogs().finally(schedule);
      }, logPollMs());
    };
    schedule();
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [enabled, kind, refreshLogs]);

  const saveNetworkConfig = useCallback(
    async (targetIp?: string, targetPort?: string) => {
      const curIp = targetIp !== undefined ? targetIp : ip;
      const curPort = targetPort !== undefined ? targetPort : port;
      if (!isNetworkConfigValid(curIp, curPort)) return;
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      try {
        const j = await api<{ ok?: boolean; error?: string }>(
          '/api/config/server',
          {
            method: 'PUT',
            body: JSON.stringify({
              instance_id: selectedId || undefined,
              ip: resolveGameBindIp(curIp),
              port: curPort.trim(),
            }),
          },
        );
        if (j?.ok === false) {
          notifyErr(
            t('save_btn'),
            localizeInstanceError(j.error || 'error', t),
          );
        } else {
          await Promise.all([
            qc.invalidateQueries({ queryKey: ['instances'] }),
            qc.invalidateQueries({
              queryKey: ['config', 'server', selectedId],
            }),
          ]);
        }
      } catch (e) {
        notifyApiError(t('save_btn'), e, t);
      }
    },
    [ip, port, selectedId, qc, t],
  );

  const scheduleNetworkSave = useCallback(
    (targetIp?: string, targetPort?: string) => {
      const curIp = targetIp !== undefined ? targetIp : ip;
      const curPort = targetPort !== undefined ? targetPort : port;
      if (!isNetworkConfigValid(curIp, curPort)) return;
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void saveNetworkConfig(curIp, curPort);
      }, 1000);
    },
    [ip, port, saveNetworkConfig],
  );

  const saveStartupConfig = useCallback(
    async (targetIp?: string, targetPort?: string, targetSave?: string) => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const curIp = targetIp !== undefined ? targetIp : ip;
      const curPort = targetPort !== undefined ? targetPort : port;
      const curSave = targetSave !== undefined ? targetSave : save;
      const res = await api<{ ok?: boolean; error?: string }>(
        '/api/config/server',
        {
          method: 'PUT',
          body: JSON.stringify({
            instance_id: selectedId || undefined,
            ip: resolveGameBindIp(curIp),
            port: curPort.trim(),
            save: curSave,
          }),
        },
      );
      if (res?.ok !== false) {
        await Promise.all([
          qc.invalidateQueries({ queryKey: ['instances'] }),
          qc.invalidateQueries({ queryKey: ['config', 'server', selectedId] }),
        ]);
      }
      return res;
    },
    [ip, port, save, selectedId, qc],
  );

  const getEffectiveStatus = useCallback(
    (item: InstanceItem) => String(item.status || ''),
    [],
  );

  const start = useCallback(async () => {
    const ipErr = validateGameBindIp(ip);
    const portErr = validateGamePort(port);
    if (ipErr || portErr) {
      const msg =
        ipErr === 'invalid_ip'
          ? t('control_invalid_ip')
          : t('instances_error_invalid_port');
      notifyErr(t('start_btn'), msg);
      return;
    }
    if (
      isGamePortBusyByAnotherInstance(
        instances,
        selectedId,
        port,
        getEffectiveStatus,
      )
    ) {
      notifyErr(t('start_btn'), localizeInstanceError('port_in_use', t));
      return;
    }
    if (modJobRunning) {
      notifyWarn(t('start_btn'), t('mod_job_running_block_start'));
      return;
    }
    if (!saves.length && (save === latestLabel || save === 'latest')) {
      notifyWarn(t('start_btn'), t('cannot_start_no_save'));
      return;
    }
    const cfgResp = await saveStartupConfig();
    if (cfgResp?.ok === false)
      throw new Error(localizeInstanceError(cfgResp.error || 'save_failed', t));
    const r = await api<{ ok?: boolean; error?: string }>('/api/server/start', {
      method: 'POST',
      body: JSON.stringify({ instance_id: selectedId || undefined }),
    });
    if (r?.ok === false) throw new Error(String(r.error || 'start_failed'));
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['panel', 'status'] }),
      qc.invalidateQueries({ queryKey: ['instances'] }),
      qc.invalidateQueries({ queryKey: ['config', 'server', selectedId] }),
    ]);
  }, [
    instances,
    selectedId,
    ip,
    port,
    save,
    latestLabel,
    saves.length,
    saveStartupConfig,
    qc,
    t,
    getEffectiveStatus,
    modJobRunning,
  ]);

  const stop = useCallback(async () => {
    const r = await api<{ ok?: boolean; error?: string }>('/api/server/stop', {
      method: 'POST',
      body: JSON.stringify({ instance_id: selectedId || undefined }),
    });
    if (r?.ok === false) throw new Error(String(r.error || 'stop_failed'));
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['panel', 'status'] }),
      qc.invalidateQueries({ queryKey: ['instances'] }),
      qc.invalidateQueries({ queryKey: ['config', 'server', selectedId] }),
    ]);
  }, [qc, selectedId]);

  const cancelWatchdog = useCallback(async () => {
    try {
      const r = await api<{ ok?: boolean; error?: string }>(
        '/api/server/watchdog/cancel',
        {
          method: 'POST',
          body: JSON.stringify({ instance_id: selectedId || undefined }),
        },
      );
      if (r?.ok === false) {
        throw new Error(String(r.error || 'stop_failed'));
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['panel', 'status'] }),
        qc.invalidateQueries({ queryKey: ['instances'] }),
      ]);
    } catch (e) {
      notifyApiError(t('watchdog_cancel_btn'), e, t);
    }
  }, [qc, selectedId, t]);

  const kill = useCallback(async () => {
    const ok = await modConfirm(
      t('confirm_kill_msg'),
      t,
      t('confirm_kill_title'),
      {
        variant: 'danger',
        confirmLabel: t('kill_btn'),
        confirmIconName: 'kill',
      },
    );
    if (!ok) return;
    const r = await api<{ ok?: boolean; error?: string }>('/api/server/kill', {
      method: 'POST',
      body: JSON.stringify({ instance_id: selectedId || undefined }),
    });
    if (r?.ok === false) throw new Error(String(r.error || 'kill_failed'));
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['panel', 'status'] }),
      qc.invalidateQueries({ queryKey: ['instances'] }),
      qc.invalidateQueries({ queryKey: ['config', 'server', selectedId] }),
    ]);
  }, [qc, selectedId, t]);

  const saveGame = useCallback(async () => {
    const r = await api<{ ok?: boolean; error?: string }>('/api/server/save', {
      method: 'POST',
    });
    if (r?.ok === false) throw new Error(String(r.error || 'save_failed'));
  }, []);

  const backup = useCallback(async () => {
    const r = await api<{ ok?: boolean; error?: string }>(
      '/api/server/backup',
      { method: 'POST' },
    );
    if (r?.ok === false) throw new Error(String(r.error || 'backup_failed'));
  }, []);

  const restart = useCallback(async () => {
    try {
      const cfgResp = await saveStartupConfig();
      if (cfgResp?.ok === false)
        throw new Error(
          localizeInstanceError(cfgResp.error || 'save_failed', t),
        );
      const r = await api<{ ok?: boolean; error?: string }>(
        '/api/server/restart',
        {
          method: 'POST',
          body: JSON.stringify({ instance_id: selectedId || undefined }),
        },
      );
      if (r?.ok === false) throw new Error(String(r.error || 'restart_failed'));
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['panel', 'status'] }),
        qc.invalidateQueries({ queryKey: ['instances'] }),
        qc.invalidateQueries({ queryKey: ['config', 'server', selectedId] }),
      ]);
    } catch (e) {
      notifyApiError(t('restart_server_btn'), e, t);
    }
  }, [qc, selectedId, saveStartupConfig, t]);

  const sendRcon = useCallback(
    async (command: string) => {
      const text = command.trim();
      if (!text) return;
      if (!running) {
        setLogLines((prev) => {
          const next = [...prev, `[Error] ${t('server_not_running_msg')}`];
          return next.length > 500 ? next.slice(-500) : next;
        });
        return;
      }
      try {
        const r = await api<{
          ok?: boolean;
          error?: string;
          response?: string;
          output?: string;
        }>('/api/rcon', {
          method: 'POST',
          body: JSON.stringify({ command: text, source: 'console' }),
        });
        void qc.invalidateQueries({ queryKey: ['players'] });
        if (!isSocketConnected()) {
          if (r?.ok === false) {
            const errText = `${t('error_title')}: ${r.error || 'rcon_failed'}`;
            setLogLines((prev) => {
              const next = [...prev, `> ${text}`, `Error: ${errText}`];
              return next.length > 500 ? next.slice(-500) : next;
            });
          } else {
            const raw = (r.response || r.output || '').trim();
            const outputLines = raw ? raw.split(/\r?\n/) : [];
            setLogLines((prev) => {
              const next = [...prev, `> ${text}`, ...outputLines];
              return next.length > 500 ? next.slice(-500) : next;
            });
          }
        }
      } catch (e: unknown) {
        const errText = resolveApiErrorMessage(e, t);
        setLogLines((prev) => {
          const next = [...prev, `> ${text}`, `Error: ${errText}`];
          return next.length > 500 ? next.slice(-500) : next;
        });
      }
    },
    [running, t, qc],
  );

  const startStopLabel =
    running || kind === 'stopping' ? t('stop_btn') : t('start_btn');
  const showStopAction = running || kind === 'stopping';
  const startStopDisabled =
    maintLocked ||
    kind === 'starting' ||
    kind === 'stopping' ||
    (!showStopAction && modJobRunning) ||
    (!showStopAction && !isNetworkConfigValid(ip, port));

  const ipError = validateGameBindIp(ip);
  const portError = validateGamePort(port);
  const networkValid = ipError === null && portError === null;

  const toggleStartStop = useCallback(async () => {
    try {
      if (running || kind === 'stopping') await stop();
      else await start();
    } catch (e) {
      notifyApiError(startStopLabel, e, t);
    }
  }, [running, kind, stop, start, startStopLabel, t]);

  return {
    ip,
    setIp,
    hostIps,
    port,
    setPort,
    ipError,
    portError,
    networkValid,
    save,
    setSave,
    saves,
    latestLabel,
    busy,
    running,
    autoRestarting,
    watchdogAttempt: Number(status?.watchdog_attempt || 0),
    watchdogMaxAttempts: Number(status?.watchdog_max_attempts || 3),
    watchdogNextAt:
      typeof status?.watchdog_next_at === 'number'
        ? status.watchdog_next_at
        : null,
    maintLocked,
    modJobRunning,
    kind,
    startStopLabel,
    startStopDisabled,
    logLines,
    scheduleNetworkSave,
    saveNetworkConfig,
    saveStartupConfig,
    toggleStartStop,
    cancelWatchdog,
    kill,
    saveGame,
    backup,
    restart,
    sendRcon,
    reloadSaves: () => savesQuery.refetch(),
  };
}
