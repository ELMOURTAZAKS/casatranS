import React, { useState } from 'react';
import { Cpu, CheckCircle2, AlertCircle, Play, Sparkles, X } from 'lucide-react';
import type { SimulatedBus, TransitRoute } from '../shared/types';
import { formatSec } from './BusInspectorDrawer';

interface CpSatOptimizerModalProps {
  isOpen: boolean;
  routes: TransitRoute[];
  buses: SimulatedBus[];
  onClose: () => void;
  onApplyHold: (busId: string, holdSec: number) => void;
}

interface CpSatDecision {
  bus_id: string;
  recommended_hold_sec: number;
  target_departure_sec: number;
  reason: string;
}

interface CpSatResponse {
  status: string;
  solver: string;
  corridor_id: string;
  solver_time_ms: number;
  decisions: CpSatDecision[];
}

export const CpSatOptimizerModal: React.FC<CpSatOptimizerModalProps> = ({
  isOpen,
  routes,
  buses,
  onClose,
  onApplyHold,
}) => {
  const [selectedRouteId, setSelectedRouteId] = useState<string>(routes[0]?.routeId ?? '');
  const [optimizing, setOptimizing] = useState(false);
  const [result, setResult] = useState<CpSatResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const activeRoute = routes.find((r) => r.routeId === selectedRouteId) ?? routes[0];
  const corridorBuses = buses.filter((b) => b.routeId === activeRoute?.routeId);

  const handleRunOptimization = async () => {
    if (!activeRoute) return;
    setOptimizing(true);
    setErrorMsg(null);
    setResult(null);

    try {
      const payloadBuses = corridorBuses.map((b) => ({
        bus_id: b.busId,
        route_id: b.routeId,
        scheduled_headway_sec: activeRoute.scheduledHeadwaySec,
        current_headway_sec: b.forwardHeadwaySec,
        scheduled_arrival_sec: Math.round(b.predictions.nextStopScheduledEtaSec ?? 60),
        estimated_arrival_sec: Math.round(b.predictions.nextStopEtaSec ?? 60),
        passenger_load: b.passengerLoad,
        waiting_passengers: 18,
        max_hold_sec: 75,
        min_headway_sec: Math.round(activeRoute.scheduledHeadwaySec * 0.5),
      }));

      const res = await fetch('/api/dispatch/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          corridor_id: activeRoute.routeId,
          scheduled_headway_sec: activeRoute.scheduledHeadwaySec,
          buses: payloadBuses,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to execute CP-SAT optimization.');
      }
      setResult(data as CpSatResponse);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'CP-SAT optimization request failed.');
    } finally {
      setOptimizing(false);
    }
  };

  const handleApplyAllDecisions = () => {
    if (!result || !result.decisions) return;
    for (const dec of result.decisions) {
      if (dec.recommended_hold_sec > 0) {
        onApplyHold(dec.bus_id, dec.recommended_hold_sec);
      }
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs">
      <div className="relative w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4 bg-slate-900 text-white">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg bg-blue-600/30 p-2 text-blue-400">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold">Google OR-Tools CP-SAT Corridor Dispatch</h2>
              <p className="text-xs text-slate-400">
                Mathematical headway equalization &amp; holding optimization
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Select Corridor for CP-SAT Solver
              </label>
              <select
                value={selectedRouteId}
                onChange={(e) => setSelectedRouteId(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 shadow-xs focus:border-blue-500 focus:outline-hidden"
              >
                {routes.map((r) => {
                  const lineBusCount = buses.filter((b) => b.routeId === r.routeId).length;
                  return (
                    <option key={r.routeId} value={r.routeId}>
                      {r.shortName} · {r.longName} ({lineBusCount} buses)
                    </option>
                  );
                })}
              </select>
            </div>

            <button
              type="button"
              onClick={() => void handleRunOptimization()}
              disabled={optimizing}
              className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-blue-700 transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap self-end"
            >
              {optimizing ? (
                <>
                  <Cpu className="h-4 w-4 animate-spin" />
                  Running CP-SAT Solver...
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" />
                  Run CP-SAT Optimizer
                </>
              )}
            </button>
          </div>

          {errorMsg && (
            <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {result && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
                  <span>
                    Solver Status: <strong>{result.status}</strong> via <strong>{result.solver}</strong> ({result.solver_time_ms} ms)
                  </span>
                </div>
                <span className="font-mono text-[11px] text-emerald-700">
                  Corridor {result.corridor_id}
                </span>
              </div>

              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Bus Fleet</th>
                      <th className="px-4 py-2.5 font-medium text-right">Recommended Hold</th>
                      <th className="px-4 py-2.5 font-medium text-right">Target Departure</th>
                      <th className="px-4 py-2.5 font-medium">Optimization Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {result.decisions.map((dec) => {
                      const matchingBus = buses.find((b) => b.busId === dec.bus_id);
                      return (
                        <tr key={dec.bus_id} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-semibold text-slate-900">
                            {matchingBus?.fleetCode ?? dec.bus_id}
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums text-right font-bold text-blue-600">
                            {dec.recommended_hold_sec > 0 ? `${dec.recommended_hold_sec}s` : '0s (No hold)'}
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums text-right text-slate-700">
                            {formatSec(dec.target_departure_sec)}
                          </td>
                          <td className="px-4 py-3 text-slate-600 text-[11px]">
                            {dec.reason}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 border-t border-slate-100 px-6 py-4 bg-slate-50">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            Close
          </button>
          {result && result.decisions && result.decisions.length > 0 && (
            <button
              type="button"
              onClick={handleApplyAllDecisions}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 transition-colors cursor-pointer"
            >
              Apply All CP-SAT Holdings
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
