import React, { useMemo, useState } from 'react';
import { Activity, ChevronDown, ChevronUp } from 'lucide-react';
import type { BunchingTrendPoint, RoutePerformanceMetric } from '../shared/types';
import { formatSec } from './BusInspectorDrawer';
import { SplineAreaChart } from './charts/TransitCharts';

interface QuickBunchingChartProps {
  bunchingTrend: BunchingTrendPoint[];
  routePerformance: RoutePerformanceMetric[];
  spacingBunchedCount: number;
  onOpenFullAnalytics: () => void;
  onSelectRoute: (routeId: string) => void;
}

export const QuickBunchingChart: React.FC<QuickBunchingChartProps> = ({
  bunchingTrend,
  routePerformance,
  spacingBunchedCount,
  onOpenFullAnalytics,
  onSelectRoute,
}) => {
  const [expanded, setExpanded] = useState(false);

  const latest = bunchingTrend[bunchingTrend.length - 1];

  const { xLabels, series } = useMemo(() => {
    const labels = bunchingTrend.map((p) => formatSec(p.simTimeSec));
    return {
      xLabels: labels,
      series: [
        {
          id: 'converging',
          label: 'Converging',
          color: '#D97706',
          values: bunchingTrend.map((p) => p.convergingCount),
          fillArea: true,
          fillOpacity: 0.16,
          strokeWidth: 1.8,
        },
        {
          id: 'bunched',
          label: 'Bunched',
          color: '#DC2626',
          values: bunchingTrend.map((p) => p.bunchedCount),
          fillArea: true,
          fillOpacity: 0.25,
          strokeWidth: 2.2,
        },
      ],
    };
  }, [bunchingTrend]);

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-3">
      <div className="pointer-events-auto w-full max-w-3xl rounded-xl border border-slate-200/95 bg-white/95 shadow-lg backdrop-blur-md transition-all duration-200">
        {/* Compact Header Bar */}
        <div className="flex items-center justify-between gap-3 px-4 py-2 text-xs">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-2 font-semibold text-slate-900 hover:text-blue-700 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Activity className="h-3.5 w-3.5 text-blue-600" />
            <span>Live Bunching Monitor</span>
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
            )}
          </button>

          <div className="flex items-center gap-3 overflow-hidden">
            {latest && (
              <div className="hidden sm:flex items-center gap-2 text-[11px] text-slate-600 font-mono tabular-nums truncate">
                <span className={latest.bunchedCount > 0 ? 'font-semibold text-red-700' : 'text-emerald-700 font-semibold'}>
                  {latest.bunchedCount} bunched
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className={spacingBunchedCount > 0 ? 'font-semibold text-red-700' : ''}>
                  {spacingBunchedCount} &lt;300m
                </span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>{latest.convergingCount} conv</span>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span>CV {latest.headwayCV}%</span>
              </div>
            )}
            <button
              type="button"
              onClick={onOpenFullAnalytics}
              className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Full Analytics →
            </button>
          </div>
        </div>

        {/* Expanded Smooth Spline Sparkline + 12-Line Regularity Grid */}
        {expanded && (
          <div className="grid grid-cols-1 gap-3 border-t border-slate-100 px-4 py-3 md:grid-cols-12 items-center">
            <div className="md:col-span-5">
              <div className="mb-1 flex items-center justify-between text-[10px] font-medium text-slate-500">
                <span>Bunching &amp; Convergence Spline</span>
                <span className="inline-flex items-center gap-2.5">
                  <span className="inline-flex items-center gap-1 text-red-700">
                    <span className="h-1.5 w-2.5 rounded-full bg-red-600" /> Bunched
                  </span>
                  <span className="inline-flex items-center gap-1 text-amber-700">
                    <span className="h-1.5 w-2.5 rounded-full bg-amber-600" /> Conv
                  </span>
                </span>
              </div>
              <SplineAreaChart
                series={series}
                xLabels={xLabels}
                height={84}
                leftMaxFloor={5}
                compact
              />
            </div>

            <div className="md:col-span-7 grid grid-cols-3 sm:grid-cols-4 gap-1.5">
              {routePerformance.map((rp) => {
                const hasBunch = rp.bunchedCount > 0 || rp.spacingBunchedCount > 0;
                const hasConv = rp.convergingCount > 0;
                return (
                  <button
                    key={rp.routeId}
                    type="button"
                    onClick={() => onSelectRoute(rp.routeId)}
                    className="rounded-lg border border-slate-200 bg-slate-50/80 px-2 py-1.5 text-left hover:border-blue-300 hover:bg-blue-50/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-bold text-slate-900">
                        {rp.shortName}
                      </span>
                      <span
                        className={`font-mono tabular-nums text-[10px] font-semibold ${
                          hasBunch
                            ? 'text-red-700'
                            : hasConv
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                        }`}
                      >
                        {rp.onTimePct}%
                      </span>
                    </div>
                    <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${rp.onTimePct}%`,
                          backgroundColor: hasBunch
                            ? '#DC2626'
                            : hasConv
                            ? '#D97706'
                            : '#16A34A',
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
