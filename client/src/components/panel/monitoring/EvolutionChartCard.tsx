import {
  memo,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { motion } from 'motion/react';
import { IconBug } from '@tabler/icons-react';
import type {
  MetricPoint,
  MonitoringTranslateFn,
  RangeOption,
} from './monitoringTypes';

export interface EvolutionChartCardProps {
  metrics: MetricPoint[];
  range: RangeOption;
  isUpdating?: boolean;
  t: MonitoringTranslateFn;
}

export const EvolutionChartCard = memo(function EvolutionChartCard({
  metrics,
  range,
  isUpdating = false,
  t,
}: EvolutionChartCardProps) {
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

  // Latest metrics for header badge
  const latestMetric = useMemo(() => {
    if (metrics.length === 0) return null;
    return metrics[metrics.length - 1];
  }, [metrics]);

  const latestStats = useMemo(() => {
    if (!latestMetric) return null;
    const nEvo = Number(latestMetric.evolution ?? 0);
    const gEvo = Number(latestMetric.evolutionGleba ?? 0);
    return { nEvo, gEvo };
  }, [latestMetric]);

  const yMax = 100;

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

      const evolution =
        (pLow.evolution ?? 0) +
        ((pHigh.evolution ?? 0) - (pLow.evolution ?? 0)) * weight;
      const evolutionMax =
        pLow.evolutionMax !== undefined && pHigh.evolutionMax !== undefined
          ? pLow.evolutionMax +
            (pHigh.evolutionMax - pLow.evolutionMax) * weight
          : (pLow.evolutionMax ?? evolution);

      const evolutionGleba =
        (pLow.evolutionGleba ?? 0) +
        ((pHigh.evolutionGleba ?? 0) - (pLow.evolutionGleba ?? 0)) * weight;
      const evolutionGlebaMax =
        pLow.evolutionGlebaMax !== undefined &&
        pHigh.evolutionGlebaMax !== undefined
          ? pLow.evolutionGlebaMax +
            (pHigh.evolutionGlebaMax - pLow.evolutionGlebaMax) * weight
          : (pLow.evolutionGlebaMax ?? evolutionGleba);

      const timestamp = weight < 0.5 ? pLow.timestamp : pHigh.timestamp;

      result.push({
        timestamp,
        cpu: 0,
        memory: 0,
        players: 0,
        ups: 0,
        saveSize: 0,
        spm: 0,
        evolution,
        evolutionMax,
        evolutionGleba,
        evolutionGlebaMax,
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

      const ne = Number(m.evolution ?? 0);
      const neMax = Number(m.evolutionMax ?? ne);
      const ge = Number(m.evolutionGleba ?? 0);
      const geMax = Number(m.evolutionGlebaMax ?? ge);

      const yNauvis = height - paddingBottom - (ne / yMax) * chartHeight;
      const yNauvisMax = height - paddingBottom - (neMax / yMax) * chartHeight;
      const yGleba = height - paddingBottom - (ge / yMax) * chartHeight;
      const yGlebaMax = height - paddingBottom - (geMax / yMax) * chartHeight;

      return {
        x,
        yNauvis,
        yNauvisMax,
        yGleba,
        yGlebaMax,
        raw: m,
      };
    });
  }, [resampledMetrics, chartWidth, chartHeight, timeWindow]);

  const nauvisPath = useMemo(
    () =>
      points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.yNauvis}`)
        .join(' '),
    [points],
  );
  const nauvisMaxPath = useMemo(
    () =>
      points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.yNauvisMax}`)
        .join(' '),
    [points],
  );
  const glebaPath = useMemo(
    () =>
      points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.yGleba}`)
        .join(' '),
    [points],
  );
  const glebaMaxPath = useMemo(
    () =>
      points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.yGlebaMax}`)
        .join(' '),
    [points],
  );

  const nauvisAreaPath = useMemo(() => {
    if (points.length === 0) return '';
    const first = points[0];
    const last = points[points.length - 1];
    return `${nauvisPath} L ${last.x} ${height - paddingBottom} L ${first.x} ${height - paddingBottom} Z`;
  }, [points, nauvisPath]);

  const glebaAreaPath = useMemo(() => {
    if (points.length === 0) return '';
    const first = points[0];
    const last = points[points.length - 1];
    return `${glebaPath} L ${last.x} ${height - paddingBottom} L ${first.x} ${height - paddingBottom} Z`;
  }, [points, glebaPath]);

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
      ? ev.clientX - containerRect.left - 210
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
                color: 'var(--mantine-color-red-filled)',
                flexShrink: 0,
              }}
            >
              <IconBug size={18} />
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
              {t('metric_evolution')}
            </h3>
          </div>

          {/* Current evolution badge */}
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
              {showNauvis && (
                <span
                  style={{
                    color: 'var(--mantine-color-red-light-color, #ff8787)',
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
                      backgroundColor: 'var(--mantine-color-red-filled)',
                    }}
                  />
                  {t('metric_evolution_nauvis')}: {latestStats.nEvo.toFixed(1)}%
                </span>
              )}
              {showNauvis && showGleba && (
                <span style={{ color: 'var(--mantine-color-dimmed)' }}>•</span>
              )}
              {showGleba && (
                <span
                  style={{
                    color: 'var(--mantine-color-teal-light-color, #63e6be)',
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
                      backgroundColor: 'var(--mantine-color-teal-filled)',
                    }}
                  />
                  {t('metric_evolution_gleba')}: {latestStats.gEvo.toFixed(1)}%
                </span>
              )}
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
                    ? 'rgba(250, 82, 82, 0.2)'
                    : 'transparent',
                color:
                  surfaceFilter === 'nauvis'
                    ? '#ff8787'
                    : 'var(--mantine-color-dimmed)',
                border:
                  surfaceFilter === 'nauvis'
                    ? '1px solid rgba(250, 82, 82, 0.45)'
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
                    ? 'rgba(32, 201, 151, 0.2)'
                    : 'transparent',
                color:
                  surfaceFilter === 'gleba'
                    ? '#63e6be'
                    : 'var(--mantine-color-dimmed)',
                border:
                  surfaceFilter === 'gleba'
                    ? '1px solid rgba(32, 201, 151, 0.45)'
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
          <button
            type="button"
            onClick={() =>
              setSurfaceFilter((prev) => (prev === 'nauvis' ? 'all' : 'nauvis'))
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
                width: 8,
                height: 8,
                borderRadius: '50%',
                backgroundColor: 'var(--mantine-color-red-filled)',
              }}
            />
            <span style={{ fontWeight: 500 }}>
              {t('metric_evolution_nauvis')}
            </span>
          </button>
        )}

        {showGleba && (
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
                width: 8,
                height: 8,
                borderRadius: '50%',
                backgroundColor: 'var(--mantine-color-teal-filled)',
              }}
            />
            <span style={{ fontWeight: 500 }}>
              {t('metric_evolution_gleba')}
            </span>
          </button>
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
              id="gradEvolutionNauvis"
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop
                offset="0%"
                stopColor="var(--mantine-color-red-filled)"
                stopOpacity="0.25"
              />
              <stop
                offset="100%"
                stopColor="var(--mantine-color-red-filled)"
                stopOpacity="0.0"
              />
            </linearGradient>
            <linearGradient id="gradEvolutionGleba" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor="var(--mantine-color-teal-filled)"
                stopOpacity="0.25"
              />
              <stop
                offset="100%"
                stopColor="var(--mantine-color-teal-filled)"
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
                  {gridVal.toFixed(0)}%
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

          {/* Area fill for primary surface */}
          {showNauvis && (
            <motion.path
              d={nauvisAreaPath}
              fill="url(#gradEvolutionNauvis)"
              animate={{ d: nauvisAreaPath }}
              transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            />
          )}
          {!showNauvis && showGleba && (
            <motion.path
              d={glebaAreaPath}
              fill="url(#gradEvolutionGleba)"
              animate={{ d: glebaAreaPath }}
              transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            />
          )}

          {/* Nauvis Curves */}
          {showNauvis && (
            <>
              {showMax && (
                <motion.path
                  d={nauvisMaxPath}
                  fill="none"
                  stroke="var(--mantine-color-red-filled)"
                  strokeWidth="1.5"
                  strokeDasharray="3 3"
                  opacity="0.5"
                  animate={{ d: nauvisMaxPath }}
                  transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
                />
              )}
              <motion.path
                d={nauvisPath}
                fill="none"
                stroke="var(--mantine-color-red-filled)"
                strokeWidth="2.5"
                animate={{ d: nauvisPath }}
                transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
              />
            </>
          )}

          {/* Gleba Curves */}
          {showGleba && (
            <>
              {showMax && (
                <motion.path
                  d={glebaMaxPath}
                  fill="none"
                  stroke="var(--mantine-color-teal-filled)"
                  strokeWidth="1.5"
                  strokeDasharray="3 3"
                  opacity="0.5"
                  animate={{ d: glebaMaxPath }}
                  transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
                />
              )}
              <motion.path
                d={glebaPath}
                fill="none"
                stroke="var(--mantine-color-teal-filled)"
                strokeWidth="2.5"
                animate={{ d: glebaPath }}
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
                  {showMax && (
                    <circle
                      cx={activePoint.x}
                      cy={activePoint.yNauvisMax}
                      r="4"
                      fill="var(--mantine-color-dark-1)"
                      stroke="var(--mantine-color-red-filled)"
                      strokeWidth="1.5"
                    />
                  )}
                  <circle
                    cx={activePoint.x}
                    cy={activePoint.yNauvis}
                    r="6"
                    fill="var(--mantine-color-dark-9)"
                    stroke="var(--mantine-color-red-filled)"
                    strokeWidth="2.5"
                  />
                </>
              )}

              {showGleba && (
                <>
                  {showMax && (
                    <circle
                      cx={activePoint.x}
                      cy={activePoint.yGlebaMax}
                      r="4"
                      fill="var(--mantine-color-dark-1)"
                      stroke="var(--mantine-color-teal-filled)"
                      strokeWidth="1.5"
                    />
                  )}
                  <circle
                    cx={activePoint.x}
                    cy={activePoint.yGleba}
                    r="6"
                    fill="var(--mantine-color-dark-9)"
                    stroke="var(--mantine-color-teal-filled)"
                    strokeWidth="2.5"
                  />
                </>
              )}
            </g>
          )}
        </svg>
      </div>

      {/* Tooltip */}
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
            minWidth: '170px',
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
              marginBottom: '2px',
            }}
          >
            {new Date(activePoint.raw.timestamp).toLocaleString([], {
              day: '2-digit',
              month: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </div>

          {showNauvis && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '16px',
              }}
            >
              <span
                style={{
                  color: 'var(--mantine-color-dimmed)',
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
                    backgroundColor: 'var(--mantine-color-red-filled)',
                    display: 'inline-block',
                  }}
                />
                {t('metric_evolution_nauvis')}:
              </span>
              <span
                style={{
                  fontWeight: 600,
                  color: 'var(--mantine-color-red-light-color, #ff8787)',
                }}
              >
                {Number(activePoint.raw.evolution ?? 0).toFixed(1)}%
              </span>
            </div>
          )}

          {showNauvis &&
            showMax &&
            activePoint.raw.evolutionMax !== undefined && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: '16px',
                  fontSize: '0.76rem',
                }}
              >
                <span style={{ color: 'var(--mantine-color-dimmed)' }}>
                  {t('stats_max')} (Наувис):
                </span>
                <span
                  style={{
                    fontWeight: 600,
                    color: 'var(--mantine-color-red-filled)',
                  }}
                >
                  {Number(activePoint.raw.evolutionMax).toFixed(1)}%
                </span>
              </div>
            )}

          {showGleba && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '16px',
              }}
            >
              <span
                style={{
                  color: 'var(--mantine-color-dimmed)',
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
                {t('metric_evolution_gleba')}:
              </span>
              <span
                style={{
                  fontWeight: 600,
                  color: 'var(--mantine-color-teal-light-color, #63e6be)',
                }}
              >
                {Number(activePoint.raw.evolutionGleba ?? 0).toFixed(1)}%
              </span>
            </div>
          )}

          {showGleba &&
            showMax &&
            activePoint.raw.evolutionGlebaMax !== undefined && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: '16px',
                  fontSize: '0.76rem',
                }}
              >
                <span style={{ color: 'var(--mantine-color-dimmed)' }}>
                  {t('stats_max')} (Глеба):
                </span>
                <span
                  style={{
                    fontWeight: 600,
                    color: 'var(--mantine-color-teal-filled)',
                  }}
                >
                  {Number(activePoint.raw.evolutionGlebaMax).toFixed(1)}%
                </span>
              </div>
            )}
        </div>
      )}
    </section>
  );
});
