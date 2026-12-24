import {
  memo,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { motion } from 'motion/react';
import type {
  MetricPoint,
  MonitoringTranslateFn,
  RangeOption,
} from './monitoringTypes';

export interface MetricChartCardProps {
  title: string;
  icon?: ReactNode;
  headerRight?: ReactNode;
  metrics: MetricPoint[];
  metricKey:
    | 'cpu'
    | 'memory'
    | 'players'
    | 'ups'
    | 'saveSize'
    | 'spm'
    | 'espm'
    | 'evolution'
    | 'pollution';
  secondarySeriesKey?: 'evolutionGleba' | 'pollutionGleba';
  secondarySeriesLabel?: string;
  secondarySeriesColor?: string;
  primarySeriesLabel?: string;
  yMaxDefault: number;
  color: string;
  gradientId: string;
  valueFormatter: (val: number) => string;
  showMax?: boolean;
  showMin?: boolean;
  t: MonitoringTranslateFn;
  range: RangeOption;
  isUpdating?: boolean;
}

export const MetricChartCard = memo(function MetricChartCard({
  title,
  icon,
  headerRight,
  metrics,
  metricKey,
  secondarySeriesKey,
  secondarySeriesLabel,
  secondarySeriesColor,
  primarySeriesLabel,
  yMaxDefault,
  color,
  gradientId,
  valueFormatter,
  showMax = false,
  showMin = false,
  t,
  range,
  isUpdating = false,
}: MetricChartCardProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });

  const hasSecondary = showMax || showMin;
  const secondaryKey = useMemo(() => {
    if (showMax) {
      if (metricKey === 'cpu') return 'cpuMax';
      if (metricKey === 'memory') return 'memoryMax';
      if (metricKey === 'saveSize') return 'saveSizeMax';
      if (metricKey === 'spm') return 'spmMax';
      if (metricKey === 'espm') return 'espmMax';
      if (metricKey === 'evolution') return 'evolutionMax';
      if (metricKey === 'pollution') return 'pollutionMax';
    }
    if (showMin) {
      if (metricKey === 'ups') return 'upsMin';
    }
    return null;
  }, [showMax, showMin, metricKey]);

  // Get max values for Y scaling
  const maxAvgValue = useMemo(() => {
    return Math.max(...metrics.map((m) => Number(m[metricKey] ?? 0)), 0.1);
  }, [metrics, metricKey]);

  const maxSecondaryValue = useMemo(() => {
    if (!hasSecondary || !secondaryKey) return 0;
    return Math.max(
      ...metrics.map((m) =>
        m[secondaryKey] !== undefined ? Number(m[secondaryKey]) : 0,
      ),
      0.1,
    );
  }, [metrics, secondaryKey, hasSecondary]);

  const yMax = useMemo(() => {
    if (metricKey === 'evolution') {
      return 100;
    }
    if (metricKey === 'ups') {
      const maxUps = Math.max(maxAvgValue, maxSecondaryValue);
      if (maxUps <= 61) return 60;
      return Math.ceil(maxUps / 60) * 60;
    }
    return Math.max(yMaxDefault, maxAvgValue, maxSecondaryValue) * 1.15;
  }, [metricKey, yMaxDefault, maxAvgValue, maxSecondaryValue]);

  // Chart coordinates calculations
  const width = 1000;
  const height = 180;
  const paddingLeft = 110;
  const paddingRight = 45;
  const paddingTop = 15;
  const paddingBottom = 35;

  const chartWidth = width - paddingLeft - paddingRight;
  const chartHeight = height - paddingTop - paddingBottom;

  // Target points count for uniform path structure to enable smooth Framer Motion transitions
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

      // Interpolate numeric values
      const cpu = pLow.cpu + (pHigh.cpu - pLow.cpu) * weight;
      const memory = pLow.memory + (pHigh.memory - pLow.memory) * weight;
      const players = pLow.players + (pHigh.players - pLow.players) * weight;
      const ups = pLow.ups + (pHigh.ups - pLow.ups) * weight;
      const saveSize =
        pLow.saveSize + (pHigh.saveSize - pLow.saveSize) * weight;
      const spm = pLow.spm + (pHigh.spm - pLow.spm) * weight;
      const espm =
        (pLow.espm ?? 0) + ((pHigh.espm ?? 0) - (pLow.espm ?? 0)) * weight;

      // Handle optional properties
      const cpuMax =
        pLow.cpuMax !== undefined && pHigh.cpuMax !== undefined
          ? pLow.cpuMax + (pHigh.cpuMax - pLow.cpuMax) * weight
          : pLow.cpuMax !== undefined
            ? pLow.cpuMax
            : pLow.cpu;

      const memoryMax =
        pLow.memoryMax !== undefined && pHigh.memoryMax !== undefined
          ? pLow.memoryMax + (pHigh.memoryMax - pLow.memoryMax) * weight
          : pLow.memoryMax !== undefined
            ? pLow.memoryMax
            : pLow.memory;

      const upsMin =
        pLow.upsMin !== undefined && pHigh.upsMin !== undefined
          ? pLow.upsMin + (pHigh.upsMin - pLow.upsMin) * weight
          : pLow.upsMin !== undefined
            ? pLow.upsMin
            : pLow.ups;

      const saveSizeMax =
        pLow.saveSizeMax !== undefined && pHigh.saveSizeMax !== undefined
          ? pLow.saveSizeMax + (pHigh.saveSizeMax - pLow.saveSizeMax) * weight
          : pLow.saveSizeMax !== undefined
            ? pLow.saveSizeMax
            : pLow.saveSize;

      const spmMax =
        pLow.spmMax !== undefined && pHigh.spmMax !== undefined
          ? pLow.spmMax + (pHigh.spmMax - pLow.spmMax) * weight
          : pLow.spmMax !== undefined
            ? pLow.spmMax
            : pLow.spm;

      const espmMax =
        pLow.espmMax !== undefined && pHigh.espmMax !== undefined
          ? pLow.espmMax + (pHigh.espmMax - pLow.espmMax) * weight
          : pLow.espmMax !== undefined
            ? pLow.espmMax
            : (pLow.espm ?? espm);

      const evolution =
        pLow.evolution !== undefined && pHigh.evolution !== undefined
          ? pLow.evolution + (pHigh.evolution - pLow.evolution) * weight
          : (pLow.evolution ?? 0);
      const evolutionMax =
        pLow.evolutionMax !== undefined && pHigh.evolutionMax !== undefined
          ? pLow.evolutionMax +
            (pHigh.evolutionMax - pLow.evolutionMax) * weight
          : (pLow.evolutionMax ?? evolution);

      const evolutionGleba =
        pLow.evolutionGleba !== undefined && pHigh.evolutionGleba !== undefined
          ? pLow.evolutionGleba +
            (pHigh.evolutionGleba - pLow.evolutionGleba) * weight
          : (pLow.evolutionGleba ?? 0);
      const evolutionGlebaMax =
        pLow.evolutionGlebaMax !== undefined &&
        pHigh.evolutionGlebaMax !== undefined
          ? pLow.evolutionGlebaMax +
            (pHigh.evolutionGlebaMax - pLow.evolutionGlebaMax) * weight
          : (pLow.evolutionGlebaMax ?? evolutionGleba);

      const pollution =
        pLow.pollution !== undefined && pHigh.pollution !== undefined
          ? pLow.pollution + (pHigh.pollution - pLow.pollution) * weight
          : (pLow.pollution ?? 0);
      const pollutionMax =
        pLow.pollutionMax !== undefined && pHigh.pollutionMax !== undefined
          ? pLow.pollutionMax +
            (pHigh.pollutionMax - pLow.pollutionMax) * weight
          : (pLow.pollutionMax ?? pollution);

      const pollutionAbsorbed =
        pLow.pollutionAbsorbed !== undefined &&
        pHigh.pollutionAbsorbed !== undefined
          ? pLow.pollutionAbsorbed +
            (pHigh.pollutionAbsorbed - pLow.pollutionAbsorbed) * weight
          : (pLow.pollutionAbsorbed ?? 0);
      const pollutionAbsorbedMax =
        pLow.pollutionAbsorbedMax !== undefined &&
        pHigh.pollutionAbsorbedMax !== undefined
          ? pLow.pollutionAbsorbedMax +
            (pHigh.pollutionAbsorbedMax - pLow.pollutionAbsorbedMax) * weight
          : (pLow.pollutionAbsorbedMax ?? pollutionAbsorbed);

      const pollutionGleba =
        pLow.pollutionGleba !== undefined && pHigh.pollutionGleba !== undefined
          ? pLow.pollutionGleba +
            (pHigh.pollutionGleba - pLow.pollutionGleba) * weight
          : (pLow.pollutionGleba ?? 0);
      const pollutionGlebaMax =
        pLow.pollutionGlebaMax !== undefined &&
        pHigh.pollutionGlebaMax !== undefined
          ? pLow.pollutionGlebaMax +
            (pHigh.pollutionGlebaMax - pLow.pollutionGlebaMax) * weight
          : (pLow.pollutionGlebaMax ?? pollutionGleba);

      const pollutionGlebaAbsorbed =
        pLow.pollutionGlebaAbsorbed !== undefined &&
        pHigh.pollutionGlebaAbsorbed !== undefined
          ? pLow.pollutionGlebaAbsorbed +
            (pHigh.pollutionGlebaAbsorbed - pLow.pollutionGlebaAbsorbed) *
              weight
          : (pLow.pollutionGlebaAbsorbed ?? 0);
      const pollutionGlebaAbsorbedMax =
        pLow.pollutionGlebaAbsorbedMax !== undefined &&
        pHigh.pollutionGlebaAbsorbedMax !== undefined
          ? pLow.pollutionGlebaAbsorbedMax +
            (pHigh.pollutionGlebaAbsorbedMax - pLow.pollutionGlebaAbsorbedMax) *
              weight
          : (pLow.pollutionGlebaAbsorbedMax ?? pollutionGlebaAbsorbed);

      // Choose timestamp: use the closer one to keep date displays accurate
      const timestamp = weight < 0.5 ? pLow.timestamp : pHigh.timestamp;

      result.push({
        timestamp,
        cpu,
        cpuMax,
        memory,
        memoryMax,
        players,
        ups,
        upsMin,
        saveSize,
        saveSizeMax,
        spm,
        spmMax,
        espm,
        espmMax,
        evolution,
        evolutionMax,
        evolutionGleba,
        evolutionGlebaMax,
        pollution,
        pollutionMax,
        pollutionAbsorbed,
        pollutionAbsorbedMax,
        pollutionGleba,
        pollutionGlebaMax,
        pollutionGlebaAbsorbed,
        pollutionGlebaAbsorbedMax,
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
      const val = Number(m[metricKey] ?? 0);
      const y = height - paddingBottom - (val / yMax) * chartHeight;

      let ySecVal = y;
      if (hasSecondary && secondaryKey) {
        const mSec =
          m[secondaryKey] !== undefined ? Number(m[secondaryKey]) : val;
        ySecVal = height - paddingBottom - (mSec / yMax) * chartHeight;
      }

      let yExtra = y;
      if (secondarySeriesKey) {
        const mExtra =
          m[secondarySeriesKey] !== undefined
            ? Number(m[secondarySeriesKey])
            : 0;
        yExtra = height - paddingBottom - (mExtra / yMax) * chartHeight;
      }

      return { x, y, ySecondary: ySecVal, yExtraSeries: yExtra, raw: m };
    });
  }, [
    resampledMetrics,
    metricKey,
    yMax,
    chartWidth,
    chartHeight,
    hasSecondary,
    secondaryKey,
    secondarySeriesKey,
    timeWindow,
  ]);

  // Path string for the line
  const linePath = useMemo(() => {
    if (points.length === 0) return '';
    return points
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`)
      .join(' ');
  }, [points]);

  // Path string for the secondary line (peaks / drops)
  const secondaryLinePath = useMemo(() => {
    if (!hasSecondary || points.length === 0) return '';
    return points
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.ySecondary}`)
      .join(' ');
  }, [points, hasSecondary]);

  // Path string for extra series curve (e.g. Gleba evolution)
  const extraSeriesLinePath = useMemo(() => {
    if (!secondarySeriesKey || points.length === 0) return '';
    return points
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.yExtraSeries}`)
      .join(' ');
  }, [points, secondarySeriesKey]);

  // Path string for the filled area underneath the line
  const areaPath = useMemo(() => {
    if (points.length === 0) return '';
    const first = points[0];
    const last = points[points.length - 1];
    return `${linePath} L ${last.x} ${height - paddingBottom} L ${first.x} ${height - paddingBottom} Z`;
  }, [points, linePath]);

  // Interactive mouse tracking
  function handleMouseMove(ev: ReactMouseEvent<SVGSVGElement, MouseEvent>) {
    if (!containerRef.current || points.length === 0) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    const mouseX = ((ev.clientX - rect.left) / rect.width) * width;

    // Find nearest point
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

    // Calculate tooltip coordinates inside client viewport
    const containerRect = containerRef.current.getBoundingClientRect();
    const isRightHalf =
      ev.clientX - containerRect.left > containerRect.width / 2;
    const tooltipX = isRightHalf
      ? ev.clientX - containerRect.left - 175
      : ev.clientX - containerRect.left + 15;
    const tooltipY = ev.clientY - containerRect.top - 70;
    setTooltipPos({ x: tooltipX, y: tooltipY });
  }

  // Format horizontal time axes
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
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {icon && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                color,
                flexShrink: 0,
              }}
            >
              {icon}
            </span>
          )}
          <h3
            className="players-tab__card-title"
            style={{
              margin: 0,
              fontSize: '1rem',
              fontWeight: 600,
              color: 'var(--mantine-color-text)',
            }}
          >
            {title}
          </h3>
        </div>
        {headerRight}
        {secondarySeriesKey && (
          <div
            style={{
              display: 'flex',
              gap: '14px',
              alignItems: 'center',
              fontSize: '0.8rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  backgroundColor: color,
                }}
              />
              <span
                style={{ color: 'var(--mantine-color-text)', fontWeight: 500 }}
              >
                {primarySeriesLabel}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  backgroundColor:
                    secondarySeriesColor || 'var(--mantine-color-teal-filled)',
                }}
              />
              <span
                style={{ color: 'var(--mantine-color-text)', fontWeight: 500 }}
              >
                {secondarySeriesLabel}
              </span>
            </div>
          </div>
        )}
      </header>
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
            {/* Area gradient */}
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.3" />
              <stop offset="100%" stopColor={color} stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {/* Grid lines (horizontal) */}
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
                  {valueFormatter(gridVal)}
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

          {/* Area under curve */}
          <motion.path
            d={areaPath}
            fill={`url(#${gradientId})`}
            animate={{ d: areaPath }}
            transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
          />

          {/* Secondary value curve (peaks or drops) */}
          {hasSecondary && (
            <motion.path
              d={secondaryLinePath}
              fill="none"
              stroke={color}
              strokeWidth="1.5"
              strokeDasharray="3 3"
              opacity="0.5"
              animate={{ d: secondaryLinePath }}
              transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            />
          )}

          {/* Main Average / Raw curve */}
          <motion.path
            d={linePath}
            fill="none"
            stroke={color}
            strokeWidth="2.5"
            animate={{ d: linePath }}
            transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
          />

          {/* Secondary Series curve (e.g. Gleba) */}
          {secondarySeriesKey && (
            <motion.path
              d={extraSeriesLinePath}
              fill="none"
              stroke={
                secondarySeriesColor || 'var(--mantine-color-teal-filled)'
              }
              strokeWidth="2.5"
              animate={{ d: extraSeriesLinePath }}
              transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            />
          )}

          {/* Hover helper elements */}
          {activePoint && (
            <g>
              {/* Vertical timeline line */}
              <line
                x1={activePoint.x}
                y1={paddingTop}
                x2={activePoint.x}
                y2={height - paddingBottom}
                stroke="var(--mantine-color-dark-3)"
                strokeWidth="1.5"
                strokeDasharray="2 2"
              />

              {/* Secondary indicator dot */}
              {hasSecondary && (
                <circle
                  cx={activePoint.x}
                  cy={activePoint.ySecondary}
                  r="4"
                  fill="var(--mantine-color-dark-1)"
                  stroke={color}
                  strokeWidth="1.5"
                />
              )}

              {/* Secondary series dot */}
              {secondarySeriesKey && (
                <circle
                  cx={activePoint.x}
                  cy={activePoint.yExtraSeries}
                  r="5"
                  fill="var(--mantine-color-dark-9)"
                  stroke={
                    secondarySeriesColor || 'var(--mantine-color-teal-filled)'
                  }
                  strokeWidth="2"
                />
              )}

              {/* Main value indicator dot */}
              <circle
                cx={activePoint.x}
                cy={activePoint.y}
                r="6"
                fill="var(--mantine-color-dark-9)"
                stroke={color}
                strokeWidth="2.5"
              />
            </g>
          )}
        </svg>
      </div>

      {/* Pop-up Interactive HTML Tooltip */}
      {activePoint && (
        <div
          style={{
            position: 'absolute',
            left: tooltipPos.x,
            top: tooltipPos.y,
            backgroundColor: 'var(--mantine-color-dark-6)',
            border: '1px solid var(--mantine-color-dark-4)',
            borderRadius: '6px',
            padding: '8px 12px',
            boxShadow: 'var(--mantine-shadow-md)',
            pointerEvents: 'none',
            zIndex: 100,
            minWidth: '150px',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            fontSize: '0.82rem',
          }}
        >
          <div
            style={{
              fontWeight: 600,
              color: 'var(--mantine-color-white)',
              borderBottom: '1px solid var(--mantine-color-dark-4)',
              paddingBottom: '4px',
              marginBottom: '4px',
            }}
          >
            {new Date(activePoint.raw.timestamp).toLocaleString([], {
              day: '2-digit',
              month: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </div>
          {secondarySeriesKey ? (
            <>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: '16px',
                }}
              >
                <span style={{ color: 'var(--mantine-color-dimmed)' }}>
                  {primarySeriesLabel}:
                </span>
                <span style={{ fontWeight: 600, color }}>
                  {valueFormatter(Number(activePoint.raw[metricKey] ?? 0))}
                </span>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: '16px',
                }}
              >
                <span style={{ color: 'var(--mantine-color-dimmed)' }}>
                  {secondarySeriesLabel}:
                </span>
                <span
                  style={{
                    fontWeight: 600,
                    color:
                      secondarySeriesColor ||
                      'var(--mantine-color-teal-filled)',
                  }}
                >
                  {valueFormatter(
                    Number(activePoint.raw[secondarySeriesKey] ?? 0),
                  )}
                </span>
              </div>
            </>
          ) : (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '16px',
              }}
            >
              <span style={{ color: 'var(--mantine-color-dimmed)' }}>
                {hasSecondary ? t('stats_avg') : t('stats_value')}:
              </span>
              <span style={{ fontWeight: 600, color }}>
                {valueFormatter(Number(activePoint.raw[metricKey] ?? 0))}
              </span>
            </div>
          )}
          {hasSecondary && secondaryKey && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '16px',
              }}
            >
              <span style={{ color: 'var(--mantine-color-dimmed)' }}>
                {showMax ? t('stats_max') : t('stats_min')}:
              </span>
              <span style={{ fontWeight: 600, color }}>
                {valueFormatter(Number(activePoint.raw[secondaryKey] || 0))}
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
});
