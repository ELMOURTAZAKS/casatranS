import React, { useMemo, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { Pause, Pin, PinOff, Play, RefreshCw, RotateCcw, ShieldCheck, SlidersHorizontal, X } from 'lucide-react';
import { CasablancaMap } from './components/CasablancaMap';
import { MapUnavailableState } from './components/MapUnavailableState';
import { BusInspectorDrawer, formatSec } from './components/BusInspectorDrawer';
import { QuickBunchingChart } from './components/QuickBunchingChart';
import { AnalyticsView } from './components/AnalyticsView';
import { TimeSpaceView } from './components/TimeSpaceView';
import { MLDiagnosticsView } from './components/MLDiagnosticsView';
import { GtfsSumoStudioView } from './components/GtfsSumoStudioView';
import { CpSatOptimizerModal } from './components/CpSatOptimizerModal';
import { useTransitStream } from './hooks/useTransitStream';
import type {
  DemandRegime,
  HoldingPolicy,
  TrafficScenario,
  TransitRoute,
  TransitStop,
} from './shared/types';

type ActiveView = 'map' | 'analytics' | 'timespace' | 'ml' | 'gtfs';

const DEMAND_LABELS: { value: DemandRegime; label: string }[] = [
  { value: 'OFF_PEAK', label: 'Off-Peak' },
  { value: 'MIDDAY', label: 'Midday' },
  { value: 'MORNING_PEAK', label: 'AM Peak' },
  { value: 'EVENING_SURGE', label: 'PM Surge' },
];

const TRAFFIC_SCENARIO_LABELS: { value: TrafficScenario; label: string; shortLabel: string }[] = [
  { value: 'NORMAL_FLOW', label: 'Normal Flow', shortLabel: 'Normal' },
  { value: 'DOWNTOWN_GRIDLOCK', label: 'Downtown Gridlock', shortLabel: 'Gridlock' },
  { value: 'HUB_EVENT_SURGE', label: 'Hub Event Surge', shortLabel: 'Hub Surge' },
  { value: 'RAIN_SLOWDOWN', label: 'Rain Slowdown', shortLabel: 'Rain' },
  { value: 'CORRIDOR_INCIDENT', label: 'Corridor Incident', shortLabel: 'Incident' },
];

const POLICY_LABELS: { value: HoldingPolicy; label: string }[] = [
  { value: 'NONE', label: 'No Control' },
  { value: 'FIXED_60S', label: 'Fixed 60s' },
  { value: 'NAIVE_HEADWAY', label: 'Naive HW' },
  { value: 'ML_EQUALIZER', label: 'ML Equalizer' },
];

const NAV_TABS: { id: ActiveView; label: string }[] = [
  { id: 'map', label: 'Live Network' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'timespace', label: 'Time-Space' },
  { id: 'ml', label: 'ML Engine' },
  { id: 'gtfs', label: 'GTFS & SUMO' },
];

export default function App() {
  const {
    snapshot,
    runHistory,
    connected,
    runtimeMapsKey,
    error,
    notice,
    dismissNotice,
    refreshSnapshot,
    resetting,
    setRunning,
    setSpeed,
    setVehicleSpeedCap,
    setDemandRegime,
    setTrafficScenario,
    setTrafficIntensity,
    resetSim,
    perturbBus,
    surgeStop,
    setAutoEqualize,
    setHoldingPolicy,
    applyHold,
    releaseHold,
    setSourceMode,
  } = useTransitStream();

  const [activeView, setActiveView] = useState<ActiveView>('map');
  const [selectedRouteId, setSelectedRouteId] = useState<string | 'ALL'>('ALL');
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const [selectedStop, setSelectedStop] = useState<{
    stop: TransitStop;
    route: TransitRoute;
  } | null>(null);
  const [showStops, setShowStops] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [followBus, setFollowBus] = useState(false);
  const [baselinePin, setBaselinePin] = useState<{
    label: string;
    headwayCV: number;
    bunchedPairsCount: number;
    avgExcessWaitSec: number;
    onTimePct: number;
  } | null>(null);
  const [cpSatModalOpen, setCpSatModalOpen] = useState(false);

  const mapsApiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || runtimeMapsKey || '';

  const selectedBus = useMemo(() => {
    if (!snapshot || !selectedBusId) return null;
    return snapshot.buses.find((b) => b.busId === selectedBusId) ?? null;
  }, [snapshot, selectedBusId]);

  const filteredBuses = useMemo(() => {
    if (!snapshot) return [];
    if (selectedRouteId === 'ALL') return snapshot.buses;
    return snapshot.buses.filter((b) => b.routeId === selectedRouteId);
  }, [snapshot, selectedRouteId]);

  const handleSelectBus = (busId: string | null) => {
    setSelectedBusId(busId);
    if (busId && snapshot) {
      const bus = snapshot.buses.find((b) => b.busId === busId);
      if (bus) {
        setSelectedRouteId(bus.routeId);
      }
    } else {
      setFollowBus(false);
    }
  };

  if (!snapshot) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-sm rounded-xl border border-slate-200 bg-white p-6 text-center">
          <h1 className="text-base font-semibold text-slate-900">
            Casabus Transit Studio
          </h1>
          <p className="mt-2 text-xs text-slate-600">
            {error
              ? `Connection error: ${error}`
              : 'Connecting to Casablanca transit simulator and ML engine...'}
          </p>
        </div>
      </div>
    );
  }

  const {
    config,
    routes,
    buses: snapshotBuses,
    kpis,
    routePerformance,
    bunchingTrend,
    holdingEvents,
    timeSpaceHistory,
    traciStatus,
    mlDiagnostics,
  } = snapshot;

  const buses = config.sourceMode === 'EXTERNAL_TRACI'
    ? snapshotBuses.filter((bus) => bus.telemetrySource === 'EXTERNAL_TRACI')
    : snapshotBuses;
  const mappedRoutes = routes.filter((route) =>
    route.outboundGeometryAuthority === 'SUMO_LANE_GEOMETRY' &&
    route.inboundGeometryAuthority === 'SUMO_LANE_GEOMETRY' &&
    (route.outboundShape?.length ?? 0) >= 2 &&
    (route.inboundShape?.length ?? 0) >= 2
  );
  const mappedRouteIds = new Set(mappedRoutes.map((route) => route.routeId));
  const mappedBuses = buses.filter((bus) => mappedRouteIds.has(bus.routeId) && bus.geoReliable);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-50 text-slate-900">
      {/* Three-Zone Top Bar Contract */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-8 border-b border-slate-200 bg-white px-5">
        {/* Zone 1: Single-element wordmark */}
        <button
          type="button"
          onClick={() => setActiveView('map')}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Casabus Transit Studio
        </button>

        {/* Zone 2: 5 concise single-line navigation links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
          {NAV_TABS.map((tab) => {
            const active = activeView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveView(tab.id)}
                className={`relative py-4 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'font-semibold text-blue-600'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-blue-600" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 Primary CTA */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setAutoEqualize(!config.autoEqualizeEnabled)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              config.autoEqualizeEnabled
                ? 'bg-blue-600 text-white hover:bg-blue-700'
                : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {config.autoEqualizeEnabled ? 'Auto-Equalize: On' : 'Enable Auto-Equalize'}
          </button>
        </div>
      </header>

      {/* Mobile Nav Fallback */}
      <div className="flex md:hidden border-b border-slate-200 bg-white px-3 py-1.5 gap-2 overflow-x-auto">
        {NAV_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveView(tab.id)}
            className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
              activeView === tab.id
                ? 'bg-blue-50 text-blue-700 font-semibold'
                : 'text-slate-600'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Transient Notice Banner */}
      {notice && (
        <div className="flex items-center justify-between border-b border-blue-200 bg-blue-50 px-5 py-2 text-xs text-blue-900">
          <span>{notice.message}</span>
          <button
            type="button"
            onClick={dismissNotice}
            className="text-blue-700 hover:text-blue-900 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Content Workspace */}
      {resetting && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/45 backdrop-blur-sm">
          <div className="mx-4 flex min-w-[280px] items-center gap-3 rounded-lg border border-slate-200 bg-white px-5 py-4 shadow-xl">
            <RefreshCw className="h-5 w-5 animate-spin text-blue-600" />
            <div>
              <div className="text-sm font-semibold text-slate-900">Resetting simulation</div>
              <div className="mt-0.5 text-xs text-slate-500">Reloading fleet and reconnecting to SUMO...</div>
            </div>
          </div>
        </div>
      )}

      <main className="flex-1 min-h-0 overflow-hidden">
        {activeView === 'map' && (
          <div className="flex h-full w-full overflow-hidden">
            {/* Left Route & Simulation Control Rail */}
            {sidebarOpen && (
              <aside className="hidden lg:flex w-72 shrink-0 flex-col border-r border-slate-200 bg-white overflow-y-auto">
                {/* Simulation Controls */}
                <div className="border-b border-slate-200 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-xs font-semibold text-slate-900 block">
                        Simulator Control
                      </span>
                      <span className="text-[10px] tabular-nums text-slate-500">
                        {traciStatus.connected ? 'Live network' : 'Local simulation'} · {buses.length} buses
                      </span>
                    </div>
                    <span className="tabular-nums text-xs text-slate-500">
                      t = {formatSec(config.simTimeSec)} · {connected ? 'Live' : 'Reconnecting'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setRunning(!config.running)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {config.running ? (
                        <>
                          <Pause className="h-3.5 w-3.5" />
                          Pause
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" />
                          Resume
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={resetSim}
                      disabled={resetting}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer disabled:cursor-wait disabled:opacity-60"
                      title="Reset simulation clock and fleet spacing"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Reset
                    </button>
                  </div>

                  {/* Speed Multipliers (pacing) */}
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-slate-500">
                      Playback Speed
                    </div>
                    <div className="grid grid-cols-4 gap-1 rounded-lg bg-slate-100 p-1">
                      {[1, 2, 5, 10].map((spd) => (
                        <button
                          key={spd}
                          type="button"
                          onClick={() => setSpeed(spd)}
                          className={`tabular-nums rounded-md py-1 text-xs font-semibold transition-colors cursor-pointer ${
                            config.speedMultiplier === spd
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {spd}x
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Vehicle Speed Cap */}
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-slate-500">
                      Max Bus Speed (km/h)
                    </div>
                    <div className="grid grid-cols-5 gap-1 rounded-lg bg-slate-100 p-1">
                      {[15, 25, 35, 45, 55].map((cap) => (
                        <button
                          key={cap}
                          type="button"
                          onClick={() => setVehicleSpeedCap(cap)}
                          className={`tabular-nums rounded-md py-1 text-xs font-semibold transition-colors cursor-pointer ${
                            config.vehicleSpeedCapKmh === cap
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {cap}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Demand Regime */}
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-slate-500">
                      Passenger Demand Regime
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                      {DEMAND_LABELS.map((item) => (
                        <button
                          key={item.value}
                          type="button"
                          onClick={() => setDemandRegime(item.value)}
                          className={`rounded-md py-1 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                            config.demandRegime === item.value
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Traffic & Disruption Scenario */}
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-slate-500">
                      Traffic &amp; Disruption Scenario
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                      {TRAFFIC_SCENARIO_LABELS.map((item, idx) => (
                        <button
                          key={item.value}
                          type="button"
                          onClick={() => setTrafficScenario(item.value)}
                          className={`rounded-md py-1 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                            idx === TRAFFIC_SCENARIO_LABELS.length - 1 ? 'col-span-2' : ''
                          } ${
                            config.trafficScenario === item.value
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Traffic Intensity Slider */}
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[11px]">
                      <span className="font-medium text-slate-500">Traffic Intensity</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-800">
                        {config.trafficIntensity.toFixed(2)}x
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.7}
                      max={1.8}
                      step={0.05}
                      value={config.trafficIntensity}
                      onChange={(e) => setTrafficIntensity(Number(e.target.value))}
                      className="w-full accent-blue-600 cursor-pointer"
                    />
                  </div>

                  {/* Buskit Holding Control Policy */}
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-slate-500">
                      Buskit Holding Policy
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                      {POLICY_LABELS.map((item) => (
                        <button
                          key={item.value}
                          type="button"
                          onClick={() => setHoldingPolicy(item.value)}
                          className={`rounded-md py-1 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                            config.holdingPolicy === item.value
                              ? 'bg-white text-blue-700 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Corridor Filter List */}
                <div className="flex-1 p-4 overflow-y-auto">
                  <div className="flex items-center justify-between mb-2.5">
                    <span className="text-xs font-semibold text-slate-900">
                      Casablanca Corridors ({routes.length})
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showStops}
                        onChange={(e) => setShowStops(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      Stops
                    </label>
                  </div>

                  <div className="space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedRouteId('ALL');
                        handleSelectBus(null);
                      }}
                      className={`w-full rounded-lg px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                        selectedRouteId === 'ALL'
                          ? 'bg-blue-50 text-blue-800 font-semibold'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span>All Active Lines</span>
                        <span className="tabular-nums text-[11px]">
                          {buses.length} buses
                        </span>
                      </div>
                    </button>

                    {routes.map((route) => {
                      const routeBuses = buses.filter((b) => b.routeId === route.routeId);
                      const bunched = routeBuses.filter(
                        (b) => b.bunchingStatus === 'BUNCHED'
                      ).length;
                      const active = selectedRouteId === route.routeId;

                      return (
                        <button
                          key={route.routeId}
                          type="button"
                          onClick={() => {
                            setSelectedRouteId(route.routeId);
                            handleSelectBus(null);
                          }}
                          className={`w-full rounded-lg px-3 py-2 text-left transition-colors cursor-pointer ${
                            active ? 'bg-blue-50' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="inline-flex h-5 min-w-[34px] items-center justify-center rounded px-1.5 text-[10px] font-bold text-white shrink-0"
                                style={{ backgroundColor: route.color }}
                              >
                                {route.shortName}
                              </span>
                              <span className="truncate text-xs font-medium text-slate-900">
                                {route.longName}
                              </span>
                            </div>
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                            <span className="tabular-nums">{routeBuses.length} buses</span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              H={formatSec(route.scheduledHeadwaySec)}
                            </span>
                            {bunched > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-red-700 tabular-nums">
                                  {bunched} bunched
                                </span>
                              </>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </aside>
            )}

            {/* Center Viewport: KPI Strip + Google Maps Canvas + Quick Live Bunching Chart */}
            <section className="flex flex-1 flex-col min-w-0 overflow-hidden">
              {/* Compact Metrics Strip */}
              <div className="flex shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 py-2.5 overflow-x-auto">
                <div className="flex items-center gap-2 lg:hidden">
                  <button
                    type="button"
                    onClick={() => setRunning(!config.running)}
                    className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white whitespace-nowrap"
                  >
                    {config.running ? 'Pause' : 'Play'}
                  </button>
                </div>

                <div className="hidden lg:flex items-center">
                  <button
                    type="button"
                    onClick={() => setSidebarOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    {sidebarOpen ? 'Hide Controls' : 'Show Controls'}
                  </button>
                </div>

                <div className="flex items-center gap-5 text-xs whitespace-nowrap">
                  <div>
                    <span className="text-slate-500">Bunched </span>
                    <span
                      className={`tabular-nums font-bold ${
                        kpis.bunchedPairsCount > 0 ? 'text-red-700' : 'text-emerald-700'
                      }`}
                    >
                      {kpis.bunchedPairsCount}
                    </span>
                    <span className="text-slate-400"> / {kpis.totalBuses}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Headway CV </span>
                    <span className="tabular-nums font-bold text-slate-900">
                      {kpis.headwayCV}%
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Excess Wait </span>
                    <span className="tabular-nums font-bold text-slate-900">
                      {formatSec(kpis.avgExcessWaitSec)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">ML Next-Stop MAE </span>
                    <span className="tabular-nums font-bold text-blue-700">
                      {kpis.mlNextStopMaeSec !== null
                        ? `${kpis.mlNextStopMaeSec.toFixed(1)}s`
                        : 'Sampling…'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Active Holds </span>
                    <span className="tabular-nums font-bold text-amber-700">
                      {kpis.activeHoldsCount}
                    </span>
                  </div>

                  {baselinePin ? (
                    <div className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-mono tabular-nums">
                      <span className="font-sans font-semibold text-slate-600">
                        vs {baselinePin.label}:
                      </span>
                      <span
                        className={
                          kpis.headwayCV - baselinePin.headwayCV > 0.2
                            ? 'font-semibold text-red-700'
                            : kpis.headwayCV - baselinePin.headwayCV < -0.2
                            ? 'font-semibold text-emerald-700'
                            : 'text-slate-600'
                        }
                      >
                        CV {kpis.headwayCV - baselinePin.headwayCV >= 0 ? '+' : ''}
                        {(kpis.headwayCV - baselinePin.headwayCV).toFixed(1)}%
                      </span>
                      <span className="text-slate-300">·</span>
                      <span
                        className={
                          kpis.bunchedPairsCount - baselinePin.bunchedPairsCount > 0
                            ? 'font-semibold text-red-700'
                            : kpis.bunchedPairsCount - baselinePin.bunchedPairsCount < 0
                            ? 'font-semibold text-emerald-700'
                            : 'text-slate-600'
                        }
                      >
                        Bunched {kpis.bunchedPairsCount - baselinePin.bunchedPairsCount >= 0 ? '+' : ''}
                        {kpis.bunchedPairsCount - baselinePin.bunchedPairsCount}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span
                        className={
                          kpis.avgExcessWaitSec - baselinePin.avgExcessWaitSec > 3
                            ? 'font-semibold text-red-700'
                            : kpis.avgExcessWaitSec - baselinePin.avgExcessWaitSec < -3
                            ? 'font-semibold text-emerald-700'
                            : 'text-slate-600'
                        }
                      >
                        Wait {kpis.avgExcessWaitSec - baselinePin.avgExcessWaitSec >= 0 ? '+' : ''}
                        {kpis.avgExcessWaitSec - baselinePin.avgExcessWaitSec}s
                      </span>
                      <button
                        type="button"
                        onClick={() => setBaselinePin(null)}
                        className="ml-1 inline-flex items-center text-slate-400 hover:text-slate-700 cursor-pointer"
                        title="Clear pinned baseline"
                      >
                        <PinOff className="h-3 w-3" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        const scLabel =
                          TRAFFIC_SCENARIO_LABELS.find((s) => s.value === config.trafficScenario)
                            ?.shortLabel ?? config.trafficScenario;
                        const polLabel =
                          POLICY_LABELS.find((p) => p.value === config.holdingPolicy)?.label ??
                          config.holdingPolicy;
                        setBaselinePin({
                          label: `${scLabel} / ${polLabel}`,
                          headwayCV: kpis.headwayCV,
                          bunchedPairsCount: kpis.bunchedPairsCount,
                          avgExcessWaitSec: kpis.avgExcessWaitSec,
                          onTimePct: kpis.onTimePct,
                        });
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      title="Pin current KPIs as baseline to measure scenario or holding impact"
                    >
                      <Pin className="h-3 w-3 text-blue-600" />
                      Pin Baseline
                    </button>
                  )}
                </div>
              </div>

              {/* Google Maps Viewport + Floating Bunching Card */}
              <div className="relative flex-1 min-h-[260px] w-full">
                {mappedRoutes.length === 0 ? (
                  <MapUnavailableState
                    title="Verified SUMO route geometry unavailable"
                    message="SUMO has not provided georeferenced lane geometry for both directions. Unverified route lines and bus positions are hidden."
                  />
                ) : !mapsApiKey || !mapsApiKey.startsWith('AIza') || mapsApiKey.length <= 20 ? (
                  <MapUnavailableState
                    title="Google Maps configuration required"
                    message="Set VITE_GOOGLE_MAPS_API_KEY to enable the live map. Canonical routes and buses are not being rendered until the map provider is available."
                  />
                ) : (
                  <APIProvider
                    apiKey={mapsApiKey}
                    libraries={['marker', 'maps', 'core']}
                    language="en"
                    region="MA"
                  >
                    <CasablancaMap
                      routes={mappedRoutes}
                      buses={mappedBuses}
                      selectedRouteId={selectedRouteId}
                      selectedBusId={selectedBusId}
                      selectedStopId={selectedStop?.stop.stopId ?? null}
                      showStops={showStops}
                      followBus={followBus}
                      onDisableFollow={() => setFollowBus(false)}
                      onSelectBus={(id) => handleSelectBus(id)}
                      onSelectStop={(stop, route) => {
                        setSelectedStop({ stop, route });
                        handleSelectBus(null);
                      }}
                    />
                  </APIProvider>
                )}

                <QuickBunchingChart
                  bunchingTrend={bunchingTrend}
                  routePerformance={routePerformance}
                  spacingBunchedCount={kpis.spacingBunchedCount}
                  onOpenFullAnalytics={() => setActiveView('analytics')}
                  onSelectRoute={(routeId) => {
                    setSelectedRouteId(routeId);
                    handleSelectBus(null);
                  }}
                />
              </div>
            </section>

            {/* Right Contextual Inspector */}
            <aside className="hidden md:block w-80 xl:w-[370px] shrink-0 h-full overflow-hidden">
              <BusInspectorDrawer
                buses={filteredBuses}
                routes={routes}
                selectedBus={selectedBus}
                selectedStop={selectedStop}
                simTimeSec={config.simTimeSec}
                simClockBaseSec={config.simClockBaseSec}
                followBus={followBus}
                onToggleFollowBus={() => setFollowBus((v) => !v)}
                onSelectBus={(id) => handleSelectBus(id)}
                onApplyHold={applyHold}
                onReleaseHold={releaseHold}
                onPerturbBus={perturbBus}
                onSurgeStop={surgeStop}
              />
            </aside>

            {/* Mobile Inspector Drawer */}
            {selectedBus && (
              <div className="fixed inset-x-0 bottom-0 z-40 h-[58vh] border-t border-slate-200 bg-white shadow-xl md:hidden">
                <BusInspectorDrawer
                  buses={filteredBuses}
                  routes={routes}
                  selectedBus={selectedBus}
                  selectedStop={selectedStop}
                  simTimeSec={config.simTimeSec}
                  simClockBaseSec={config.simClockBaseSec}
                  followBus={followBus}
                  onToggleFollowBus={() => setFollowBus((v) => !v)}
                  onSelectBus={(id) => handleSelectBus(id)}
                  onApplyHold={applyHold}
                  onReleaseHold={releaseHold}
                  onPerturbBus={perturbBus}
                  onSurgeStop={surgeStop}
                />
              </div>
            )}
          </div>
        )}

        {activeView === 'analytics' && (
          <AnalyticsView
            kpis={kpis}
            routes={routes}
            routePerformance={routePerformance}
            bunchingTrend={bunchingTrend}
            buses={buses}
            holdingPolicy={config.holdingPolicy}
            onChangeHoldingPolicy={setHoldingPolicy}
            onFocusRouteOnMap={(routeId) => {
              setSelectedRouteId(routeId);
              handleSelectBus(null);
              setActiveView('map');
            }}
            onSelectBusOnMap={(busId) => {
              handleSelectBus(busId);
              setActiveView('map');
            }}
            onOpenCpSatModal={() => setCpSatModalOpen(true)}
          />
        )}

        {activeView === 'timespace' && (
          <TimeSpaceView
            routes={routes}
            buses={buses}
            history={timeSpaceHistory}
            holdingEvents={holdingEvents}
            selectedRouteId={selectedRouteId}
            onSelectRoute={(id) => setSelectedRouteId(id)}
          />
        )}

        {activeView === 'ml' && (
          <MLDiagnosticsView
            diagnostics={mlDiagnostics}
            buses={buses}
            onSelectBus={(id) => {
              handleSelectBus(id);
              setActiveView('map');
            }}
          />
        )}

        {activeView === 'gtfs' && (
          <GtfsSumoStudioView
            routes={routes}
            gtfsSourceName={config.gtfsSourceName}
            sourceMode={config.sourceMode}
            traciStatus={traciStatus}
            runHistory={runHistory}
            onSetSourceMode={setSourceMode}
            onGtfsUpdated={refreshSnapshot}
          />
        )}
      </main>
      <CpSatOptimizerModal
        isOpen={cpSatModalOpen}
        routes={routes}
        buses={buses}
        onClose={() => setCpSatModalOpen(false)}
        onApplyHold={(busId, holdSec) => applyHold(busId, holdSec)}
      />
    </div>
  );
}
