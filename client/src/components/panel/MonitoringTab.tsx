import { useCallback, useMemo, useState } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { IconActivity, IconAdjustmentsHorizontal } from '@tabler/icons-react';
import { api } from '../../api/client';
import { AppIcon } from '../AppIcon';
import { goToInstanceSettings } from '../../lib/goToServers';
import {
  TabLoadingPlaceholder,
  tabInitialLoad,
} from '../TabLoadingPlaceholder';
import { MonitoringSettingsModal } from './MonitoringSettingsModal';
import {
  loadMonitoringMetricsConfig,
  saveMonitoringMetricsConfig,
  isGameMetric,
  type MonitoringMetricConfigItem,
  type MonitoringMetricId,
} from '../../lib/monitoringConfig';
import type {
  CompanionLiveStatus,
  MetricPoint,
  MonitoringBannerMode,
  MonitoringTranslateFn,
  RangeOption,
} from './monitoring/monitoringTypes';
import { formatBytes, isMetricsModName } from './monitoring/monitoringUtils';
import { MonitoringLiveHeader } from './monitoring/MonitoringLiveHeader';
import { MetricChartCard } from './monitoring/MetricChartCard';
import { PollutionChartCard } from './monitoring/PollutionChartCard';
import { EvolutionChartCard } from './monitoring/EvolutionChartCard';

interface MonitoringTabProps {
  instanceId: string;
  serverRunning: boolean;
  collectGameMetrics?: boolean;
  onOpenMetricsModCard?: () => void;
  t: MonitoringTranslateFn;
}

export function MonitoringTab({
  instanceId,
  serverRunning,
  collectGameMetrics,
  onOpenMetricsModCard,
  t,
}: MonitoringTabProps) {
  const [range, setRange] = useState<RangeOption>('24h');
  const [spmMode, setSpmMode] = useState<'spm' | 'espm'>(() => {
    try {
      const saved = localStorage.getItem('fcc_monitoring_spm_mode');
      return saved === 'espm' ? 'espm' : 'spm';
    } catch {
      return 'spm';
    }
  });

  const handleSpmModeChange = (mode: 'spm' | 'espm') => {
    setSpmMode(mode);
    try {
      localStorage.setItem('fcc_monitoring_spm_mode', mode);
    } catch {
      /* ignore */
    }
  };

  const [gameTimeShowDays, setGameTimeShowDays] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('fcc_monitoring_gametime_days');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const toggleGameTimeDays = useCallback(() => {
    setGameTimeShowDays((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('fcc_monitoring_gametime_days', String(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [metricsConfig, setMetricsConfig] = useState<
    MonitoringMetricConfigItem[]
  >(() => loadMonitoringMetricsConfig());

  const handleMetricsConfigChange = (
    newConfig: MonitoringMetricConfigItem[],
  ) => {
    setMetricsConfig(newConfig);
    saveMonitoringMetricsConfig(newConfig);
  };

  // Query to fetch metrics
  const {
    data: metrics = [],
    isLoading,
    isPlaceholderData,
  } = useQuery<MetricPoint[]>({
    queryKey: ['metrics', instanceId, range],
    queryFn: () =>
      api<MetricPoint[]>(`/api/metrics/${instanceId}?range=${range}`),
    refetchInterval:
      range === '1h' || range === '6h' || range === '24h' ? 30000 : false, // Poll active ranges every 30s
    enabled: !!instanceId,
    placeholderData: keepPreviousData,
  });

  // Query to fetch live companion mod status (current research, progress, speed, paused)
  const { data: liveData } = useQuery<CompanionLiveStatus | null>({
    queryKey: ['metrics-live', instanceId],
    queryFn: () =>
      api<CompanionLiveStatus | null>(`/api/metrics/${instanceId}/live`),
    refetchInterval: serverRunning ? 5000 : false,
    enabled: !!instanceId && serverRunning,
  });

  // Query to check installed mods on the instance (works both when server is running and stopped)
  const { data: modListResponse } = useQuery<{
    data?: { mods?: Array<{ name?: string; enabled?: boolean }> };
  }>({
    queryKey: ['files', 'mod-list', instanceId],
    queryFn: () =>
      api<{ data?: { mods?: Array<{ name?: string; enabled?: boolean }> } }>(
        `/api/files/mod-list?instance_id=${instanceId}`,
      ),
    enabled: !!instanceId,
  });

  const { data: instancesData } = useQuery<{
    items?: Array<{ id: string; collectGameMetrics?: boolean }>;
  }>({
    queryKey: ['instances'],
    queryFn: () =>
      api<{ items?: Array<{ id: string; collectGameMetrics?: boolean }> }>(
        '/api/instances',
      ),
    enabled: typeof collectGameMetrics !== 'boolean' && !!instanceId,
  });

  const isMetricsDisabledInSettings = useMemo(() => {
    if (typeof collectGameMetrics === 'boolean') {
      return !collectGameMetrics;
    }
    const list = instancesData?.items;
    if (Array.isArray(list)) {
      const found = list.find((x) => String(x.id) === instanceId);
      if (found && typeof found.collectGameMetrics === 'boolean') {
        return !found.collectGameMetrics;
      }
    }
    return false;
  }, [collectGameMetrics, instancesData, instanceId]);

  const metricsModEntry = useMemo(() => {
    const list = modListResponse?.data?.mods;
    if (!Array.isArray(list)) return undefined;
    return list.find((m) => m && isMetricsModName(m.name));
  }, [modListResponse]);

  const isModInstalled = Boolean(metricsModEntry);
  const isModDisabled = Boolean(
    metricsModEntry ? metricsModEntry.enabled === false : liveData?.disabled,
  );

  const showLiveWidget = Boolean(
    serverRunning && liveData?.active && !isModDisabled,
  );

  const bannerMode = useMemo<MonitoringBannerMode>(() => {
    if (showLiveWidget) return null;
    if (!isModInstalled) return 'uninstalled';
    if (isModDisabled) return 'disabled';
    if (!serverRunning) return 'server_stopped';
    if (!liveData?.active) return 'waiting_data';
    return null;
  }, [
    showLiveWidget,
    isModInstalled,
    isModDisabled,
    serverRunning,
    liveData?.active,
  ]);

  const hasGameMetrics = useMemo(() => {
    if (liveData?.active && !isModDisabled) return true;
    return metrics.some(
      (m) =>
        (m.spm ?? 0) > 0 ||
        (m.espm ?? 0) > 0 ||
        (m.evolution ?? 0) > 0 ||
        (m.evolutionGleba ?? 0) > 0 ||
        (m.pollution ?? 0) > 0 ||
        (m.pollutionGleba ?? 0) > 0 ||
        (m.pollutionTotal ?? 0) > 0,
    );
  }, [liveData?.active, isModDisabled, metrics]);

  const visibleMetrics = useMemo(() => {
    return metricsConfig.filter(
      (item) => item.enabled && (!isGameMetric(item.id) || hasGameMetrics),
    );
  }, [metricsConfig, hasGameMetrics]);

  const initialLoading = tabInitialLoad(isLoading, metrics.length > 0);

  const rangeButtons: { key: RangeOption; label: string }[] = [
    { key: '1h', label: t('range_1h') },
    { key: '6h', label: t('range_6h') },
    { key: '24h', label: t('range_24h') },
    { key: '7d', label: t('range_7d') },
    { key: '30d', label: t('range_30d') },
    { key: '90d', label: t('range_90d') },
    { key: '180d', label: t('range_180d') },
    { key: '365d', label: t('range_365d') },
  ];

  const renderChart = (id: MonitoringMetricId) => {
    switch (id) {
      case 'cpu':
        return (
          <MetricChartCard
            key="cpu"
            title={t('metric_cpu_usage')}
            icon={
              <AppIcon
                name="cpu"
                size={18}
                style={{ color: 'var(--mantine-color-blue-filled)' }}
              />
            }
            metrics={metrics}
            metricKey="cpu"
            yMaxDefault={100}
            color="var(--mantine-color-blue-filled)"
            gradientId="gradCpu"
            valueFormatter={(v) => `${v.toFixed(1)}%`}
            showMax={range !== '1h' && range !== '6h' && range !== '24h'}
            t={t}
            range={range}
            isUpdating={isPlaceholderData}
          />
        );

      case 'memory':
        return (
          <MetricChartCard
            key="memory"
            title={t('metric_memory_usage')}
            icon={
              <AppIcon
                name="memory"
                size={18}
                style={{ color: 'var(--mantine-color-orange-filled)' }}
              />
            }
            metrics={metrics}
            metricKey="memory"
            yMaxDefault={1024 * 1024 * 1024} // 1 GB in bytes
            color="var(--mantine-color-orange-filled)"
            gradientId="gradMemory"
            valueFormatter={(v) => formatBytes(v)}
            showMax={range !== '1h' && range !== '6h' && range !== '24h'}
            t={t}
            range={range}
            isUpdating={isPlaceholderData}
          />
        );

      case 'ups':
        return (
          <MetricChartCard
            key="ups"
            title={t('metric_ups')}
            icon={
              <IconActivity
                size={18}
                color="var(--mantine-color-yellow-filled)"
              />
            }
            metrics={metrics}
            metricKey="ups"
            yMaxDefault={60}
            color="var(--mantine-color-yellow-filled)"
            gradientId="gradUps"
            valueFormatter={(v) => `${v.toFixed(1)}`}
            showMin={range !== '1h' && range !== '6h' && range !== '24h'}
            t={t}
            range={range}
            isUpdating={isPlaceholderData}
          />
        );

      case 'spm':
        return (
          <MetricChartCard
            key="spm"
            title={spmMode === 'espm' ? t('metric_espm') : t('metric_spm')}
            icon={
              <AppIcon
                name="science"
                size={18}
                style={{
                  color:
                    spmMode === 'espm'
                      ? 'var(--mantine-color-grape-filled, #cc5de8)'
                      : 'var(--mantine-color-cyan-filled)',
                }}
              />
            }
            headerRight={
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  background: 'var(--mantine-color-dark-8, rgba(0, 0, 0, 0.4))',
                  border:
                    '1px solid var(--mantine-color-dark-4, rgba(255, 255, 255, 0.1))',
                  borderRadius: '5px',
                  padding: '2px',
                  gap: '2px',
                }}
              >
                <button
                  type="button"
                  style={{
                    border: 'none',
                    padding: '2px 8px',
                    minHeight: 'unset',
                    height: '22px',
                    lineHeight: '18px',
                    borderRadius: '4px',
                    fontSize: '0.73rem',
                    fontWeight: spmMode === 'spm' ? 700 : 500,
                    background:
                      spmMode === 'spm'
                        ? 'var(--mantine-color-cyan-filled, #15aabf)'
                        : 'transparent',
                    color:
                      spmMode === 'spm'
                        ? '#fff'
                        : 'var(--mantine-color-dimmed)',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                  onClick={() => handleSpmModeChange('spm')}
                >
                  {t('metric_spm')}
                </button>
                <button
                  type="button"
                  style={{
                    border: 'none',
                    padding: '2px 8px',
                    minHeight: 'unset',
                    height: '22px',
                    lineHeight: '18px',
                    borderRadius: '4px',
                    fontSize: '0.73rem',
                    fontWeight: spmMode === 'espm' ? 700 : 500,
                    background:
                      spmMode === 'espm'
                        ? 'var(--mantine-color-grape-filled, #cc5de8)'
                        : 'transparent',
                    color:
                      spmMode === 'espm'
                        ? '#fff'
                        : 'var(--mantine-color-dimmed)',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                  onClick={() => handleSpmModeChange('espm')}
                >
                  {t('metric_espm')}
                </button>
              </div>
            }
            metrics={metrics}
            metricKey={spmMode}
            yMaxDefault={100}
            color={
              spmMode === 'espm'
                ? 'var(--mantine-color-grape-filled, #cc5de8)'
                : 'var(--mantine-color-cyan-filled)'
            }
            gradientId={spmMode === 'espm' ? 'gradEspm' : 'gradSpm'}
            valueFormatter={(v) => `${Math.round(v)}`}
            showMax={range !== '1h' && range !== '6h' && range !== '24h'}
            t={t}
            range={range}
            isUpdating={isPlaceholderData}
          />
        );

      case 'players':
        return (
          <MetricChartCard
            key="players"
            title={t('metric_players_online')}
            icon={
              <AppIcon
                name="users"
                size={18}
                style={{ color: 'var(--mantine-color-green-filled)' }}
              />
            }
            metrics={metrics}
            metricKey="players"
            yMaxDefault={5}
            color="var(--mantine-color-green-filled)"
            gradientId="gradPlayers"
            valueFormatter={(v) => `${Math.round(v)}`}
            t={t}
            range={range}
            isUpdating={isPlaceholderData}
          />
        );

      case 'saveSize':
        return (
          <MetricChartCard
            key="saveSize"
            title={t('metric_save_size')}
            icon={
              <AppIcon
                name="save"
                size={18}
                style={{ color: 'var(--mantine-color-pink-filled)' }}
              />
            }
            metrics={metrics}
            metricKey="saveSize"
            yMaxDefault={1024 * 1024} // 1 MB in bytes
            color="var(--mantine-color-pink-filled)"
            gradientId="gradSaveSize"
            valueFormatter={(v) => formatBytes(v)}
            showMax={range !== '1h' && range !== '6h' && range !== '24h'}
            t={t}
            range={range}
            isUpdating={isPlaceholderData}
          />
        );

      case 'evolution':
        return (
          <EvolutionChartCard
            key="evolution"
            metrics={metrics}
            range={range}
            isUpdating={isPlaceholderData}
            t={t}
          />
        );

      case 'pollution':
        return (
          <PollutionChartCard
            key="pollution"
            metrics={metrics}
            range={range}
            isUpdating={isPlaceholderData}
            t={t}
            livePollution={liveData?.pollution}
          />
        );
    }
  };

  return (
    <div
      id="tabPanelMonitoring"
      className="tab-panel tab-panel--active monitoring-tab"
      role="tabpanel"
      aria-labelledby="tabBtnMonitoring"
    >
      <div
        className="monitoring-tab__header"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '20px',
          flexWrap: 'wrap',
          gap: '16px',
        }}
      >
        <MonitoringLiveHeader
          showLiveWidget={showLiveWidget}
          liveData={liveData}
          isModDisabled={isModDisabled}
          gameTimeShowDays={gameTimeShowDays}
          onToggleGameTimeDays={toggleGameTimeDays}
          bannerMode={bannerMode}
          onOpenMetricsModCard={onOpenMetricsModCard}
          t={t}
        />
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
          }}
        >
          <div
            className="monitoring-range-picker"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px',
              borderRadius: '7px',
              height: '32px',
              boxSizing: 'border-box',
              background:
                'color-mix(in srgb, var(--bg-main) 60%, var(--bg-widget) 40%)',
              border:
                '1px solid color-mix(in srgb, var(--border-dark) 85%, transparent)',
              boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, 0.25)',
            }}
          >
            {rangeButtons.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`btn btn--compact monitoring-range-btn ${
                  range === opt.key ? 'monitoring-range-btn--active' : ''
                }`}
                style={{
                  position: 'relative',
                  minHeight: '26px',
                  height: '26px',
                  padding: '0 10px',
                  fontSize: '0.82rem',
                  fontWeight: range === opt.key ? 700 : 500,
                  borderRadius: '5px',
                  cursor: 'pointer',
                  border:
                    range === opt.key
                      ? '1px solid color-mix(in srgb, var(--accent) 55%, transparent)'
                      : '1px solid color-mix(in srgb, var(--border-dark) 75%, transparent)',
                  background:
                    range === opt.key
                      ? 'color-mix(in srgb, var(--accent) 22%, var(--bg-widget) 78%)'
                      : 'color-mix(in srgb, var(--bg-main) 35%, var(--bg-widget) 65%)',
                  color: range === opt.key ? 'var(--accent)' : 'var(--text)',
                  boxShadow:
                    range === opt.key
                      ? '0 1px 3px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.1)'
                      : '0 1px 2px rgba(0, 0, 0, 0.18)',
                  transition:
                    'background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease, box-shadow 0.16s ease',
                }}
                onClick={() => setRange(opt.key)}
              >
                <span style={{ position: 'relative', zIndex: 2 }}>
                  {opt.label}
                </span>
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => setSettingsOpen(true)}
            title={t('monitoring_settings_btn')}
            style={{
              height: '32px',
              minHeight: '32px',
              padding: '0 12px',
              boxSizing: 'border-box',
            }}
          >
            <IconAdjustmentsHorizontal size={16} />
            <span>{t('monitoring_settings_btn')}</span>
          </button>
        </div>
      </div>

      {initialLoading ? (
        <TabLoadingPlaceholder
          variant="dashboard"
          label={t('tab_data_loading')}
        />
      ) : metrics.length === 0 ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '300px',
            background: 'var(--mantine-color-dark-7)',
            borderRadius: '8px',
            border: '1px dashed var(--mantine-color-dark-4)',
            padding: '28px 24px',
            color: 'var(--mantine-color-dimmed)',
          }}
        >
          <span style={{ fontSize: '1.1rem', marginBottom: '8px' }}>
            {t('no_metrics_title')}
          </span>
          <span
            style={{
              fontSize: '0.85rem',
              textAlign: 'center',
              maxWidth: '420px',
            }}
          >
            {t('no_metrics_desc')}
          </span>
          {isMetricsDisabledInSettings && (
            <div
              style={{
                marginTop: '16px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <span
                style={{
                  fontSize: '0.85rem',
                  color: 'var(--mantine-color-dimmed)',
                  textAlign: 'center',
                  maxWidth: '420px',
                }}
              >
                {t('no_metrics_disabled_in_settings')}
              </span>
              <button
                type="button"
                className="btn btn--secondary btn--compact"
                onClick={() => goToInstanceSettings(instanceId)}
                title={t('no_metrics_open_settings_btn')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 14px',
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  borderRadius: '6px',
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(255, 255, 255, 0.12)',
                  color: 'var(--mantine-color-text)',
                  cursor: 'pointer',
                  transition: 'background 0.2s, border-color 0.2s',
                }}
              >
                <AppIcon name="edit" size={15} />
                <span>{t('no_metrics_open_settings_btn')}</span>
              </button>
            </div>
          )}
        </div>
      ) : visibleMetrics.length === 0 ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '280px',
            background: 'var(--mantine-color-dark-7)',
            borderRadius: '8px',
            border: '1px dashed var(--mantine-color-dark-4)',
            padding: '32px 24px',
            color: 'var(--mantine-color-dimmed)',
          }}
        >
          <div
            style={{
              width: '48px',
              height: '48px',
              borderRadius: '50%',
              background: 'rgba(255, 255, 255, 0.04)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: '14px',
            }}
          >
            <IconAdjustmentsHorizontal
              size={24}
              style={{
                opacity: 0.6,
                color: 'var(--mantine-color-blue-filled)',
              }}
            />
          </div>
          <span
            style={{
              fontSize: '1.05rem',
              fontWeight: 600,
              marginBottom: '6px',
              color: 'var(--mantine-color-text)',
            }}
          >
            {t('monitoring_settings_all_hidden')}
          </span>
          <span
            style={{
              fontSize: '0.85rem',
              textAlign: 'center',
              maxWidth: '420px',
              marginBottom: '16px',
            }}
          >
            {t('monitoring_settings_all_hidden_desc')}
          </span>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => setSettingsOpen(true)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <IconAdjustmentsHorizontal size={16} />
            <span>{t('monitoring_settings_btn')}</span>
          </button>
        </div>
      ) : (
        <div className="monitoring-grid">
          {visibleMetrics.map((item) => renderChart(item.id))}
        </div>
      )}

      <MonitoringSettingsModal
        open={settingsOpen}
        config={metricsConfig}
        onChange={handleMetricsConfigChange}
        onClose={() => setSettingsOpen(false)}
        hasGameMetrics={hasGameMetrics}
        isModDisabled={isModDisabled}
        t={t}
      />
    </div>
  );
}
