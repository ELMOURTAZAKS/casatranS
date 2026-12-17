import React, { useMemo } from 'react';
import type { HoldingEvent, SimulatedBus, TimeSpacePoint, TransitRoute } from '../shared/types';
import { formatSec } from './BusInspectorDrawer';
import { BuskitCorridor1DChart, buildSmoothSplinePath } from './charts/TransitCharts';

interface TimeSpaceViewProps {
  routes: TransitRoute[];
  buses: SimulatedBus[];
  history: TimeSpacePoint[];
  holdingEvents: HoldingEvent[];
  selectedRouteId: string | 'ALL';
  onSelectRoute: (routeId: string) => void;
}

const BUS_LINE_COLORS = ['#1A73E8', '#0D9488', '#7C3AED', '#D97706', '#DC2626', '#0284C7'];

export const TimeSpaceView: React.FC<TimeSpaceViewProps> = ({
  routes,
  buses,
  history,
  holdingEvents,
  selectedRouteId,
  onSelectRoute,
}) => {
  const activeRoute = useMemo(() => {
    if (selectedRouteId !== 'ALL') {
      return routes.find((r) => r.routeId === selectedRouteId) ?? routes[0];
    }
    return routes[0];
  }, [routes, selectedRouteId]);

  const routeHistory = useMemo(() => {
    if (!activeRoute) return [];
    return history.filter((pt) => pt.routeId === activeRoute.routeId);
  }, [history, activeRoute]);

  const busSeries = useMemo(() => {
    const grouped: Record<string, TimeSpacePoint[]> = {};
    for (const pt of routeHistory) {
      if (!grouped[pt.fleetCode]) grouped[pt.fleetCode] = [];
      grouped[pt.fleetCode].push(pt);
    }
    return Object.entries(grouped).map(([fleetCode, pts], idx) => ({
      fleetCode,
      color: BUS_LINE_COLORS[idx % BUS_LINE_COLORS.length],
      pts: [...pts].sort((a, b) => a.simTimeSec - b.simTimeSec),
    }));
  }, [routeHistory]);

  const routeBuses = useMemo(
    () => (activeRoute ? buses.filter((b) => b.routeId === activeRoute.routeId) : []),
    [buses, activeRoute]
  );

  if (!activeRoute) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 text-sm text-slate-500">
        No route selected for Time-Space analysis.
      </div>
    );
  }

  const width = 900;
  const height = 430;
  const padLeft = 175;
  const padRight = 28;
  const padTop = 24;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const times = routeHistory.map((p) => p.simTimeSec);
  const minT = times.length > 0 ? Math.min(...times) : 0;
  const maxT = times.length > 0 ? Math.max(minT + 60, ...times) : 300;
  const maxDist = Math.max(1000, activeRoute.totalLengthMeters);

  const toX = (t: number) => padLeft + ((t - minT) / Math.max(1, maxT - minT)) * plotW;
  const toY = (d: number) => padTop + plotH - (d / maxDist) * plotH;

  const buildSegments = (pts: TimeSpacePoint[]) => {
    const segments: TimeSpacePoint[][] = [];
    let current: TimeSpacePoint[] = [];
    for (let i = 0; i < pts.length; i++) {
      if (
        i > 0 &&
        (pts[i].simTimeSec < pts[i - 1].simTimeSec ||
          Math.abs(pts[i].distanceMeters - pts[i - 1].distanceMeters) > 1500)
      ) {
        if (current.length > 1) segments.push(current);
        current = [pts[i]];
      } else {
        current.push(pts[i]);
      }
    }
    if (current.length > 1) segments.push(current);
    return segments;
  };

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6">
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Header & Corridor Selector */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Buskit Time-Space Trajectory &amp; 1-D Spacing
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Parallel smooth trajectories show nominal headways; red halos mark &lt;300 m bunching; amber nodes mark control holds.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="hidden sm:flex items-center gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-1.5 text-xs font-mono tabular-nums text-slate-700">
              <span>Corridor Length: {(activeRoute.totalLengthMeters / 1000).toFixed(1)} km</span>
              <span className="text-slate-300">·</span>
              <span>Base Speed: {activeRoute.baseSpeedKmh} km/h</span>
            </div>
            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
              {routes.map((r) => (
                <button
                  key={r.routeId}
                  type="button"
                  onClick={() => onSelectRoute(r.routeId)}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeRoute.routeId === r.routeId
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {r.shortName}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Buskit 1-D Live Corridor Strip */}
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="mb-1 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-900">
              Active Vehicles on {activeRoute.shortName} (1-D Corridor Line)
            </span>
            <span className="font-mono tabular-nums text-[11px] text-slate-500">
              Target Headway {formatSec(activeRoute.scheduledHeadwaySec)} · Red brackets indicate Buskit &lt;300m bunching
            </span>
          </div>
          <BuskitCorridor1DChart route={activeRoute} buses={routeBuses} />
        </div>

        {/* Smooth Time-Space Trajectory Chart */}
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-medium text-slate-700">
              {activeRoute.shortName} · {activeRoute.longName} · Target Headway{' '}
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {formatSec(activeRoute.scheduledHeadwaySec)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              {busSeries.map((s) => (
                <span key={s.fleetCode} className="inline-flex items-center gap-1.5 text-slate-700">
                  <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: s.color }} />
                  <span className="font-mono tabular-nums font-medium">{s.fleetCode}</span>
                </span>
              ))}
            </div>
          </div>

          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              className="w-full min-w-[640px] h-auto"
              role="img"
              aria-label="Bus Time-Space Trajectory Diagram"
            >
              {activeRoute.stops.map((stop) => {
                const y = toY(stop.distanceAlongRouteMeters);
                return (
                  <g key={stop.stopId}>
                    <line
                      x1={padLeft}
                      y1={y}
                      x2={width - padRight}
                      y2={y}
                      stroke={stop.isControlPoint ? '#CBD5E1' : '#F1F5F9'}
                      strokeDasharray={stop.isControlPoint ? '4 3' : undefined}
                      strokeWidth={1}
                    />
                    <text
                      x={padLeft - 8}
                      y={y + 3}
                      textAnchor="end"
                      className="fill-slate-600 text-[10px]"
                    >
                      {stop.stopName.length > 23
                        ? `${stop.stopName.slice(0, 22)}…`
                        : stop.stopName}
                    </text>
                  </g>
                );
              })}

              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const t = minT + (maxT - minT) * frac;
                const x = toX(t);
                return (
                  <g key={frac}>
                    <line
                      x1={x}
                      y1={padTop}
                      x2={x}
                      y2={height - padBottom}
                      stroke="#F1F5F9"
                      strokeWidth={1}
                    />
                    <text
                      x={x}
                      y={height - 14}
                      textAnchor="middle"
                      className="fill-slate-500 text-[10px] font-mono tabular-nums"
                    >
                      {formatSec(t)}
                    </text>
                  </g>
                );
              })}

              <line
                x1={padLeft}
                y1={padTop}
                x2={padLeft}
                y2={height - padBottom}
                stroke="#CBD5E1"
                strokeWidth={1}
              />
              <line
                x1={padLeft}
                y1={height - padBottom}
                x2={width - padRight}
                y2={height - padBottom}
                stroke="#CBD5E1"
                strokeWidth={1}
              />

              {busSeries.map((series) =>
                buildSegments(series.pts).map((seg, segIdx) => {
                  const pts = seg.map((pt) => ({
                    x: toX(pt.simTimeSec),
                    y: toY(pt.distanceMeters),
                  }));
                  const pathD = buildSmoothSplinePath(pts, padTop, height - padBottom, 0.3);
                  return (
                    <g key={`${series.fleetCode}_${segIdx}`}>
                      <path
                        d={pathD}
                        fill="none"
                        stroke={series.color}
                        strokeWidth={2.4}
                        strokeLinecap="round"
                      />
                      {seg
                        .filter((p) => p.isHolding || p.bunchingStatus === 'BUNCHED')
                        .map((pt, idx) => (
                          <circle
                            key={idx}
                            cx={toX(pt.simTimeSec)}
                            cy={toY(pt.distanceMeters)}
                            r={3.2}
                            fill={pt.isHolding ? '#D97706' : '#DC2626'}
                            stroke="#FFFFFF"
                            strokeWidth={1}
                          />
                        ))}
                    </g>
                  );
                })
              )}
            </svg>
          </div>
        </div>

        {/* Route Headways & Recent Holding Interventions */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Corridor Headway &amp; Spacing ({activeRoute.shortName})
            </h3>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 font-medium">Bus</th>
                    <th className="py-2 font-medium">Dir</th>
                    <th className="py-2 font-medium">1-D Gap</th>
                    <th className="py-2 font-medium">Fwd Gap</th>
                    <th className="py-2 font-medium">Status</th>
                    <th className="py-2 font-medium text-right">Rec. Hold</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {routeBuses.map((b) => (
                    <tr key={b.busId}>
                      <td className="py-2 font-mono tabular-nums font-semibold text-slate-900">
                        {b.fleetCode}
                      </td>
                      <td className="py-2 font-mono text-[11px] font-semibold text-slate-600">
                        {b.direction === 'INBOUND' ? 'IN' : 'OUT'}
                      </td>
                      <td className="py-2 font-mono tabular-nums text-slate-700">
                        {b.physicalSpacingMeters} m
                      </td>
                      <td className="py-2 font-mono tabular-nums text-slate-700">
                        {formatSec(b.forwardHeadwaySec)}
                      </td>
                      <td className="py-2 font-medium">
                        <span
                          className={
                            b.bunchingStatus === 'BUNCHED'
                              ? 'text-red-700'
                              : b.bunchingStatus === 'CONVERGING'
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                          }
                        >
                          {b.bunchingStatus}
                        </span>
                      </td>
                      <td className="py-2 font-mono tabular-nums text-right font-semibold text-slate-900">
                        {b.predictions.recommendedHoldSec > 0
                          ? `${b.predictions.recommendedHoldSec}s`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Recent Holding &amp; Equalization Actions
            </h3>
            {holdingEvents.length === 0 ? (
              <p className="mt-4 text-xs text-slate-500">
                No holding actions triggered yet. Switch the Buskit Holding Policy or select a converging bus on the map to apply a control hold.
              </p>
            ) : (
              <div className="mt-3 max-h-60 overflow-y-auto divide-y divide-slate-100">
                {holdingEvents.slice(0, 12).map((ev) => (
                  <div key={ev.id} className="py-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900">
                        {ev.fleetCode} · Held {ev.holdDurationSec}s at {ev.stopName}
                      </span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-500">
                        t={formatSec(ev.simTimeSec)} · {ev.mode}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500">{ev.reason}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
