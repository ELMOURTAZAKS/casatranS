import React, { useMemo, useState } from 'react';
import type { SimulatedBus, TransitRoute, TransitStop } from '../../shared/types';

export interface SplineSeries {
  id: string;
  label: string;
  color: string;
  values: number[];
  fillArea?: boolean;
  fillOpacity?: number;
  strokeWidth?: number;
  dashed?: boolean;
  axis?: 'left' | 'right';
  unit?: string;
}

interface SplineAreaChartProps {
  series: SplineSeries[];
  xLabels: string[];
  height?: number;
  leftUnit?: string;
  rightUnit?: string;
  leftMaxFloor?: number;
  rightMaxFloor?: number;
  referenceLine?: { value: number; label: string; color?: string; axis?: 'left' | 'right' };
  compact?: boolean;
}

/**
 * Converts a sequence of (x, y) coordinates into a smooth Catmull-Rom cubic Bezier SVG path,
 * clamped within [yMin, yMax] so spline tension never overshoots baselines.
 */
export function buildSmoothSplinePath(
  pts: { x: number; y: number }[],
  yMin: number,
  yMax: number,
  tension = 0.42
): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  if (pts.length === 2) {
    return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
  }

  const clampY = (val: number) => Math.max(yMin, Math.min(yMax, val));
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;

  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];

    const cp1x = p1.x + ((p2.x - p0.x) / 6) * (tension * 2);
    const cp1y = clampY(p1.y + ((p2.y - p0.y) / 6) * (tension * 2));
    const cp2x = p2.x - ((p3.x - p1.x) / 6) * (tension * 2);
    const cp2y = clampY(p2.y - ((p3.y - p1.y) / 6) * (tension * 2));

    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export function buildSmoothAreaPath(
  pts: { x: number; y: number }[],
  baselineY: number,
  yMin: number,
  yMax: number
): string {
  if (pts.length < 2) return '';
  const line = buildSmoothSplinePath(pts, yMin, yMax);
  const last = pts[pts.length - 1];
  const first = pts[0];
  return `${line} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`;
}

export const SplineAreaChart: React.FC<SplineAreaChartProps> = ({
  series,
  xLabels,
  height = 230,
  leftUnit = '',
  rightUnit = '',
  leftMaxFloor = 5,
  rightMaxFloor = 40,
  referenceLine,
  compact = false,
}) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const count = Math.max(
    1,
    xLabels.length,
    ...series.map((s) => s.values.length)
  );

  const w = compact ? 420 : 720;
  const h = height;
  const padL = compact ? 26 : 38;
  const padR = compact ? 10 : series.some((s) => s.axis === 'right') ? 42 : 16;
  const padT = compact ? 10 : 18;
  const padB = compact ? 14 : 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const baselineY = padT + plotH;

  const leftSeries = series.filter((s) => s.axis !== 'right');
  const rightSeries = series.filter((s) => s.axis === 'right');

  const maxLeft = Math.max(
    leftMaxFloor,
    ...leftSeries.flatMap((s) => s.values),
    referenceLine && referenceLine.axis !== 'right' ? referenceLine.value : 0
  );
  const maxRight = Math.max(
    rightMaxFloor,
    ...rightSeries.flatMap((s) => s.values),
    referenceLine && referenceLine.axis === 'right' ? referenceLine.value : 0
  );

  const toX = (i: number) => padL + (i / Math.max(1, count - 1)) * plotW;
  const toLeftY = (v: number) => padT + plotH - (Math.max(0, v) / maxLeft) * plotH;
  const toRightY = (v: number) => padT + plotH - (Math.max(0, v) / maxRight) * plotH;

  const uid = useMemo(() => Math.random().toString(36).slice(2, 7), []);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (count <= 1) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * w;
    const clamped = Math.max(padL, Math.min(w - padR, relX));
    const idx = Math.round(((clamped - padL) / Math.max(1, plotW)) * (count - 1));
    setHoverIdx(Math.max(0, Math.min(count - 1, idx)));
  };

  const maxSeriesPoints = Math.max(0, ...series.map((s) => s.values.length));
  if (maxSeriesPoints < 2) {
    return (
      <div
        className="flex w-full items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-4 text-center text-xs text-slate-500"
        style={{ height: compact ? 84 : height }}
      >
        Collecting live simulation samples…
      </div>
    );
  }

  return (
    <div className="relative w-full select-none">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="w-full h-auto overflow-visible"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          {series.map((s) => (
            <linearGradient
              key={s.id}
              id={`grad_${uid}_${s.id}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={s.color} stopOpacity={s.fillOpacity ?? 0.24} />
              <stop offset="100%" stopColor={s.color} stopOpacity={0.01} />
            </linearGradient>
          ))}
        </defs>

        {/* Subtle horizontal grid */}
        {(compact ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((frac) => {
          const y = padT + plotH * (1 - frac);
          const lVal = Math.round(maxLeft * frac);
          const rVal = Math.round(maxRight * frac);
          return (
            <g key={frac}>
              <line
                x1={padL}
                y1={y}
                x2={w - padR}
                y2={y}
                stroke={frac === 0 ? '#E2E8F0' : '#F1F5F9'}
                strokeWidth={1}
              />
              {!compact && (
                <text
                  x={padL - 7}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-slate-400 text-[10px] font-mono tabular-nums"
                >
                  {lVal}
                  {leftUnit}
                </text>
              )}
              {!compact && rightSeries.length > 0 && (
                <text
                  x={w - padR + 7}
                  y={y + 3}
                  textAnchor="start"
                  className="fill-slate-400 text-[10px] font-mono tabular-nums"
                >
                  {rVal}
                  {rightUnit}
                </text>
              )}
            </g>
          );
        })}

        {/* Optional Reference Baseline */}
        {referenceLine && (
          <g>
            {(() => {
              const refY =
                referenceLine.axis === 'right'
                  ? toRightY(referenceLine.value)
                  : toLeftY(referenceLine.value);
              return (
                <>
                  <line
                    x1={padL}
                    y1={refY}
                    x2={w - padR}
                    y2={refY}
                    stroke={referenceLine.color ?? '#94A3B8'}
                    strokeDasharray="4 4"
                    strokeWidth={1}
                  />
                  {!compact && (
                    <text
                      x={w - padR - 4}
                      y={refY - 5}
                      textAnchor="end"
                      className="fill-slate-500 text-[9px] font-medium"
                    >
                      {referenceLine.label}
                    </text>
                  )}
                </>
              );
            })()}
          </g>
        )}

        {/* Spline Areas & Curves */}
        {series.map((s) => {
          if (s.values.length < 2) return null;
          const pts = s.values.map((v, i) => ({
            x: toX(i),
            y: s.axis === 'right' ? toRightY(v) : toLeftY(v),
          }));
          const linePath = buildSmoothSplinePath(pts, padT, baselineY);
          const areaPath = s.fillArea
            ? buildSmoothAreaPath(pts, baselineY, padT, baselineY)
            : '';

          return (
            <g key={s.id}>
              {areaPath && (
                <path d={areaPath} fill={`url(#grad_${uid}_${s.id})`} />
              )}
              <path
                d={linePath}
                fill="none"
                stroke={s.color}
                strokeWidth={s.strokeWidth ?? 2.2}
                strokeDasharray={s.dashed ? '5 4' : undefined}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          );
        })}

        {/* X-Axis Labels */}
        {!compact && xLabels.length > 0 && (
          <>
            <text
              x={padL}
              y={h - 6}
              textAnchor="start"
              className="fill-slate-400 text-[10px] font-mono tabular-nums"
            >
              {xLabels[0]}
            </text>
            {xLabels.length > 2 && (
              <text
                x={padL + plotW / 2}
                y={h - 6}
                textAnchor="middle"
                className="fill-slate-400 text-[10px] font-mono tabular-nums"
              >
                {xLabels[Math.floor(xLabels.length / 2)]}
              </text>
            )}
            <text
              x={w - padR}
              y={h - 6}
              textAnchor="end"
              className="fill-slate-400 text-[10px] font-mono tabular-nums"
            >
              {xLabels[xLabels.length - 1]}
            </text>
          </>
        )}

        {/* Interactive Hover Crosshair & Nodes */}
        {hoverIdx !== null && count > 1 && (
          <g>
            <line
              x1={toX(hoverIdx)}
              y1={padT}
              x2={toX(hoverIdx)}
              y2={baselineY}
              stroke="#64748B"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
            {series.map((s) => {
              const val = s.values[hoverIdx];
              if (val === undefined) return null;
              const cy = s.axis === 'right' ? toRightY(val) : toLeftY(val);
              return (
                <circle
                  key={s.id}
                  cx={toX(hoverIdx)}
                  cy={cy}
                  r={compact ? 3 : 4}
                  fill="#FFFFFF"
                  stroke={s.color}
                  strokeWidth={2}
                />
              );
            })}
          </g>
        )}
      </svg>

      {/* Crisp Floating Tooltip */}
      {hoverIdx !== null && count > 1 && (
        <div
          className="pointer-events-none absolute top-1 z-20 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] shadow-md backdrop-blur-sm"
          style={{
            left: hoverIdx > count * 0.65 ? undefined : `${Math.min(72, (hoverIdx / (count - 1)) * 82 + 8)}%`,
            right: hoverIdx > count * 0.65 ? `${Math.max(4, (1 - hoverIdx / (count - 1)) * 82 + 4)}%` : undefined,
          }}
        >
          {xLabels[hoverIdx] && (
            <div className="mb-1 border-b border-slate-100 pb-0.5 font-mono text-[10px] font-semibold text-slate-500 tabular-nums">
              {xLabels[hoverIdx]}
            </div>
          )}
          <div className="space-y-0.5">
            {series.map((s) => {
              const val = s.values[hoverIdx];
              if (val === undefined) return null;
              const unit = s.unit ?? (s.axis === 'right' ? rightUnit : leftUnit);
              return (
                <div key={s.id} className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 text-slate-600">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: s.color }}
                    />
                    {s.label}
                  </span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {val}
                    {unit}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

interface DonutSegment {
  label: string;
  count: number;
  color: string;
}

export const HeadwayDonutChart: React.FC<{
  segments: DonutSegment[];
  total: number;
}> = ({ segments, total }) => {
  const [hovered, setHovered] = useState<string | null>(null);
  const size = 148;
  const cx = size / 2;
  const cy = size / 2;
  const r = 52;
  const circ = 2 * Math.PI * r;
  const safeTotal = Math.max(1, total);

  let cumulativePct = 0;

  return (
    <div className="flex flex-col sm:flex-row items-center gap-5">
      <div className="relative shrink-0">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke="#F1F5F9"
            strokeWidth={16}
          />
          {segments.map((seg) => {
            const pct = seg.count / safeTotal;
            const dashLen = pct * circ;
            const dashOffset = -cumulativePct * circ;
            cumulativePct += pct;
            if (seg.count === 0) return null;
            const active = hovered === seg.label;
            return (
              <circle
                key={seg.label}
                cx={cx}
                cy={cy}
                r={r}
                fill="none"
                stroke={seg.color}
                strokeWidth={active ? 20 : 16}
                strokeDasharray={`${Math.max(0, dashLen - 2)} ${circ}`}
                strokeDashoffset={dashOffset}
                transform={`rotate(-90 ${cx} ${cy})`}
                className="transition-all duration-200 cursor-pointer"
                onMouseEnter={() => setHovered(seg.label)}
                onMouseLeave={() => setHovered(null)}
              />
            );
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {hovered
              ? segments.find((s) => s.label === hovered)?.count ?? total
              : total}
          </span>
          <span className="text-[10px] font-medium text-slate-500">
            {hovered ? hovered.split(' ')[0] : 'Active Buses'}
          </span>
        </div>
      </div>

      <div className="flex-1 w-full space-y-2.5">
        {segments.map((seg) => {
          const pct = Math.round((seg.count / safeTotal) * 100);
          return (
            <div
              key={seg.label}
              onMouseEnter={() => setHovered(seg.label)}
              onMouseLeave={() => setHovered(null)}
              className={`rounded-lg px-2 py-1 transition-colors cursor-default ${
                hovered === seg.label ? 'bg-slate-50' : ''
              }`}
            >
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-2 font-medium text-slate-700">
                  <span
                    className="h-2.5 w-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: seg.color }}
                  />
                  {seg.label}
                </span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  {seg.count} ({pct}%)
                </span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{ width: `${pct}%`, backgroundColor: seg.color }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/**
 * ywnch/buskit plot_1D equivalent:
 * 1-D corridor schematic showing stop positions, active buses, <300m spacing bunching pairs, and holds.
 */
export const BuskitCorridor1DChart: React.FC<{
  route: TransitRoute;
  stops?: TransitStop[];
  buses: SimulatedBus[];
  selectedStopId?: string | null;
  onSelectStop?: (stopId: string) => void;
  onSelectBus?: (busId: string) => void;
}> = ({ route, stops: stopsOverride, buses, selectedStopId, onSelectStop, onSelectBus }) => {
  const [hoveredBus, setHoveredBus] = useState<SimulatedBus | null>(null);

  const w = 860;
  const h = 152;
  const padL = 32;
  const padR = 32;
  const axisY = 76;
  const plotW = w - padL - padR;
  const totalLen = Math.max(500, route.totalLengthMeters);

  const toX = (distMeters: number) =>
    padL + (Math.max(0, Math.min(totalLen, distMeters)) / totalLen) * plotW;

  const chartStops = stopsOverride ?? route.stops;

  const sortedBuses = useMemo(
    () => [...buses].sort((a, b) => a.distanceAlongRouteMeters - b.distanceAlongRouteMeters),
    [buses]
  );

  // Detect adjacent buses within Buskit 300m threshold
  const bunchedBrackets = useMemo(() => {
    const pairs: { x1: number; x2: number; gapM: number }[] = [];
    for (let i = 0; i < sortedBuses.length - 1; i++) {
      const a = sortedBuses[i];
      const b = sortedBuses[i + 1];
      const gap = b.distanceAlongRouteMeters - a.distanceAlongRouteMeters;
      if (gap < 340) {
        pairs.push({
          x1: toX(a.distanceAlongRouteMeters),
          x2: toX(b.distanceAlongRouteMeters),
          gapM: Math.round(gap),
        });
      }
    }
    return pairs;
  }, [sortedBuses, totalLen]);

  return (
    <div className="relative w-full select-none">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto overflow-visible">
        {/* Corridor Rail */}
        <line
          x1={padL}
          y1={axisY}
          x2={w - padR}
          y2={axisY}
          stroke="#CBD5E1"
          strokeWidth={4}
          strokeLinecap="round"
        />
        <line
          x1={padL}
          y1={axisY}
          x2={w - padR}
          y2={axisY}
          stroke={route.color}
          strokeOpacity={0.35}
          strokeWidth={4}
          strokeLinecap="round"
        />

        {/* Buskit <300m spacing alert brackets */}
        {bunchedBrackets.map((pair, idx) => (
          <g key={idx}>
            <rect
              x={Math.min(pair.x1, pair.x2) - 8}
              y={axisY - 22}
              width={Math.max(18, Math.abs(pair.x2 - pair.x1) + 16)}
              height={44}
              rx={8}
              fill="#FEE2E2"
              fillOpacity={0.7}
              stroke="#DC2626"
              strokeWidth={1.2}
              strokeDasharray="3 2"
            />
            <text
              x={(pair.x1 + pair.x2) / 2}
              y={axisY - 27}
              textAnchor="middle"
              className="fill-red-700 text-[9px] font-mono font-bold tabular-nums"
            >
              {pair.gapM}m bunch
            </text>
          </g>
        ))}

        {/* Corridor Stops */}
        {chartStops.map((stop, idx) => {
          const x = toX(stop.distanceAlongRouteMeters);
          const isSelected = selectedStopId === stop.stopId;
          const labelTop = idx % 2 === 0;
          const shortLabel =
            stop.stopName.length > 12 ? `${stop.stopName.slice(0, 11)}…` : stop.stopName;

          return (
            <g
              key={stop.stopId}
              className="cursor-pointer"
              onClick={() => onSelectStop?.(stop.stopId)}
            >
              <line
                x1={x}
                y1={axisY - (labelTop ? 12 : 6)}
                x2={x}
                y2={axisY + (labelTop ? 6 : 12)}
                stroke={isSelected ? '#1A73E8' : '#94A3B8'}
                strokeWidth={isSelected ? 2 : 1.2}
              />
              <circle
                cx={x}
                cy={axisY}
                r={isSelected ? 5.5 : stop.isControlPoint ? 4.5 : 3.2}
                fill={isSelected ? '#1A73E8' : '#FFFFFF'}
                stroke={isSelected ? '#1E3A8A' : stop.isControlPoint ? '#0F172A' : '#64748B'}
                strokeWidth={stop.isControlPoint ? 2 : 1.5}
              />
              <text
                x={x}
                y={labelTop ? axisY - 17 : axisY + 24}
                textAnchor="middle"
                className={`text-[9px] ${
                  isSelected ? 'fill-blue-700 font-bold' : 'fill-slate-600 font-medium'
                }`}
              >
                {shortLabel}
              </text>
              <text
                x={x}
                y={labelTop ? axisY - 28 : axisY + 34}
                textAnchor="middle"
                className="fill-slate-400 text-[8px] font-mono tabular-nums"
              >
                {(stop.distanceAlongRouteMeters / 1000).toFixed(1)}km
              </text>
            </g>
          );
        })}

        {/* Active Buses on 1-D Line */}
        {sortedBuses.map((bus) => {
          const x = toX(bus.distanceAlongRouteMeters);
          const color =
            bus.bunchingStatus === 'BUNCHED'
              ? '#DC2626'
              : bus.state === 'HOLDING' || bus.bunchingStatus === 'CONVERGING'
              ? '#D97706'
              : '#16A34A';

          return (
            <g
              key={bus.busId}
              className="cursor-pointer"
              onMouseEnter={() => setHoveredBus(bus)}
              onMouseLeave={() => setHoveredBus(null)}
              onClick={() => onSelectBus?.(bus.busId)}
            >
              <circle
                cx={x}
                cy={axisY}
                r={10}
                fill={color}
                fillOpacity={0.18}
              />
              <circle
                cx={x}
                cy={axisY}
                r={6.5}
                fill={color}
                stroke="#FFFFFF"
                strokeWidth={2}
              />
              <text
                x={x}
                y={axisY + 3}
                textAnchor="middle"
                className="fill-white text-[7px] font-mono font-bold tabular-nums"
              >
                {bus.fleetCode.split('-')[1] ?? bus.fleetCode}
              </text>
            </g>
          );
        })}
      </svg>

      {hoveredBus && (
        <div className="pointer-events-none absolute right-2 top-1 z-20 rounded-lg border border-slate-200 bg-white/95 px-3 py-2 text-[11px] shadow-md">
          <div className="font-semibold text-slate-900">
            {hoveredBus.fleetCode} · {hoveredBus.state}
          </div>
          <div className="mt-0.5 text-slate-600 tabular-nums font-mono">
            {(hoveredBus.distanceAlongRouteMeters / 1000).toFixed(2)} km · {hoveredBus.speedKmh} km/h
          </div>
          <div className="mt-0.5 text-slate-600 tabular-nums font-mono">
            Gap {hoveredBus.physicalSpacingMeters} m · Bunching model score{' '}
            {hoveredBus.predictions.bunchingProbability === null
              ? 'unavailable'
              : `${hoveredBus.predictions.bunchingProbability}%`}
          </div>
        </div>
      )}
    </div>
  );
};

/**
 * ywnch/buskit plot_headway equivalent:
 * Chronological arrival headways at a specific stop against the scheduled headway baseline.
 */
export const BuskitStopHeadwayBars: React.FC<{
  stop: TransitStop;
  scheduledHeadwaySec: number;
}> = ({ stop, scheduledHeadwaySec }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const samples = stop.recentHeadways ?? [];

  const w = 480;
  const h = 195;
  const padL = 38;
  const padR = 14;
  const padT = 18;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const maxHwMin = Math.max(
    (scheduledHeadwaySec / 60) * 1.45,
    ...samples.map((s) => s.headwaySec / 60),
    10
  );
  const targetMin = scheduledHeadwaySec / 60;
  const toY = (minVal: number) => padT + plotH - (minVal / maxHwMin) * plotH;
  const barSlot = plotW / Math.max(1, samples.length);
  const barW = Math.min(28, Math.max(10, barSlot * 0.62));

  if (samples.length === 0) {
    return (
      <div className="flex h-[195px] w-full items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-4 text-center text-xs text-slate-500">
        Waiting for 2+ live bus crossings at {stop.stopName}…
      </div>
    );
  }

  return (
    <div className="relative w-full select-none">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto overflow-visible">
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const val = maxHwMin * frac;
          const y = toY(val);
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#F1F5F9" />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono tabular-nums"
              >
                {val.toFixed(0)}m
              </text>
            </g>
          );
        })}

        {/* Target Headway Dashed Line */}
        <line
          x1={padL}
          y1={toY(targetMin)}
          x2={w - padR}
          y2={toY(targetMin)}
          stroke="#1A73E8"
          strokeWidth={1.4}
          strokeDasharray="4 4"
        />
        <text
          x={w - padR}
          y={toY(targetMin) - 5}
          textAnchor="end"
          className="fill-blue-600 text-[9px] font-semibold font-mono tabular-nums"
        >
          Target {targetMin.toFixed(1)}m
        </text>

        {/* Arrival Bars */}
        {samples.map((sample, idx) => {
          const hwMin = sample.headwaySec / 60;
          const ratio = sample.headwaySec / Math.max(60, scheduledHeadwaySec);
          const color =
            ratio < 0.42
              ? '#DC2626'
              : ratio < 0.72
              ? '#D97706'
              : ratio <= 1.25
              ? '#16A34A'
              : '#0284C7';
          const x = padL + idx * barSlot + (barSlot - barW) / 2;
          const y = toY(hwMin);
          const barHeight = Math.max(3, padT + plotH - y);

          return (
            <g
              key={`${sample.fleetCode}_${idx}`}
              className="cursor-pointer"
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
            >
              <rect
                x={x}
                y={y}
                width={barW}
                height={barHeight}
                rx={4}
                fill={color}
                fillOpacity={hoverIdx === idx ? 1 : 0.85}
              />
              <text
                x={x + barW / 2}
                y={h - 16}
                textAnchor="middle"
                className="fill-slate-500 text-[8px] font-mono tabular-nums"
              >
                {sample.fleetCode.split('-')[1] ?? sample.fleetCode}
              </text>
            </g>
          );
        })}
      </svg>

      {hoverIdx !== null && samples[hoverIdx] && (
        <div className="pointer-events-none absolute right-2 top-1 z-20 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] shadow-md">
          <div className="font-semibold text-slate-900">
            {samples[hoverIdx].fleetCode}
          </div>
          <div className="font-mono text-slate-600 tabular-nums">
            Headway {(samples[hoverIdx].headwaySec / 60).toFixed(1)}m ({samples[hoverIdx].headwaySec}s)
          </div>
          <div className="font-mono text-slate-500 tabular-nums">
            Dwell {samples[hoverIdx].dwellSec}s · Delay {samples[hoverIdx].delaySec === null
              ? 'unavailable'
              : samples[hoverIdx].delaySec >= 0
                ? `+${samples[hoverIdx].delaySec}s`
                : `${samples[hoverIdx].delaySec}s`}
          </div>
        </div>
      )}
    </div>
  );
};

/**
 * ywnch/buskit sim_pwt equivalent:
 * Stop-by-stop expected passenger wait time bars overlaid with empirical dwell q-factor spline.
 */
export const BuskitStopWaitQChart: React.FC<{
  stops: TransitStop[];
  selectedStopId?: string | null;
  onSelectStop?: (stopId: string) => void;
}> = ({ stops, selectedStopId, onSelectStop }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const w = 480;
  const h = 195;
  const padL = 38;
  const padR = 38;
  const padT = 18;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const baselineY = padT + plotH;

  const maxWaitMin = Math.max(6, ...stops.map((s) => s.expectedWaitSec / 60));
  const maxQ = Math.max(0.22, ...stops.map((s) => s.qFactor));
  const slotW = plotW / Math.max(1, stops.length);
  const barW = Math.min(26, Math.max(8, slotW * 0.56));

  const toWaitY = (minVal: number) => padT + plotH - (minVal / maxWaitMin) * plotH;
  const toQY = (qVal: number) => padT + plotH - (qVal / maxQ) * plotH;

  const qPoints = stops.map((s, idx) => ({
    x: padL + idx * slotW + slotW / 2,
    y: toQY(s.qFactor),
  }));
  const qSpline = buildSmoothSplinePath(qPoints, padT, baselineY);

  return (
    <div className="relative w-full select-none">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto overflow-visible">
        {[0, 0.5, 1].map((frac) => {
          const y = padT + plotH * (1 - frac);
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#F1F5F9" />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono tabular-nums"
              >
                {(maxWaitMin * frac).toFixed(0)}m
              </text>
              <text
                x={w - padR + 6}
                y={y + 3}
                textAnchor="start"
                className="fill-amber-600 text-[10px] font-mono tabular-nums"
              >
                {Math.round(maxQ * frac * 100)}%
              </text>
            </g>
          );
        })}

        {stops.map((st, idx) => {
          const waitMin = st.expectedWaitSec / 60;
          const x = padL + idx * slotW + (slotW - barW) / 2;
          const y = toWaitY(waitMin);
          const barH = Math.max(3, baselineY - y);
          const active = selectedStopId === st.stopId || hoverIdx === idx;

          return (
            <g
              key={st.stopId}
              className="cursor-pointer"
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
              onClick={() => onSelectStop?.(st.stopId)}
            >
              <rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx={4}
                fill={active ? '#1A73E8' : '#93C5FD'}
              />
              <text
                x={x + barW / 2}
                y={h - 16}
                textAnchor="middle"
                className={`text-[8px] font-mono tabular-nums ${
                  selectedStopId === st.stopId ? 'fill-blue-700 font-bold' : 'fill-slate-500'
                }`}
              >
                S{st.sequence}
              </text>
            </g>
          );
        })}

        {qPoints.length > 1 && (
          <>
            <path
              d={qSpline}
              fill="none"
              stroke="#D97706"
              strokeWidth={2.2}
              strokeLinecap="round"
            />
            {qPoints.map((pt, i) => (
              <circle
                key={i}
                cx={pt.x}
                cy={pt.y}
                r={hoverIdx === i ? 4.5 : 2.8}
                fill="#FFFFFF"
                stroke="#D97706"
                strokeWidth={1.8}
              />
            ))}
          </>
        )}
      </svg>

      {hoverIdx !== null && stops[hoverIdx] && (
        <div className="pointer-events-none absolute right-2 top-1 z-20 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] shadow-md">
          <div className="font-semibold text-slate-900">
            S{stops[hoverIdx].sequence} · {stops[hoverIdx].stopName}
          </div>
          <div className="font-mono text-slate-600 tabular-nums">
            Exp Wait {(stops[hoverIdx].expectedWaitSec / 60).toFixed(1)}m · q = {(stops[hoverIdx].qFactor * 100).toFixed(1)}%
          </div>
          <div className="font-mono text-slate-500 tabular-nums">
            Queue {stops[hoverIdx].waitingPassengers} pax · Avg Dwell {stops[hoverIdx].avgDwellSec}s
          </div>
        </div>
      )}
    </div>
  );
};
