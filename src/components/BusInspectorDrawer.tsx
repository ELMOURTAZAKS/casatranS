import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bus,
  CheckCircle2,
  Clock,
  Crosshair,
  Gauge,
  PauseCircle,
  Play,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { SimulatedBus, TransitRoute, TransitStop } from '../shared/types';

interface BusInspectorDrawerProps {
  buses: SimulatedBus[];
  routes: TransitRoute[];
  selectedBus: SimulatedBus | null;
  selectedStop: { stop: TransitStop; route: TransitRoute } | null;
  simTimeSec: number;
  simClockBaseSec: number;
  followBus: boolean;
  onToggleFollowBus: () => void;
  onSelectBus: (busId: string | null) => void;
  onApplyHold: (busId: string, holdSec: number) => void;
  onReleaseHold: (busId: string) => void;
  onPerturbBus: (busId: string, delaySec: number) => void;
  onSurgeStop: (routeId: string, stopId: string, extraPax: number) => void;
}

type InspectorTab = 'roadmap' | 'intel' | 'controls';

export function formatSec(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const sign = sec < 0 ? '-' : '';
  const s = Math.abs(Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m === 0) return `${sign}${rem}s`;
  return `${sign}${m}m ${String(rem).padStart(2, '0')}s`;
}

export function formatClockTime(baseSec: number, offsetSec: number): string {
  const total = ((Math.round(baseSec + offsetSec) % 86400) + 86400) % 86400;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatScheduleDeviation(seconds: number | null): string {
  if (seconds === null) return 'Time unavailable';
  if (Math.abs(seconds) <= 15) return 'On schedule';
  return `${formatSec(Math.abs(seconds))} ${seconds > 0 ? 'late' : 'early'}`;
}

function formatDeviationBadge(seconds: number | null): string {
  if (seconds === null) return '—';
  const rounded = Math.round(seconds);
  if (rounded === 0) return 'On time';
  if (Math.abs(rounded) <= 15) {
    return `${rounded < 0 ? '-' : '+'}${Math.abs(rounded)}s`;
  }
  const absolute = formatSec(Math.abs(rounded));
  return `${rounded < 0 ? '-' : '+'}${absolute}`;
}

function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

function deviationBadgeClass(seconds: number | null): string {
  if (seconds === null) return 'text-slate-500';
  const absolute = Math.abs(seconds);
  if (absolute <= 60) return 'text-emerald-700';
  if (absolute <= 180) return 'text-amber-700';
  return 'text-red-700';
}

function passedDeviationBadgeClass(seconds: number | null): string {
  if (seconds === null) return 'text-slate-500';
  if (seconds < 0) return 'text-emerald-700';
  if (seconds <= 60) return 'text-emerald-700';
  if (seconds <= 180) return 'text-amber-700';
  return 'text-red-700';
}

export const BusInspectorDrawer: React.FC<BusInspectorDrawerProps> = ({
  buses,
  routes,
  selectedBus,
  selectedStop,
  simTimeSec,
  simClockBaseSec,
  followBus,
  onToggleFollowBus,
  onSelectBus,
  onApplyHold,
  onReleaseHold,
  onPerturbBus,
  onSurgeStop,
}) => {
  const [activeTab, setActiveTab] = useState<InspectorTab>('roadmap');

  const selectedBusRoute = useMemo(
    () => (selectedBus ? routes.find((r) => r.routeId === selectedBus.routeId) ?? null : null),
    [routes, selectedBus]
  );

  const directionalStops = useMemo(() => {
    if (!selectedBusRoute || !selectedBus) return [];
    const directional = selectedBusRoute.stops
      .filter((stop) => stop.direction === selectedBus.direction);
    if (directional.length > 0) {
      return [...directional].sort((a, b) => a.sequence - b.sequence);
    }
    return selectedBusRoute.stops
      .filter((stop) => !stop.direction)
      .sort((a, b) =>
        selectedBus.direction === 'INBOUND'
          ? b.sequence - a.sequence
          : a.sequence - b.sequence
      );
  }, [selectedBusRoute, selectedBus]);

  if (!selectedBus) {
    const sorted = [...buses].sort(
      (a, b) =>
        (b.predictions.bunchingProbability ?? -1) -
        (a.predictions.bunchingProbability ?? -1)
    );

    return (
      <div className="flex h-full flex-col bg-white border-l border-slate-200">
        <div className="border-b border-slate-200 px-4 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">
            Active Fleet & Bunching Watch
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Click any bus to open its live progress roadmap, Follow mode, and ML forecasts
          </p>
        </div>

        {selectedStop && (
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900 truncate">
                {selectedStop.stop.stopName}
              </span>
              <span className="tabular-nums text-xs text-slate-600 whitespace-nowrap">
                {selectedStop.route.shortName} · Stop #{selectedStop.stop.sequence}
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between text-xs text-slate-600">
              <span>
                Queue:{' '}
                <strong className="tabular-nums text-slate-900">
                  {selectedStop.stop.waitingPassengers} pax
                </strong>
              </span>
              <button
                type="button"
                onClick={() =>
                  onSurgeStop(selectedStop.route.routeId, selectedStop.stop.stopId, 14)
                }
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                +14 Pax Surge
              </button>
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {sorted.map((bus) => {
            const stateTone =
              bus.state === 'HOLDING'
                ? 'text-amber-700'
                : bus.bunchingStatus === 'BUNCHED'
                ? 'text-red-700'
                : bus.bunchingStatus === 'CONVERGING'
                ? 'text-amber-700'
                : 'text-emerald-700';

            const stateLabel =
              bus.state === 'HOLDING'
                ? `Holding ${Math.ceil(bus.activeHoldRemainingSec)}s`
                : bus.bunchingStatus === 'BUNCHED'
                ? 'Bunched'
                : bus.bunchingStatus === 'CONVERGING'
                ? 'Converging'
                : 'Nominal';

            return (
              <button
                key={bus.busId}
                type="button"
                onClick={() => onSelectBus(bus.busId)}
                className="w-full px-4 py-2.5 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="inline-flex h-5 min-w-[34px] items-center justify-center rounded px-1.5 text-[11px] font-bold text-white shrink-0"
                      style={{ backgroundColor: bus.routeColor }}
                    >
                      {bus.routeShortName}
                    </span>
                    <span className="tabular-nums text-xs font-semibold text-slate-900 truncate">
                      {bus.fleetCode}
                    </span>
                  </div>
                  <span className={`text-xs font-semibold whitespace-nowrap ${stateTone}`}>
                    {stateLabel}
                  </span>
                </div>

                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                  <span className="truncate max-w-[165px]">
                    <span className="font-mono font-semibold text-slate-600">
                      {bus.direction === 'INBOUND' ? 'IN' : 'OUT'}
                    </span>{' '}
                    · {bus.lastPassedStopName} → {bus.nextStopName}
                  </span>
                  <span className="tabular-nums text-slate-700 font-medium whitespace-nowrap">
                    {formatSec(bus.predictions.nextStopEtaSec)} ·{' '}
                    {bus.predictions.bunchingProbability === null
                      ? 'Score unavailable'
                      : `${bus.predictions.bunchingProbability}%`}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const pred = selectedBus.predictions;
  const loadPct = Math.min(100, Math.round((selectedBus.passengerLoad / selectedBus.capacity) * 100));
  const fwdDiff = selectedBus.forwardHeadwaySec - selectedBus.scheduledHeadwaySec;

  const statusMeta =
    selectedBus.state === 'HOLDING'
      ? {
          label: `Holding (${Math.ceil(selectedBus.activeHoldRemainingSec)}s left)`,
          cls: 'text-amber-700 bg-amber-50 border-amber-200',
        }
      : selectedBus.bunchingStatus === 'BUNCHED'
      ? {
          label: 'Bunched Pair Detected',
          cls: 'text-red-700 bg-red-50 border-red-200',
        }
      : selectedBus.bunchingStatus === 'CONVERGING'
      ? {
          label: 'Headway Converging',
          cls: 'text-amber-700 bg-amber-50 border-amber-200',
        }
      : {
          label: 'Nominal Spacing',
          cls: 'text-emerald-700 bg-emerald-50 border-emerald-200',
        };

  const stopLookup: Record<string, TransitStop> = {};
  directionalStops.forEach((s) => {
    stopLookup[s.stopId] = s;
  });

  return (
    <div className="flex h-full flex-col bg-white border-l border-slate-200">
      {/* Header with Follow Bus & All Buses */}
      <div className="border-b border-slate-200 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="inline-flex h-6 items-center justify-center rounded px-2 text-xs font-bold text-white shrink-0"
              style={{ backgroundColor: selectedBus.routeColor }}
            >
              {selectedBus.routeShortName}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="tabular-nums text-sm font-semibold text-slate-900 leading-tight">
                  {selectedBus.fleetCode}
                </h2>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                  {selectedBus.direction === 'INBOUND' ? 'IN' : 'OUT'} · T{selectedBus.tripCount ?? 1}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 truncate">
                To {selectedBus.terminusStopName}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleFollowBus}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                followBus
                  ? 'bg-blue-600 text-white hover:bg-blue-700'
                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title="Lock Google Map camera to follow this bus live"
            >
              <Crosshair className="h-3.5 w-3.5" />
              {followBus ? 'Following' : 'Follow'}
            </button>
            <button
              type="button"
              onClick={() => onSelectBus(null)}
              className="rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Fleet
            </button>
          </div>
        </div>

        {/* Compact Status & Live Metrics */}
        <div
          className={`mt-2.5 flex items-center justify-between rounded-md border px-2.5 py-1 text-xs font-medium ${statusMeta.cls}`}
        >
          <span>{statusMeta.label}</span>
          <span className="tabular-nums font-semibold">
            {pred.bunchingProbability === null
              ? 'Bunching score unavailable'
              : `${pred.bunchingProbability}% bunching risk`}
          </span>
        </div>

        <div className="mt-2.5 grid grid-cols-3 gap-2 text-[11px]">
          <div className="flex items-center gap-1 text-slate-600">
            <Gauge className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span className="tabular-nums font-semibold text-slate-900">
              {selectedBus.speedKmh.toFixed(1)} km/h
            </span>
          </div>
          <div className="flex items-center gap-1 text-slate-600">
            <Users className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span className="tabular-nums font-semibold text-slate-900">
              {selectedBus.passengerLoad}/{selectedBus.capacity} ({loadPct}%)
            </span>
          </div>
          <div className="flex items-center gap-1 text-slate-600 justify-end">
            <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span className="tabular-nums font-semibold text-slate-900">
              {formatSec(selectedBus.forwardHeadwaySec)}
            </span>
          </div>
        </div>

        {/* 3 Organized Inspector Tabs */}
        <div className="mt-3 grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
          {[
            { id: 'roadmap', label: 'Roadmap' },
            { id: 'intel', label: 'Intel' },
            { id: 'controls', label: 'Controls' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id as InspectorTab)}
              className={`rounded-md py-1 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === t.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto">
        {activeTab === 'roadmap' && (
          <div className="p-4 space-y-4">
            {/* Next Stop & Terminus Quick Summary Strip */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-blue-200 bg-blue-50/60 px-2.5 py-2">
                <div className="text-[11px] font-medium text-blue-800 truncate">
                  Next: {selectedBus.nextStopName}
                </div>
                <div className="mt-0.5 flex items-end justify-between gap-2">
                  <div className="tabular-nums text-base font-bold text-blue-700">
                    {formatSec(pred.nextStopEtaSec)}
                  </div>
                  {pred.upcomingStops?.[0]?.predictedDeviationSec !== null && pred.upcomingStops?.[0] && (
                    <div className="tabular-nums text-[10px] font-semibold text-slate-600">
                      {formatDeviationBadge(pred.upcomingStops[0].predictedDeviationSec)}
                    </div>
                  )}
                </div>
                <div className="mt-0.5 tabular-nums text-[10px] text-blue-700/80">
                  ETA {pred.nextStopEtaSec === null
                    ? '—'
                    : formatClockTime(simClockBaseSec, simTimeSec + pred.nextStopEtaSec)}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                <div className="text-[11px] font-medium text-slate-600 truncate">
                  Terminus Arrival
                </div>
                <div className="mt-0.5 flex items-end justify-between gap-2">
                  <div className="tabular-nums text-base font-bold text-slate-900">
                    {formatSec(pred.terminusEtaSec)}
                  </div>
                  {pred.scheduleDeviationSec !== null && (
                    <div className="tabular-nums text-[10px] font-semibold text-slate-600">
                      {formatDeviationBadge(pred.scheduleDeviationSec)}
                    </div>
                  )}
                </div>
                <div className="mt-0.5 tabular-nums text-[10px] text-slate-500">
                  ETA {pred.terminusEtaSec === null
                    ? '—'
                    : formatClockTime(simClockBaseSec, simTimeSec + pred.terminusEtaSec)}
                </div>
              </div>
            </div>

            {/* Direction-distance roadmap */}
            <div>
              <div className="mb-2 flex items-center justify-between text-[11px] text-slate-500">
                <span className="font-semibold text-slate-800">
                  Line {selectedBus.routeShortName} Progress Roadmap
                </span>
                <span className="tabular-nums">
                  {directionalStops.filter((stop) => stop.distanceAlongRouteMeters < selectedBus.distanceAlongRouteMeters - 20).length} passed · {' '}
                  {directionalStops.filter((stop) => stop.distanceAlongRouteMeters >= selectedBus.distanceAlongRouteMeters - 20).length} ahead
                </span>
              </div>

              <div className="relative pl-6">
                <div
                  className="absolute left-[9px] top-2 bottom-2 w-0.5 rounded-full"
                  style={{ backgroundColor: `${selectedBus.routeColor}30` }}
                />

                {directionalStops.map((stop, index) => {
                  const isPassed = stop.distanceAlongRouteMeters < selectedBus.distanceAlongRouteMeters - 20;
                  const nextStop = directionalStops.find(
                    (candidate) => candidate.distanceAlongRouteMeters >= selectedBus.distanceAlongRouteMeters - 20
                  );
                  const isNext = nextStop?.stopId === stop.stopId;
                  const isTerminus = index === directionalStops.length - 1;
                  const passage = selectedBus.stopPassages.find((pass) => pass.stopId === stop.stopId);
                  const deviation = passage?.delaySec ?? null;

                  if (isPassed) {
                    return (
                      <div key={`pass_${stop.stopId}`} className="relative pb-3.5">
                        <span
                          className="absolute -left-6 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-white border-2"
                          style={{ borderColor: selectedBus.routeColor }}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" style={{ color: selectedBus.routeColor }} />
                        </span>
                        <div className="flex items-start justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="font-medium text-slate-700 truncate">
                              #{stop.sequence} {stop.stopName}
                            </div>
                            {passage ? (
                              <div className="tabular-nums text-[11px] text-slate-500">
                                Passed {formatClockTime(simClockBaseSec, passage.actualSimTimeSec)}
                                {passage.boardingPax > 0 && ` · ${passage.boardingPax} boarded`}
                              </div>
                            ) : (
                              <div className="text-[11px] text-slate-500">
                                Passed
                              </div>
                            )}
                          </div>
                          {deviation !== null && (
                            <span
                              className={`tabular-nums text-[11px] font-semibold whitespace-nowrap ${passedDeviationBadgeClass(deviation)}`}
                              title="Captured arrival deviation: actual arrival minus scheduled plan"
                            >
                              {formatDeviationBadge(deviation)}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  }

                  if (isNext) {
                    const prediction = pred.upcomingStops?.find((st) => st.stopId === stop.stopId);
                    const etaSec = prediction?.mlEtaSec ?? pred.nextStopEtaSec;
                    const deviationSec = prediction?.predictedDeviationSec ?? null;
                    const previousStop = index > 0 ? directionalStops[index - 1] : null;
                    const segmentMeters = previousStop
                      ? Math.abs(stop.distanceAlongRouteMeters - previousStop.distanceAlongRouteMeters)
                      : 0;

                    return (
                      <React.Fragment key={`live_${stop.stopId}`}>
                        <div className="relative mb-3 rounded-lg border border-blue-200 bg-blue-50/70 p-2.5">
                          <span
                            className="absolute -left-[25px] top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-full text-white shadow-sm"
                            style={{ backgroundColor: selectedBus.routeColor }}
                          >
                            <Bus className="h-3 w-3" />
                          </span>
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-slate-900">
                              Live position · {selectedBus.segmentProgressPct}% to {stop.stopName}
                            </span>
                            <span className="tabular-nums text-[11px] font-semibold text-blue-700">
                              {selectedBus.speedKmh.toFixed(0)} km/h
                            </span>
                          </div>
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-blue-100">
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{ width: `${selectedBus.segmentProgressPct}%`, backgroundColor: selectedBus.routeColor }}
                            />
                          </div>
                          <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-600">
                            <span>{selectedBus.state === 'BOARDING' ? 'At stop' : selectedBus.state === 'HOLDING' ? 'Holding' : 'In motion'}</span>
                            <span className="tabular-nums font-semibold text-slate-700">
                              {formatSec(etaSec)} ETA
                            </span>
                          </div>
                        </div>

                        <div className={`relative pb-3.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5 mb-3 -ml-1`}>
                          <span className="absolute -left-[21px] top-3 flex h-[18px] w-[18px] items-center justify-center rounded-full border-2 bg-white" style={{ borderColor: '#1A73E8' }}>
                            <span className="h-2 w-2 rounded-full bg-blue-600" />
                          </span>
                          <div className="flex items-start justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 truncate">#{stop.sequence} {stop.stopName}</div>
                              <div className="tabular-nums text-[11px] text-slate-500">
                                {segmentMeters > 0 ? `${formatDistanceMeters(segmentMeters)} from previous` : 'At route origin'}
                                {` · ${stop.waitingPassengers} waiting`}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="tabular-nums text-sm font-bold text-blue-700">in {formatSec(etaSec)}</div>
                              {deviationSec !== null && (
                                <div className="tabular-nums text-[10px] font-semibold text-slate-600">
                                  {formatDeviationBadge(deviationSec)}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  }

                  const prediction = pred.upcomingStops?.find((st) => st.stopId === stop.stopId);
                  const etaSec = prediction?.mlEtaSec ?? prediction?.scheduledEtaSec ?? null;
                  const deviationSec = prediction?.predictedDeviationSec ?? null;
                  const previousStop = index > 0 ? directionalStops[index - 1] : null;
                  const segmentMeters = previousStop
                    ? Math.abs(stop.distanceAlongRouteMeters - previousStop.distanceAlongRouteMeters)
                    : 0;

                  return (
                    <div key={`ahead_${stop.stopId}`} className="relative pb-3.5">
                      <span
                        className={`absolute -left-6 top-0.5 flex items-center justify-center rounded-full border-2 bg-white ${isTerminus ? 'h-[18px] w-[18px]' : 'h-3.5 w-3.5'}`}
                        style={{ borderColor: isTerminus ? selectedBus.routeColor : '#CBD5E1', marginLeft: isTerminus ? 1 : 3 }}
                      />
                      <div className="flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className={`truncate ${isTerminus ? 'font-semibold text-slate-900' : 'font-medium text-slate-800'}`}>
                            #{stop.sequence} {stop.stopName}{isTerminus ? ' (Terminus)' : ''}
                          </div>
                          <div className="tabular-nums text-[11px] text-slate-500">
                            {segmentMeters > 0 ? `${formatDistanceMeters(segmentMeters)} from previous` : 'First stop'}
                            {` · ${stop.waitingPassengers} waiting`}
                          </div>
                        </div>
                        {(etaSec !== null || deviationSec !== null) && (
                          <div className="text-right shrink-0">
                            {etaSec !== null && (
                              <div className="tabular-nums text-[11px] font-semibold text-slate-900">
                                in {formatSec(etaSec)}
                              </div>
                            )}
                            {deviationSec !== null && (
                              <div className="tabular-nums text-[10px] font-semibold text-slate-600">
                                {formatDeviationBadge(deviationSec)}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'intel' && (
          <div className="divide-y divide-slate-100">
            {/* ML ETA Comparison */}
            <div className="p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900">
                  ML Arrival Estimates
                </h3>
                <span className="tabular-nums text-[11px] text-slate-500">
                  Confidence{' '}
                  {pred.modelConfidence === null
                    ? 'unavailable'
                    : `${Math.round(pred.modelConfidence * 100)}%`}
                </span>
              </div>

              <div className="mt-2.5 grid grid-cols-2 gap-2.5">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[11px] text-slate-500 truncate">
                    Next Stop ({selectedBus.nextStopName})
                  </div>
                  <div className="mt-1 tabular-nums text-base font-bold text-blue-700">
                    {formatSec(pred.nextStopEtaSec)}
                  </div>
                  <div className="mt-0.5 tabular-nums text-[11px] text-slate-500">
                    {pred.nextStopCi90Sec === null
                      ? 'Uncertainty unavailable'
                      : `±${pred.nextStopCi90Sec}s CI`}
                    {' · '}Sched {formatSec(pred.nextStopScheduledEtaSec)}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[11px] text-slate-500 truncate">
                    Terminus ({selectedBus.terminusStopName})
                  </div>
                  <div className="mt-1 tabular-nums text-base font-bold text-slate-900">
                    {formatSec(pred.terminusEtaSec)}
                  </div>
                  <div className="mt-0.5 tabular-nums text-[11px] text-slate-500">
                    {pred.terminusCi90Sec === null
                      ? 'Uncertainty unavailable'
                      : `±${pred.terminusCi90Sec}s CI`}
                    {' · '}Dev {formatSec(pred.scheduleDeviationSec)}
                  </div>
                </div>
              </div>
            </div>

            {/* Headway Symmetry & Buskit Spacing */}
            <div className="p-4 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900">Headway &amp; 1-D Spacing</span>
                <span className="tabular-nums text-slate-500">
                  Target {formatSec(selectedBus.scheduledHeadwaySec)}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-lg border border-slate-200 p-2.5">
                  <div className="text-[11px] text-slate-500">Forward Gap (to Lead)</div>
                  <div className="mt-0.5 tabular-nums text-sm font-bold text-slate-900">
                    {formatSec(selectedBus.forwardHeadwaySec)}
                  </div>
                  <div className={`tabular-nums text-[11px] ${fwdDiff < -90 || selectedBus.isSpacingBunched ? 'text-red-600 font-semibold' : 'text-slate-500'}`}>
                    {selectedBus.physicalSpacingMeters}m · {fwdDiff >= 0 ? `+${Math.round(fwdDiff)}s` : `${Math.round(fwdDiff)}s`}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 p-2.5">
                  <div className="text-[11px] text-slate-500">Link Speed &amp; q-Impact</div>
                  <div className="mt-0.5 tabular-nums text-sm font-bold text-slate-900">
                    {pred.linkSpeedKmh} km/h
                  </div>
                  <div className="tabular-nums text-[11px] text-slate-500">
                    q-dwell +{pred.stopQImpactSec}s · {selectedBus.congestionIndex.toFixed(2)}x
                  </div>
                </div>
              </div>
            </div>

            {/* Model attribution is withheld until the inference service exposes real contributions */}
            <div className="p-4 space-y-2">
              <h3 className="text-xs font-semibold text-slate-900">
                Next-Stop Model Attribution
              </h3>
              {pred.topFeatures.length === 0 && (
                <p className="text-xs text-slate-500">
                  Feature attribution is not provided by the model.
                </p>
              )}
              {pred.topFeatures.map((feat) => (
                <div key={feat.feature} className="flex items-center justify-between text-xs">
                  <span className="text-slate-600 truncate pr-2">{feat.label}</span>
                  <span
                    className={`tabular-nums font-semibold whitespace-nowrap ${
                      feat.impactSec > 0
                        ? 'text-amber-700'
                        : feat.impactSec < 0
                        ? 'text-emerald-700'
                        : 'text-slate-500'
                    }`}
                  >
                    {feat.impactSec > 0 ? `+${feat.impactSec}s` : `${feat.impactSec}s`}
                  </span>
                </div>
              ))}
            </div>

          </div>
        )}

        {activeTab === 'controls' && (
          <div className="p-4 space-y-4">
            <div>
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900">
                  Stop Holding & Headway Equalization
                </h3>
                <span className="tabular-nums text-[11px] text-slate-500">
                  Target {formatSec(selectedBus.scheduledHeadwaySec)}
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                {pred.controlReason}
              </p>

              <div className="mt-3 flex flex-wrap gap-2">
                {pred.recommendedHoldSec > 0 && (
                  <button
                    type="button"
                    onClick={() => onApplyHold(selectedBus.busId, pred.recommendedHoldSec)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Apply Recommended {pred.recommendedHoldSec}s
                  </button>
                )}
                {[20, 45, 60].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => onApplyHold(selectedBus.busId, sec)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <PauseCircle className="h-3.5 w-3.5 text-amber-600" />
                    Hold {sec}s
                  </button>
                ))}
                {selectedBus.state === 'HOLDING' && (
                  <button
                    type="button"
                    onClick={() => onReleaseHold(selectedBus.busId)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Release Hold Now
                  </button>
                )}
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4">
              <h4 className="text-xs font-semibold text-slate-900">
                Perturbation & Bunching Stress Test
              </h4>
              <p className="mt-1 text-xs text-slate-500">
                Inject an artificial traffic delay to observe downstream passenger accumulation and bus bunching propagation.
              </p>
              <button
                type="button"
                onClick={() => onPerturbBus(selectedBus.busId, 120)}
                className="mt-2.5 inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                Inject +2m Delay on {selectedBus.fleetCode}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
