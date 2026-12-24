import {
  memo,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { motion } from 'motion/react';
import { IconCloudFog } from '@tabler/icons-react';
import type {
  CompanionLiveStatus,
  MetricPoint,
  MonitoringTranslateFn,
  RangeOption,
} from './monitoringTypes';

export interface PollutionChartCardProps {
  metrics: MetricPoint[];
  range: RangeOption;
  isUpdating?: boolean;
  t: MonitoringTranslateFn;
  livePollution?: CompanionLiveStatus['pollution'];
}

export const PollutionChartCard = memo(function PollutionChartCard({
  metrics,
  range,
  isUpdating = false,
  t,
  livePollution,
}: PollutionChartCardProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [surfaceFilter, setSurfaceFilter] = useState<
    'all' | 'nauvis' | 'gleba'
  >('all');
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });

  const showMax = range !== '1h' && range !== '6h' && range !== '24h';

  // Latest metrics for header badge highlight
  const latestMetric = useMemo(() => {
    if (metrics.length === 0) return null;
    return metrics[metrics.length - 1];
  }, [metrics]);

  const latestStats = useMemo(() => {
    if (!latestMetric && !livePollution) return null;
    const nProd = Number(livePollution?.nauvis ?? latestMetric?.pollution ?? 0);
    const nAbs = Number(
      livePollution?.nauvis_absorbed ?? latestMetric?.pollutionAbsorbed ?? 0,
    );
    const gProd = Number(
      livePollution?.gleba ?? latestMetric?.pollutionGleba ?? 0,
    );
    const gAbs = Number(
      livePollution?.gleba_absorbed ??
        latestMetric?.pollutionGlebaAbsorbed ??
        0,
    );

    const nauvisTotal =
      typeof livePollution?.nauvis_total === 'number'
        ? livePollution.nauvis_total
        : Number(latestMetric?.pollutionTotal ?? 0);
    const glebaTotal =
      typeof livePollution?.gleba_total === 'number'
        ? livePollution.gleba_total
        : Number(latestMetric?.pollutionGlebaTotal ?? 0);

    let activeProd = 0;
    let activeAbs = 0;
    let activeTotal = 0;
    if (surfaceFilter === 'nauvis') {
      activeProd = nProd;
      activeAbs = nAbs;
      activeTotal = nauvisTotal;
    } else if (surfaceFilter === 'gleba') {
      activeProd = gProd;
      activeAbs = gAbs;
      activeTotal = glebaTotal;
    } else {
      activeProd = nProd + gProd;
      activeAbs = nAbs + gAbs;
      activeTotal = nauvisTotal + glebaTotal;
    }

    const diff = activeProd - activeAbs;
    return {
      nauvisTotal,
      glebaTotal,
      activeTotal,
      diff,
      isAccumulating: diff > 0,
      isCleaning: diff < 0,
    };
  }, [latestMetric, livePollution, surfaceFilter]);

  // Compute Y-scale maximum across visible surfaces
  const yMax = useMemo(() => {
    let max = 0.1;
    metrics.forEach((m) => {
      if (surfaceFilter === 'all' || surfaceFilter === 'nauvis') {
        const np = Number(m.pollution ?? 0);
        const na = Number(m.pollutionAbsorbed ?? 0);
        const npm =
          showMax && m.pollutionMax !== undefined ? Number(m.pollutionMax) : np;
        const nam =
          showMax && m.pollutionAbsorbedMax !== undefined
            ? Number(m.pollutionAbsorbedMax)
            : na;
        max = Math.max(max, np, na, npm, nam);
      }
      if (surfaceFilter === 'all' || surfaceFilter === 'gleba') {
        const gp = Number(m.pollutionGleba ?? 0);
        const ga = Number(m.pollutionGlebaAbsorbed ?? 0);
        const gpm =
          showMax && m.pollutionGlebaMax !== undefined
            ? Number(m.pollutionGlebaMax)
            : gp;
        const gam =
          showMax && m.pollutionGlebaAbsorbedMax !== undefined
            ? Number(m.pollutionGlebaAbsorbedMax)
            : ga;
        max = Math.max(max, gp, ga, gpm, gam);
      }
    });
    return Math.max(100, max) * 1.15;
  }, [metrics, surfaceFilter, showMax]);

  // Chart coordinates calculations
  const width = 1000;
  const height = 180;
  const paddingLeft = 110;
  const paddingRight = 45;
  const paddingTop = 15;
  const paddingBottom = 35;

  const chartWidth = width - paddingLeft - paddingRight;
  const chartHeight = height - paddingTop - paddingBottom;

  const targetPointsCount = 120;

  const resampledMetrics = useMemo(() => {
    if (metrics.length === 0) return [];
    if (metrics.length === 1) {
      return Array.from({ length: targetPointsCount }, () => ({
        ...metrics[0],
      }));
    }

    const result: MetricPoint[] = [];
    for (let i = 0; i < targetPointsCount; i++) {
      const progress = i / (targetPointsCount - 1);
      const rawIndex = progress * (metrics.length - 1);
      const indexLow = Math.floor(rawIndex);
      const indexHigh = Math.ceil(rawIndex);
      const weight = rawIndex - indexLow;

      const pLow = metrics[indexLow];
      const pHigh = metrics[indexHigh];

      const pollution =
        (pLow.pollution ?? 0) +
        ((pHigh.pollution ?? 0) - (pLow.pollution ?? 0)) * weight;
      const pollutionAbsorbed =
        (pLow.pollutionAbsorbed ?? 0) +
        ((pHigh.pollutionAbsorbed ?? 0) - (pLow.pollutionAbsorbed ?? 0)) *
          weight;
      const pollutionGleba =
        (pLow.pollutionGleba ?? 0) +
        ((pHigh.pollutionGleba ?? 0) - (pLow.pollutionGleba ?? 0)) * weight;
      const pollutionGlebaAbsorbed =
        (pLow.pollutionGlebaAbsorbed ?? 0) +
        ((pHigh.pollutionGlebaAbsorbed ?? 0) -
          (pLow.pollutionGlebaAbsorbed ?? 0)) *
          weight;

      const timestamp = weight < 0.5 ? pLow.timestamp : pHigh.timestamp;

      result.push({
        timestamp,
        cpu: 0,
        memory: 0,
        players: 0,
        ups: 0,
        saveSize: 0,
        spm: 0,
        pollution,
        pollutionAbsorbed,
        pollutionGleba,
        pollutionGlebaAbsorbed,
      });
    }
    return result;
  }, [metrics, targetPointsCount]);

  const timeWindow = useMemo(() => {
    const right =
      metrics.length > 0
        ? new Date(metrics[metrics.length - 1].timestamp)
        : new Date();
    let leftMs = 24 * 60 * 60 * 1000;
    switch (range) {
      case '1h':
        leftMs = 1 * 60 * 60 * 1000;
        break;
      case '6h':
        leftMs = 6 * 60 * 60 * 1000;
        break;
      case '24h':
        leftMs = 24 * 60 * 60 * 1000;
        break;
      case '7d':
        leftMs = 7 * 24 * 60 * 60 * 1000;
        break;
      case '30d':
        leftMs = 30 * 24 * 60 * 60 * 1000;
        break;
      case '90d':
        leftMs = 90 * 24 * 60 * 60 * 1000;
        break;
      case '180d':
        leftMs = 180 * 24 * 60 * 60 * 1000;
        break;
      case '365d':
        leftMs = 365 * 24 * 60 * 60 * 1000;
        break;
    }
    const left = new Date(right.getTime() - leftMs);
    return { left, right, duration: leftMs };
  }, [range, metrics]);

  const points = useMemo(() => {
    const { left, duration } = timeWindow;
    return resampledMetrics.map((m) => {
      const itemTime = new Date(m.timestamp).getTime();
      const relativeTime = itemTime - left.getTime();
      const ratio =
        duration > 0 ? Math.max(0, Math.min(1, relativeTime / duration)) : 0;
      const x = paddingLeft + ratio * chartWidth;

      const np = Number(m.pollution ?? 0);
      const na = Number(m.pollutionAbsorbed ?? 0);
      const gp = Number(m.pollutionGleba ?? 0);
      const ga = Number(m.pollutionGlebaAbsorbed ?? 0);

      const yNauvisProd = height - paddingBottom - (np / yMax) * chartHeight;
      const yNauvisAbs = height - paddingBottom - (na / yMax) * chartHeight;
      const yGlebaProd = height - paddingBottom - (gp / yMax) * chartHeight;
      const yGlebaAbs = height - paddingBottom - (ga / yMax) * chartHeight;

      return {
        x,
        yNauvisProd,
        yNauvisAbs,
        yGlebaProd,
        yGlebaAbs,
        raw: m,
      };
    });
  }, [resampledMetrics, yMax, chartWidth, chartHeight, timeWindow]);

  const nauvisProdPath = useMemo(
    () =>
      points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.yNauvisProd}`)
        .join(' '),
    [points],
  );
  const nauvisAbsPath = useMemo(
    () =>
      points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.yNauvisAbs}`)
        .join(' '),
    [points],
  );
  const glebaProdPath = useMemo(
    () =>
      points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.yGlebaProd}`)
        .join(' '),
    [points],
  );
  const glebaAbsPath = useMemo(
    () =>
      points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.yGlebaAbs}`)
        .join(' '),
    [points],
  );

  const nauvisAreaPath = useMemo(() => {
    if (points.length === 0) return '';
    const first = points[0];
    const last = points[points.length - 1];
    return `${nauvisProdPath} L ${last.x} ${height - paddingBottom} L ${first.x} ${height - paddingBottom} Z`;
  }, [points, nauvisProdPath]);

  const glebaAreaPath = useMemo(() => {
    if (points.length === 0) return '';
    const first = points[0];
    const last = points[points.length - 1];
    return `${glebaProdPath} L ${last.x} ${height - paddingBottom} L ${first.x} ${height - paddingBottom} Z`;
  }, [points, glebaProdPath]);

  function handleMouseMove(ev: ReactMouseEvent<SVGSVGElement, MouseEvent>) {
    if (!containerRef.current || points.length === 0) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    const mouseX = ((ev.clientX - rect.left) / rect.width) * width;

    let nearestIdx = 0;
    let minDiff = Infinity;
    points.forEach((p, idx) => {
      const diff = Math.abs(p.x - mouseX);
      if (diff < minDiff) {
        minDiff = diff;
        nearestIdx = idx;
      }
    });

    setHoverIndex(nearestIdx);

    const containerRect = containerRef.current.getBoundingClientRect();
    const isRightHalf =
      ev.clientX - containerRect.left > containerRect.width / 2;
    const tooltipX = isRightHalf
      ? ev.clientX - containerRect.left - 230
      : ev.clientX - containerRect.left + 15;
    const tooltipY = ev.clientY - containerRect.top - 70;
    setTooltipPos({ x: tooltipX, y: tooltipY });
  }

  // Time labels for X axis
  const gridTicks = 5;
  const timeLabels = useMemo(() => {
    const { left, duration } = timeWindow;
    const labels = [];
    for (let i = 0; i < gridTicks; i++) {
      const ratio = i / (gridTicks - 1);
      const tickTime = new Date(left.getTime() + ratio * duration);

      let text = '';
      if (range === '1h' || range === '6h' || range === '24h') {
        text = tickTime.toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });
      } else if (
        range === '7d' ||
        range === '30d' ||
        range === '90d' ||
        range === '180d'
      ) {
        text = tickTime.toLocaleDateString([], {
          day: '2-digit',
          month: '2-digit',
        });
      } else {
        text = tickTime.toLocaleDateString([], {
          month: 'short',
          year: '2-digit',
        });
      }

      const x = paddingLeft + ratio * chartWidth;
      labels.push({ x, text });
    }
    return labels;
  }, [timeWindow, range, chartWidth]);

  const activePoint = hoverIndex !== null ? points[hoverIndex] : null;

  const showNauvis = surfaceFilter === 'all' || surfaceFilter === 'nauvis';
  const showGleba = surfaceFilter === 'all' || surfaceFilter === 'gleba';

  return (
    <section
      className="players-tab__card"
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        background: 'var(--mantine-color-dark-7)',
        border: '1px solid var(--mantine-color-dark-4)',
        borderRadius: '8px',
        padding: '16px',
        opacity: isUpdating ? 0.6 : 1,
        transition: 'opacity 0.35s cubic-bezier(0.16, 1, 0.3, 1)',
      }}
    >
      <header
        className="players-tab__card-header"
        style={{
          marginBottom: '12px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                color: 'var(--mantine-color-grape-filled)',
                flexShrink: 0,
              }}
            >
              <IconCloudFog size={18} />
            </span>
            <h3
              className="players-tab__card-title"
              style={{
                margin: 0,
                fontSize: '1rem',
                fontWeight: 600,
                color: 'var(--mantine-color-text)',
              }}
            >
              {t('metric_pollution')}
            </h3>
          </div>

          {/* Current total surface pollution */}
          {latestStats && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '3px 10px',
                borderRadius: '12px',
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                fontSize: '0.75rem',
                fontWeight: 600,
              }}
            >
              <span
                style={{
                  color:
                    surfaceFilter === 'gleba'
                      ? 'var(--mantine-color-teal-light-color, #63e6be)'
                      : 'var(--mantine-color-grape-light-color, #e599f7)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    backgroundColor:
                      surfaceFilter === 'gleba'
                        ? 'var(--mantine-color-teal-filled)'
                        : 'var(--mantine-color-grape-filled)',
                  }}
                />
                {surfaceFilter === 'all'
                  ? `${t('metric_pollution_total')}: ${Math.round(latestStats.activeTotal).toLocaleString()}`
                  : surfaceFilter === 'nauvis'
                    ? `${t('metric_pollution_nauvis')}: ${Math.round(latestStats.nauvisTotal).toLocaleString()}`
                    : `${t('metric_pollution_gleba')}: ${Math.round(latestStats.glebaTotal).toLocaleString()}`}
              </span>
            </div>
          )}

          {/* Highlight: Which is greater (Production vs Absorption) */}
          {latestStats && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '3px 10px',
                borderRadius: '12px',
                background: latestStats.isAccumulating
                  ? 'rgba(204, 93, 232, 0.15)'
                  : latestStats.isCleaning
                    ? 'rgba(32, 201, 151, 0.15)'
                    : 'rgba(255, 255, 255, 0.06)',
                border: `1px solid ${
                  latestStats.isAccumulating
                    ? 'rgba(204, 93, 232, 0.35)'
                    : latestStats.isCleaning
                      ? 'rgba(32, 201, 151, 0.35)'
                      : 'rgba(255, 255, 255, 0.1)'
                }`,
                color: latestStats.isAccumulating
                  ? 'var(--mantine-color-grape-light-color, #e599f7)'
                  : latestStats.isCleaning
                    ? 'var(--mantine-color-teal-light-color, #63e6be)'
                    : 'var(--mantine-color-dimmed)',
                fontSize: '0.75rem',
                fontWeight: 600,
              }}
            >
              <span>
                {latestStats.isAccumulating
                  ? '▲'
                  : latestStats.isCleaning
                    ? '▼'
                    : '•'}
              </span>
              <span>
                {latestStats.isAccumulating
                  ? `${t('metric_pollution_accumulating')}: +${Math.round(latestStats.diff).toLocaleString()} /мин`
                  : latestStats.isCleaning
                    ? `${t('metric_pollution_cleaning')}: -${Math.round(Math.abs(latestStats.diff)).toLocaleString()} /мин`
                    : `${t('metric_pollution_net')}: 0 /мин`}
              </span>
            </div>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          {/* Surface Filter Controls: Click Nauvis or Gleba to show only them */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '3px',
              background: 'var(--mantine-color-dark-8)',
              padding: '3px',
              borderRadius: '6px',
              border: '1px solid var(--mantine-color-dark-5)',
            }}
          >
            <button
              type="button"
              onClick={() => setSurfaceFilter('all')}
              style={{
                background:
                  surfaceFilter === 'all'
                    ? 'var(--mantine-color-dark-5)'
                    : 'transparent',
                color:
                  surfaceFilter === 'all'
                    ? '#fff'
                    : 'var(--mantine-color-dimmed)',
                border: 'none',
                borderRadius: '4px',
                padding: '3px 10px',
                fontSize: '0.78rem',
                fontWeight: surfaceFilter === 'all' ? 600 : 500,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
            >
              {t('metric_pollution_all')}
            </button>
            <button
              type="button"
              onClick={() =>
                setSurfaceFilter((prev) =>
                  prev === 'nauvis' ? 'all' : 'nauvis',
                )
              }
              style={{
                background:
                  surfaceFilter === 'nauvis'
                    ? 'rgba(204, 93, 232, 0.2)'
                    : 'transparent',
                color:
                  surfaceFilter === 'nauvis'
                    ? '#e599f7'
                    : 'var(--mantine-color-dimmed)',
                border:
                  surfaceFilter === 'nauvis'
                    ? '1px solid rgba(204, 93, 232, 0.45)'
                    : '1px solid transparent',
                borderRadius: '4px',
                padding: '3px 10px',
                fontSize: '0.78rem',
                fontWeight: surfaceFilter === 'nauvis' ? 600 : 500,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
            >
              {t('metric_evolution_nauvis')}
            </button>
            <button
              type="button"
              onClick={() =>
                setSurfaceFilter((prev) => (prev === 'gleba' ? 'all' : 'gleba'))
              }
              style={{
                background:
                  surfaceFilter === 'gleba'
                    ? 'rgba(255, 146, 43, 0.2)'
                    : 'transparent',
                color:
                  surfaceFilter === 'gleba'
                    ? '#ffc078'
                    : 'var(--mantine-color-dimmed)',
                border:
                  surfaceFilter === 'gleba'
                    ? '1px solid rgba(255, 146, 43, 0.45)'
                    : '1px solid transparent',
                borderRadius: '4px',
                padding: '3px 10px',
                fontSize: '0.78rem',
                fontWeight: surfaceFilter === 'gleba' ? 600 : 500,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
            >
              {t('metric_evolution_gleba')}
            </button>
          </div>
        </div>
      </header>

      {/* Interactive Legend with click actions to filter */}
      <div
        style={{
          display: 'flex',
          gap: '14px',
          alignItems: 'center',
          flexWrap: 'wrap',
          marginBottom: '8px',
          fontSize: '0.78rem',
        }}
      >
        {showNauvis && (
          <>
            <button
              type="button"
              onClick={() =>
                setSurfaceFilter((prev) =>
                  prev === 'nauvis' ? 'all' : 'nauvis',
                )
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                padding: 0,
                color: 'var(--mantine-color-text)',
              }}
            >
              <span
                style={{
                  width: 14,
                  height: 3,
                  borderRadius: 2,
                  backgroundColor: 'var(--mantine-color-grape-filled)',
                  display: 'inline-block',
                }}
              />
              <span>
                {t('metric_evolution_nauvis')} (
                {t('metric_pollution_production')})
              </span>
            </button>
            <button
              type="button"
              onClick={() =>
                setSurfaceFilter((prev) =>
                  prev === 'nauvis' ? 'all' : 'nauvis',
                )
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                padding: 0,
                color: 'var(--mantine-color-text)',
              }}
            >
              <span
                style={{
                  width: 14,
                  height: 3,
                  borderRadius: 2,
                  borderBottom: '2px dashed var(--mantine-color-teal-filled)',
                  display: 'inline-block',
                }}
              />
              <span>
                {t('metric_evolution_nauvis')} (
                {t('metric_pollution_absorption')})
              </span>
            </button>
          </>
        )}

        {showGleba && (
          <>
            <button
              type="button"
              onClick={() =>
                setSurfaceFilter((prev) => (prev === 'gleba' ? 'all' : 'gleba'))
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                padding: 0,
                color: 'var(--mantine-color-text)',
              }}
            >
              <span
                style={{
                  width: 14,
                  height: 3,
                  borderRadius: 2,
                  backgroundColor: 'var(--mantine-color-orange-filled)',
                  display: 'inline-block',
                }}
              />
              <span>
                {t('metric_evolution_gleba')} (
                {t('metric_pollution_production')})
              </span>
            </button>
            <button
              type="button"
              onClick={() =>
                setSurfaceFilter((prev) => (prev === 'gleba' ? 'all' : 'gleba'))
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                padding: 0,
                color: 'var(--mantine-color-text)',
              }}
            >
              <span
                style={{
                  width: 14,
                  height: 3,
                  borderRadius: 2,
                  borderBottom: '2px dashed var(--mantine-color-cyan-filled)',
                  display: 'inline-block',
                }}
              />
              <span>
                {t('metric_evolution_gleba')} (
                {t('metric_pollution_absorption')})
              </span>
            </button>
          </>
        )}
      </div>

      <div style={{ position: 'relative', width: '100%', overflowX: 'auto' }}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          style={{
            width: '100%',
            height: 'auto',
            minWidth: '600px',
            display: 'block',
            overflow: 'visible',
          }}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIndex(null)}
        >
          <defs>
            <linearGradient
              id="gradPollutionNauvis"
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop
                offset="0%"
                stopColor="var(--mantine-color-grape-filled)"
                stopOpacity="0.25"
              />
              <stop
                offset="100%"
                stopColor="var(--mantine-color-grape-filled)"
                stopOpacity="0.0"
              />
            </linearGradient>
            <linearGradient id="gradPollutionGleba" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor="var(--mantine-color-orange-filled)"
                stopOpacity="0.25"
              />
              <stop
                offset="100%"
                stopColor="var(--mantine-color-orange-filled)"
                stopOpacity="0.0"
              />
            </linearGradient>
          </defs>

          {/* Grid lines */}
          {[0, 0.25, 0.5, 0.75, 1].map((val, idx) => {
            const y = paddingTop + val * chartHeight;
            const gridVal = yMax * (1 - val);
            return (
              <g key={idx}>
                <line
                  x1={paddingLeft}
                  y1={y}
                  x2={width - paddingRight}
                  y2={y}
                  stroke="var(--mantine-color-dark-4)"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                />
                <text
                  x={paddingLeft - 8}
                  y={y + 4}
                  fill="var(--mantine-color-dimmed)"
                  fontSize="11"
                  textAnchor="end"
                >
                  {Math.round(gridVal).toLocaleString()} /мин
                </text>
              </g>
            );
          })}

          {/* X axis line */}
          <line
            x1={paddingLeft}
            y1={height - paddingBottom}
            x2={width - paddingRight}
            y2={height - paddingBottom}
            stroke="var(--mantine-color-dark-4)"
            strokeWidth="1.5"
          />

          {/* X axis labels */}
          {timeLabels.map((lbl, idx) => (
            <text
              key={idx}
              x={lbl.x}
              y={height - 15}
              fill="var(--mantine-color-dimmed)"
              fontSize="12"
              textAnchor="middle"
            >
              {lbl.text}
            </text>
          ))}

          {/* Area fill for active primary surface */}
          {showNauvis && (
            <motion.path
              d={nauvisAreaPath}
              fill="url(#gradPollutionNauvis)"
              animate={{ d: nauvisAreaPath }}
              transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            />
          )}
          {!showNauvis && showGleba && (
            <motion.path
              d={glebaAreaPath}
              fill="url(#gradPollutionGleba)"
              animate={{ d: glebaAreaPath }}
              transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            />
          )}

          {/* Nauvis Curves */}
          {showNauvis && (
            <>
              {/* Absorption (dashed line) */}
              <motion.path
                d={nauvisAbsPath}
                fill="none"
                stroke="var(--mantine-color-teal-filled)"
                strokeWidth="2"
                strokeDasharray="4 3"
                animate={{ d: nauvisAbsPath }}
                transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
              />
              {/* Production (solid line) */}
              <motion.path
                d={nauvisProdPath}
                fill="none"
                stroke="var(--mantine-color-grape-filled)"
                strokeWidth="2.5"
                animate={{ d: nauvisProdPath }}
                transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
              />
            </>
          )}

          {/* Gleba Curves */}
          {showGleba && (
            <>
              {/* Absorption (dashed line) */}
              <motion.path
                d={glebaAbsPath}
                fill="none"
                stroke="var(--mantine-color-cyan-filled)"
                strokeWidth="2"
                strokeDasharray="4 3"
                animate={{ d: glebaAbsPath }}
                transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
              />
              {/* Production (solid line) */}
              <motion.path
                d={glebaProdPath}
                fill="none"
                stroke="var(--mantine-color-orange-filled)"
                strokeWidth="2.5"
                animate={{ d: glebaProdPath }}
                transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
              />
            </>
          )}

          {/* Hover helper elements */}
          {activePoint && (
            <g>
              <line
                x1={activePoint.x}
                y1={paddingTop}
                x2={activePoint.x}
                y2={height - paddingBottom}
                stroke="var(--mantine-color-dark-3)"
                strokeWidth="1.5"
                strokeDasharray="2 2"
              />

              {showNauvis && (
                <>
                  {/* Nauvis Absorption Dot */}
                  <circle
                    cx={activePoint.x}
                    cy={activePoint.yNauvisAbs}
                    r={
                      Number(activePoint.raw.pollutionAbsorbed ?? 0) >
                      Number(activePoint.raw.pollution ?? 0)
                        ? 6
                        : 4
                    }
                    fill="var(--mantine-color-dark-9)"
                    stroke="var(--mantine-color-teal-filled)"
                    strokeWidth="2"
                  />
                  {/* Nauvis Production Dot */}
                  <circle
                    cx={activePoint.x}
                    cy={activePoint.yNauvisProd}
                    r={
                      Number(activePoint.raw.pollution ?? 0) >=
                      Number(activePoint.raw.pollutionAbsorbed ?? 0)
                        ? 6
                        : 4
                    }
                    fill="var(--mantine-color-dark-9)"
                    stroke="var(--mantine-color-grape-filled)"
                    strokeWidth="2.5"
                  />
                </>
              )}

              {showGleba && (
                <>
                  {/* Gleba Absorption Dot */}
                  <circle
                    cx={activePoint.x}
                    cy={activePoint.yGlebaAbs}
                    r={
                      Number(activePoint.raw.pollutionGlebaAbsorbed ?? 0) >
                      Number(activePoint.raw.pollutionGleba ?? 0)
                        ? 6
                        : 4
                    }
                    fill="var(--mantine-color-dark-9)"
                    stroke="var(--mantine-color-cyan-filled)"
                    strokeWidth="2"
                  />
                  {/* Gleba Production Dot */}
                  <circle
                    cx={activePoint.x}
                    cy={activePoint.yGlebaProd}
                    r={
                      Number(activePoint.raw.pollutionGleba ?? 0) >=
                      Number(activePoint.raw.pollutionGlebaAbsorbed ?? 0)
                        ? 6
                        : 4
                    }
                    fill="var(--mantine-color-dark-9)"
                    stroke="var(--mantine-color-orange-filled)"
                    strokeWidth="2.5"
                  />
                </>
              )}
            </g>
          )}
        </svg>
      </div>

      {/* Pop-up Interactive HTML Tooltip with highlight for the greater metric */}
      {activePoint && (
        <div
          style={{
            position: 'absolute',
            left: tooltipPos.x,
            top: tooltipPos.y,
            backgroundColor: 'var(--mantine-color-dark-6)',
            border: '1px solid var(--mantine-color-dark-4)',
            borderRadius: '6px',
            padding: '10px 14px',
            boxShadow: 'var(--mantine-shadow-md)',
            pointerEvents: 'none',
            zIndex: 100,
            minWidth: '220px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            fontSize: '0.82rem',
          }}
        >
          <div
            style={{
              fontWeight: 600,
              color: 'var(--mantine-color-white)',
              borderBottom: '1px solid var(--mantine-color-dark-4)',
              paddingBottom: '4px',
            }}
          >
            {new Date(activePoint.raw.timestamp).toLocaleString([], {
              day: '2-digit',
              month: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </div>

          {showNauvis &&
            (() => {
              const p = Number(activePoint.raw.pollution ?? 0);
              const a = Number(activePoint.raw.pollutionAbsorbed ?? 0);
              const diff = p - a;
              const prodHigher = p > a;
              const absHigher = a > p;
              return (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '3px',
                  }}
                >
                  {surfaceFilter === 'all' && (
                    <div
                      style={{
                        fontWeight: 600,
                        color: 'var(--mantine-color-grape-filled)',
                        fontSize: '0.78rem',
                        textTransform: 'uppercase',
                        letterSpacing: '0.5px',
                      }}
                    >
                      {t('metric_evolution_nauvis')}
                    </div>
                  )}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '16px',
                    }}
                  >
                    <span
                      style={{
                        color: prodHigher
                          ? 'var(--mantine-color-white)'
                          : 'var(--mantine-color-dimmed)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                      }}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          backgroundColor: 'var(--mantine-color-grape-filled)',
                          display: 'inline-block',
                        }}
                      />
                      {t('metric_pollution_production')}:
                    </span>
                    <span
                      style={{
                        fontWeight: prodHigher ? 700 : 500,
                        color: prodHigher
                          ? 'var(--mantine-color-grape-light-color, #e599f7)'
                          : 'var(--mantine-color-text)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                    >
                      {Math.round(p).toLocaleString()} /мин
                      {prodHigher && (
                        <span style={{ fontSize: '0.72rem' }}>▲</span>
                      )}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '16px',
                    }}
                  >
                    <span
                      style={{
                        color: absHigher
                          ? 'var(--mantine-color-white)'
                          : 'var(--mantine-color-dimmed)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                      }}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          backgroundColor: 'var(--mantine-color-teal-filled)',
                          display: 'inline-block',
                        }}
                      />
                      {t('metric_pollution_absorption')}:
                    </span>
                    <span
                      style={{
                        fontWeight: absHigher ? 700 : 500,
                        color: absHigher
                          ? 'var(--mantine-color-teal-light-color, #63e6be)'
                          : 'var(--mantine-color-text)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                    >
                      {Math.round(a).toLocaleString()} /мин
                      {absHigher && (
                        <span style={{ fontSize: '0.72rem' }}>▼</span>
                      )}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '16px',
                      paddingTop: '2px',
                      borderTop: '1px dashed var(--mantine-color-dark-4)',
                    }}
                  >
                    <span
                      style={{
                        color: 'var(--mantine-color-dimmed)',
                        fontSize: '0.76rem',
                      }}
                    >
                      {t('metric_pollution_net')}:
                    </span>
                    <span
                      style={{
                        fontWeight: 600,
                        fontSize: '0.78rem',
                        color:
                          diff > 0
                            ? 'var(--mantine-color-grape-light-color, #e599f7)'
                            : diff < 0
                              ? 'var(--mantine-color-teal-light-color, #63e6be)'
                              : 'var(--mantine-color-dimmed)',
                      }}
                    >
                      {diff > 0
                        ? `+${Math.round(diff).toLocaleString()}`
                        : `${Math.round(diff).toLocaleString()}`}{' '}
                      /мин
                    </span>
                  </div>
                </div>
              );
            })()}

          {showGleba &&
            (() => {
              const p = Number(activePoint.raw.pollutionGleba ?? 0);
              const a = Number(activePoint.raw.pollutionGlebaAbsorbed ?? 0);
              const diff = p - a;
              const prodHigher = p > a;
              const absHigher = a > p;
              return (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '3px',
                    paddingTop: showNauvis ? '6px' : 0,
                    borderTop: showNauvis
                      ? '1px solid var(--mantine-color-dark-4)'
                      : 'none',
                  }}
                >
                  {surfaceFilter === 'all' && (
                    <div
                      style={{
                        fontWeight: 600,
                        color: 'var(--mantine-color-orange-filled)',
                        fontSize: '0.78rem',
                        textTransform: 'uppercase',
                        letterSpacing: '0.5px',
                      }}
                    >
                      {t('metric_evolution_gleba')}
                    </div>
                  )}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '16px',
                    }}
                  >
                    <span
                      style={{
                        color: prodHigher
                          ? 'var(--mantine-color-white)'
                          : 'var(--mantine-color-dimmed)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                      }}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          backgroundColor: 'var(--mantine-color-orange-filled)',
                          display: 'inline-block',
                        }}
                      />
                      {t('metric_pollution_production')}:
                    </span>
                    <span
                      style={{
                        fontWeight: prodHigher ? 700 : 500,
                        color: prodHigher
                          ? 'var(--mantine-color-orange-light-color, #ffc078)'
                          : 'var(--mantine-color-text)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                    >
                      {Math.round(p).toLocaleString()} /мин
                      {prodHigher && (
                        <span style={{ fontSize: '0.72rem' }}>▲</span>
                      )}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '16px',
                    }}
                  >
                    <span
                      style={{
                        color: absHigher
                          ? 'var(--mantine-color-white)'
                          : 'var(--mantine-color-dimmed)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                      }}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          backgroundColor: 'var(--mantine-color-cyan-filled)',
                          display: 'inline-block',
                        }}
                      />
                      {t('metric_pollution_absorption')}:
                    </span>
                    <span
                      style={{
                        fontWeight: absHigher ? 700 : 500,
                        color: absHigher
                          ? 'var(--mantine-color-cyan-light-color, #66d9e8)'
                          : 'var(--mantine-color-text)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                    >
                      {Math.round(a).toLocaleString()} /мин
                      {absHigher && (
                        <span style={{ fontSize: '0.72rem' }}>▼</span>
                      )}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '16px',
                      paddingTop: '2px',
                      borderTop: '1px dashed var(--mantine-color-dark-4)',
                    }}
                  >
                    <span
                      style={{
                        color: 'var(--mantine-color-dimmed)',
                        fontSize: '0.76rem',
                      }}
                    >
                      {t('metric_pollution_net')}:
                    </span>
                    <span
                      style={{
                        fontWeight: 600,
                        fontSize: '0.78rem',
                        color:
                          diff > 0
                            ? 'var(--mantine-color-orange-light-color, #ffc078)'
                            : diff < 0
                              ? 'var(--mantine-color-cyan-light-color, #66d9e8)'
                              : 'var(--mantine-color-dimmed)',
                      }}
                    >
                      {diff > 0
                        ? `+${Math.round(diff).toLocaleString()}`
                        : `${Math.round(diff).toLocaleString()}`}{' '}
                      /мин
                    </span>
                  </div>
                </div>
              );
            })()}
        </div>
      )}
    </section>
  );
});
