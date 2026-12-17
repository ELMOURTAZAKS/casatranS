import type {
  BunchingStatus,
  BunchingTrendPoint,
  DemandRegime,
  HoldingEvent,
  HoldingPolicy,
  NetworkKPIs,
  RoutePerformanceMetric,
  SimConfig,
  SimulatedBus,
  SimulationSnapshot,
  SumoSignalState,
  TimeSpacePoint,
  TraciBridgeStatus,
  TrafficScenario,
  TransitRoute,
  TransitStop,
} from '../shared/types.ts';
import {
  buildPreloadedCasablancaRoutes,
  enrichShapeDistances,
  positionAlongShape,
} from './gtfsData.ts';
import { TransitMLPredictor } from './mlPredictor.ts';
import {
  compileSumoNetworkGraph,
  computeScenarioEdgeSpeedMps,
  getJunctionSignalState,
  resolveEdgeForDistance,
  type SumoNetworkGraph,
} from './sumoNetwork.ts';

const DEMAND_RATES: Record<DemandRegime, number> = {
  OFF_PEAK: 0.65,
  MIDDAY: 1.0,
  MORNING_PEAK: 1.5,
  EVENING_SURGE: 1.75,
};

export type TraciOutgoingCommand =
  | {
      type: 'traci:syncConfig';
      trafficScenario: TrafficScenario;
      trafficIntensity: number;
      speedMultiplier: number;
      demandRegime: DemandRegime;
      vehicleSpeedCapKmh: number;
    }
  | { type: 'traci:scenario'; scenario: TrafficScenario; intensity: number }
  | { type: 'traci:intensity'; intensity: number }
  | { type: 'traci:speed'; speedMultiplier: number }
  | { type: 'traci:demand'; demandRegime: DemandRegime }
  | { type: 'traci:vehicleSpeedCap'; speedCapKmh: number }
  | { type: 'sim:setRunning'; running: boolean }
  | { type: 'traci:hold'; busId: string; fleetCode: string; holdSec: number; stopName: string }
  | { type: 'traci:releaseHold'; busId: string; fleetCode: string }
  | { type: 'traci:perturb'; busId: string; fleetCode: string; delaySec: number }
  | { type: 'traci:reset' };

export class BusNetworkSimulator {
  private routes: TransitRoute[];
  private sumoGraph: SumoNetworkGraph;
  private buses: SimulatedBus[] = [];
  private canonicalFleetAssignments: Array<{
    busId: string;
    fleetCode: string;
    sumoVehicleId: string;
    routeId: string;
    routeShortName: string;
    capacity: number;
    departureSec: number;
    direction?: 'OUTBOUND' | 'INBOUND';
    tripId?: string;
    shapeId?: string;
    serviceDate?: string;
  }> = [];
  private predictor: TransitMLPredictor;
  private config: SimConfig;
  private holdingEvents: HoldingEvent[] = [];
  private timeSpaceHistory: TimeSpacePoint[] = [];
  private bunchingTrend: BunchingTrendPoint[] = [];
  private routeBunchingExposure: Record<string, number> = {};
  private lastHistorySampleSec = -10;
  private lastTraciStep: number | null = null;
  private manualOverrideToInternal = false;
  private traciStatus: TraciBridgeStatus = {
    connected: false,
    clientAddress: null,
    lastHeartbeatIso: null,
    sumoStep: 0,
    mappedVehicles: 0,
    lastCommandAck: null,
    resetStatus: 'READY',
    syncedScenario: 'NORMAL_FLOW',
    syncedIntensity: 1.0,
  };
  private pendingTraciCommands: TraciOutgoingCommand[] = [];

  constructor() {
    this.routes = [];
    this.sumoGraph = compileSumoNetworkGraph(this.routes);
    this.predictor = new TransitMLPredictor();
    this.config = {
      running: true,
      speedMultiplier: 1,
      simTimeSec: 0,
      simClockBaseSec: 7 * 3600,
      demandRegime: 'MORNING_PEAK',
      trafficScenario: 'NORMAL_FLOW',
      trafficIntensity: 1.0,
      holdingPolicy: 'NONE',
      autoEqualizeEnabled: false,
      maxHoldSec: 75,
      sourceMode: 'INTERNAL_PHYSICS',
      gtfsSourceName: 'Waiting for canonical Spring transit manifest',
      vehicleSpeedCapKmh: 35,
    };
    this.initializeFleet();
  }

  public async syncFastApiMl(): Promise<void> {
    await this.predictor.flushFastApiSync();
  }

  public getRoutes(): TransitRoute[] {
    return this.routes;
  }

  public getPendingTraciCommands(): TraciOutgoingCommand[] {
    const cmds = [...this.pendingTraciCommands];
    this.pendingTraciCommands = [];
    return cmds;
  }

  private enqueueTraciCommand(cmd: TraciOutgoingCommand): void {
    if (this.traciStatus.connected || this.config.sourceMode === 'EXTERNAL_TRACI') {
      this.pendingTraciCommands.push(cmd);
    }
  }

  public getTraciSyncConfigPacket(): TraciOutgoingCommand {
    return {
      type: 'traci:syncConfig',
      trafficScenario: this.config.trafficScenario,
      trafficIntensity: this.config.trafficIntensity,
      speedMultiplier: this.config.speedMultiplier,
      demandRegime: this.config.demandRegime,
      vehicleSpeedCapKmh: this.config.vehicleSpeedCapKmh,
    };
  }

  public loadRoutes(newRoutes: TransitRoute[], sourceName: string): void {
    this.routes = newRoutes;
    this.sumoGraph = compileSumoNetworkGraph(this.routes);
    this.config.gtfsSourceName = sourceName;
    this.canonicalFleetAssignments = [];
    this.reset();
  }

  public loadCanonicalManifest(manifest: {
    routes: Array<{ routeId: string; shortName: string; longName: string }>;
    fleet: Array<{
      busId: string;
      fleetCode: string;
      sumoVehicleId: string;
      routeId: string;
      routeShortName: string;
      capacity: number;
      departureSec: number;
      direction?: 'OUTBOUND' | 'INBOUND';
      tripId?: string;
      shapeId?: string;
      serviceDate?: string;
    }>;
  }): void {
    const geometryByRouteId = new Map(
      buildPreloadedCasablancaRoutes().map((route) => [route.routeId, route])
    );
    const nextRoutes = manifest.routes
      .map((route) => geometryByRouteId.get(route.routeId))
      .filter((route): route is TransitRoute => Boolean(route));

    this.routes = nextRoutes;
    this.sumoGraph = compileSumoNetworkGraph(this.routes);
    this.canonicalFleetAssignments = manifest.fleet.map((bus) => ({
      ...bus,
      capacity: Number(bus.capacity || 85),
      departureSec: Number(bus.departureSec || 0),
    }));
    this.config.gtfsSourceName =
      manifest.routes.length === 1
        ? `Spring canonical route ${manifest.routes[0].shortName}`
        : `Spring canonical manifest (${manifest.routes.length} routes)`;
    this.reset();
  }

  public reset(): void {
    this.traciStatus.resetStatus = 'RESETTING';
    this.traciStatus.lastCommandAck = 'Reloading SUMO network and fleet';
    this.config.simTimeSec = 0;
    this.lastTraciStep = null;
    this.holdingEvents = [];
    this.timeSpaceHistory = [];
    this.bunchingTrend = [];
    this.routeBunchingExposure = {};
    this.lastHistorySampleSec = -10;
    this.predictor = new TransitMLPredictor();
    this.routes.forEach((r) => {
      const baseSpeedMps = Number(((r.baseSpeedKmh * 1000) / 3600).toFixed(2));
      r.linkSpeedsMps = r.stops.slice(0, -1).map((_, idx) => {
        const dip =
          idx >= Math.floor(r.stops.length * 0.35) && idx <= Math.ceil(r.stops.length * 0.65)
            ? 0.86
            : 1.0;
        return Number((baseSpeedMps * dip).toFixed(2));
      });
      r.stops.forEach((s) => {
        s.waitingPassengers = Math.round(s.arrivalRatePaxPerMin * 2.5);
        s.lastDepartureSimTimeSec = 0;
        s.qFactor = Number(Math.min(0.18, 0.04 + s.arrivalRatePaxPerMin * 0.032).toFixed(3));
        s.avgDwellSec = Math.round(6 + s.arrivalRatePaxPerMin * 5.2);
        s.expectedWaitSec = Math.round(r.scheduledHeadwaySec / 2);
        s.maxWaitSec = r.scheduledHeadwaySec;
        s.recentHeadways = [];
      });
    });
    this.initializeFleet();
    this.enqueueTraciCommand({ type: 'traci:reset' });
    this.enqueueTraciCommand(this.getTraciSyncConfigPacket());
  }

  private recomputeStopWaitStats(stop: TransitStop, fallbackHeadwaySec: number): void {
    if (stop.recentHeadways.length === 0) {
      stop.expectedWaitSec = Math.round(fallbackHeadwaySec / 2);
      stop.maxWaitSec = fallbackHeadwaySec;
      return;
    }
    const hws = stop.recentHeadways.map((h) => h.headwaySec);
    const mean = hws.reduce((a, b) => a + b, 0) / hws.length;
    const variance = hws.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / hws.length;
    // Buskit expected passenger wait time: E[W] = H_bar/2 * (1 + CV^2) = mean/2 + var/(2*mean)
    stop.expectedWaitSec = Math.round(mean / 2 + variance / Math.max(1, 2 * mean));
    stop.maxWaitSec = Math.round(Math.max(...hws));
  }

  private resetStopHistory(): void {
    for (const route of this.routes) {
      this.routeBunchingExposure[route.routeId] = 0;
      const targetH = route.scheduledHeadwaySec;
      route.stops.forEach((stop) => {
        stop.recentHeadways = [];
        stop.lastDepartureSimTimeSec = 0;
        stop.avgDwellSec = Math.round(6 + stop.arrivalRatePaxPerMin * 5.2);
        this.recomputeStopWaitStats(stop, targetH);
      });
    }
  }

  private getLoopProgressMeters(bus: SimulatedBus, totalLen: number): number {
    return bus.direction === 'INBOUND'
      ? Math.max(0, 2 * totalLen - bus.distanceAlongRouteMeters)
      : Math.max(0, bus.distanceAlongRouteMeters);
  }

  private initializeFleet(): void {
    this.resetStopHistory();
    const created: SimulatedBus[] = [];
    let globalIdx = 1;

    if (this.canonicalFleetAssignments.length > 0) {
      for (const assignment of this.canonicalFleetAssignments) {
        const route = this.routes.find((candidate) => candidate.routeId === assignment.routeId);
        if (!route) continue;

        const fraction = this.canonicalFleetAssignments.length === 1
          ? 0
          : assignment.departureSec / Math.max(60, Math.max(...this.canonicalFleetAssignments.map((bus) => bus.departureSec)));
        const rawDist = Math.max(40, Math.min(route.totalLengthMeters - 40, route.totalLengthMeters * fraction));
        const direction = assignment.direction === 'INBOUND' ? 'INBOUND' : 'OUTBOUND';
        const dist = direction === 'INBOUND'
          ? Math.max(40, route.totalLengthMeters - rawDist)
          : rawDist;
        const pos = positionAlongShape(route.shape, dist);
        const nextStop = route.stops.find((stop) => stop.distanceAlongRouteMeters >= dist)
          ?? route.stops[route.stops.length - 1];
        const lastStop = [...route.stops].reverse().find((stop) => stop.distanceAlongRouteMeters <= dist)
          ?? route.stops[0];

        created.push({
          busId: assignment.busId,
          fleetCode: assignment.fleetCode,
          routeId: route.routeId,
          routeShortName: route.shortName,
          routeColor: route.color,
          tripId: assignment.tripId ?? `TRIP_${assignment.sumoVehicleId}`,
          tripStartSimTimeSec: -assignment.departureSec,
          direction,
          tripCount: 1,
          geoReliable: false,
          lat: pos.lat,
          lng: pos.lng,
          bearing: pos.bearing,
          distanceAlongRouteMeters: dist,
          speedKmh: route.baseSpeedKmh,
          passengerLoad: 0,
          capacity: assignment.capacity,
          lastPassedStopIndex: route.stops.indexOf(lastStop),
          lastPassedStopName: lastStop.stopName,
          nextStopIndex: route.stops.indexOf(nextStop),
          nextStopName: nextStop.stopName,
          segmentProgressPct: 0,
          terminusStopName: route.stops[route.stops.length - 1]?.stopName ?? 'Terminus',
          state: 'RUNNING',
          dwellRemainingSec: 0,
          activeHoldRemainingSec: 0,
          totalHoldAppliedSec: 0,
          forwardHeadwaySec: route.scheduledHeadwaySec,
          backwardHeadwaySec: route.scheduledHeadwaySec,
          scheduledHeadwaySec: route.scheduledHeadwaySec,
          physicalSpacingMeters: route.totalLengthMeters,
          isSpacingBunched: false,
          bunchingStatus: 'NOMINAL',
          congestionIndex: 1,
          stopPassages: [],
          predictions: {
            inferenceAvailable: false,
            nextStopEtaSec: null,
            nextStopScheduledEtaSec: null,
            nextStopCi90Sec: null,
            terminusEtaSec: null,
            terminusScheduledEtaSec: null,
            terminusCi90Sec: null,
            scheduleDeviationSec: null,
            bunchingProbability: null,
            recommendedHoldSec: 0,
            controlReason: 'Waiting for prediction service.',
            modelConfidence: null,
            stopQImpactSec: 0,
            linkSpeedKmh: route.baseSpeedKmh,
            topFeatures: [],
            upcomingStops: [],
          },
          sumoEdgeId: resolveEdgeForDistance(this.sumoGraph, route.routeId, dist)?.edgeId ?? 'PILOT_EDGE',
          sumoLaneIndex: 0,
          sumoSignalState: 'FREE',
          telemetrySource: 'SUMO_GRAPH',
          lastUpdatedSimTimeSec: 0,
        });
        globalIdx++;
      }
      this.buses = created;
      this.recomputeHeadwaysAndPredictions();
      this.sampleHistoryPoint();
      return;
    }

    for (const route of this.routes) {
      const busCount = route.totalLengthMeters > 16000 ? 5 : 4;
      const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);
      const totalLen = Math.max(200, route.totalLengthMeters);
      const loopLen = 2 * totalLen;

      for (let i = 0; i < busCount; i++) {
        const evenFraction = i / busCount;
        const perturbation = 0;

        const loopDist = (evenFraction * loopLen) % loopLen;
        const isInbound = loopDist > totalLen;
        const direction = isInbound ? 'INBOUND' : 'OUTBOUND';
        const dist = isInbound
          ? Math.max(40, Math.min(totalLen - 40, loopLen - loopDist))
          : Math.max(40, Math.min(totalLen - 40, loopDist));

        const pos = positionAlongShape(route.shape, dist);
        const bearing = isInbound ? (pos.bearing + 180) % 360 : pos.bearing;

        let nextStopIdx = 0;
        let lastPassedIdx = 0;
        if (isInbound) {
          let found = -1;
          for (let s = route.stops.length - 1; s >= 0; s--) {
            if (route.stops[s].distanceAlongRouteMeters < dist) {
              found = s;
              break;
            }
          }
          nextStopIdx = found >= 0 ? found : 0;
          lastPassedIdx = Math.min(route.stops.length - 1, nextStopIdx + 1);
        } else {
          const found = route.stops.findIndex((s) => s.distanceAlongRouteMeters > dist);
          nextStopIdx = found >= 0 ? found : route.stops.length - 1;
          lastPassedIdx = Math.max(0, nextStopIdx - 1);
        }

        const edge = resolveEdgeForDistance(this.sumoGraph, route.routeId, dist);
        const directedTraveledDist = isInbound ? totalLen - dist : dist;
        const directedPassedCount = isInbound
          ? Math.max(0, route.stops.length - 1 - lastPassedIdx)
          : lastPassedIdx;
        const scheduledElapsedSec = directedTraveledDist / baseSpeedMps + directedPassedCount * 14;
        const tripStartSimTimeSec = -Math.round(scheduledElapsedSec * (1 + perturbation * 0.8));

        const prevStopDist = route.stops[lastPassedIdx]?.distanceAlongRouteMeters ?? 0;
        const nextStopDist =
          route.stops[nextStopIdx]?.distanceAlongRouteMeters ?? route.totalLengthMeters;
        const segSpan = Math.max(1, Math.abs(nextStopDist - prevStopDist));
        const segmentProgressPct = Math.round(
          Math.max(0, Math.min(100, (Math.abs(dist - prevStopDist) / segSpan) * 100))
        );

        const fleetCode = `${route.shortName}-${String(i + 1).padStart(2, '0')}`;
        created.push({
          busId: `BUS_${route.shortName}_${globalIdx++}`,
          fleetCode,
          routeId: route.routeId,
          routeShortName: route.shortName,
          routeColor: route.color,
          tripId: `TRIP_${route.shortName}_${i + 1}`,
          tripStartSimTimeSec,
          direction,
          tripCount: 1,
          geoReliable: false,
          lat: pos.lat,
          lng: pos.lng,
          bearing,
          distanceAlongRouteMeters: dist,
          speedKmh: route.baseSpeedKmh,
          passengerLoad: 18 + ((i * 9) % 28),
          capacity: 85,
          lastPassedStopIndex: lastPassedIdx,
          lastPassedStopName: route.stops[lastPassedIdx]?.stopName ?? 'Origin',
          nextStopIndex: nextStopIdx,
          nextStopName: route.stops[nextStopIdx]?.stopName ?? 'Terminus',
          segmentProgressPct,
          terminusStopName: isInbound
            ? (route.stops[0]?.stopName ?? 'Origin')
            : (route.stops[route.stops.length - 1]?.stopName ?? 'Terminus'),
          state: 'RUNNING',
          dwellRemainingSec: 0,
          activeHoldRemainingSec: 0,
          totalHoldAppliedSec: 0,
          forwardHeadwaySec: route.scheduledHeadwaySec,
          backwardHeadwaySec: route.scheduledHeadwaySec,
          scheduledHeadwaySec: route.scheduledHeadwaySec,
          physicalSpacingMeters: Math.round(loopLen / busCount),
          isSpacingBunched: false,
          bunchingStatus: 'NOMINAL',
          congestionIndex: 1.05,
          stopPassages: [],
          predictions: {
            inferenceAvailable: false,
            nextStopEtaSec: null,
            nextStopScheduledEtaSec: null,
            nextStopCi90Sec: null,
            terminusEtaSec: null,
            terminusScheduledEtaSec: null,
            terminusCi90Sec: null,
            scheduleDeviationSec: null,
            bunchingProbability: null,
            recommendedHoldSec: 0,
            controlReason: 'Waiting for prediction service.',
            modelConfidence: null,
            stopQImpactSec: 0,
            linkSpeedKmh: route.baseSpeedKmh,
            topFeatures: [],
            upcomingStops: [],
          },
          sumoEdgeId: edge?.edgeId ?? `E_${route.shortName}_0_1`,
          sumoLaneIndex: 0,
          sumoSignalState: 'FREE',
          telemetrySource:
            this.config.sourceMode === 'EXTERNAL_TRACI' ? 'EXTERNAL_TRACI' : 'SUMO_GRAPH',
          lastUpdatedSimTimeSec: 0,
        });
      }
    }

    this.buses = created;
    this.recomputeHeadwaysAndPredictions();
    this.sampleHistoryPoint();
  }

  public setRunning(running: boolean): void {
    this.config.running = running;
    this.enqueueTraciCommand({ type: 'sim:setRunning', running });
  }

  public setSpeed(speedMultiplier: number): void {
    this.config.speedMultiplier = Math.max(1, Math.min(10, speedMultiplier));
    this.enqueueTraciCommand({
      type: 'traci:speed',
      speedMultiplier: this.config.speedMultiplier,
    });
  }

  public setDemandRegime(regime: DemandRegime): void {
    this.config.demandRegime = regime;
    this.enqueueTraciCommand({ type: 'traci:demand', demandRegime: regime });
  }

  public setTrafficScenario(scenario: TrafficScenario): void {
    this.config.trafficScenario = scenario;
    this.enqueueTraciCommand({
      type: 'traci:scenario',
      scenario,
      intensity: this.config.trafficIntensity,
    });
    if (this.traciStatus.connected) {
      this.traciStatus.syncedScenario = scenario;
      this.traciStatus.lastCommandAck = `Synced scenario ${scenario} to SUMO edges`;
    }
  }

  public setTrafficIntensity(intensity: number): void {
    this.config.trafficIntensity = Number(Math.max(0.6, Math.min(1.8, intensity)).toFixed(2));
    this.enqueueTraciCommand({
      type: 'traci:intensity',
      intensity: this.config.trafficIntensity,
    });
    if (this.traciStatus.connected) {
      this.traciStatus.syncedIntensity = this.config.trafficIntensity;
      this.traciStatus.lastCommandAck = `Synced traffic intensity ${this.config.trafficIntensity}x to SUMO edges`;
    }
  }

  public setAutoEqualize(enabled: boolean): void {
    this.config.autoEqualizeEnabled = enabled;
    this.config.holdingPolicy = enabled ? 'ML_EQUALIZER' : 'NONE';
  }

  public setHoldingPolicy(policy: HoldingPolicy): void {
    this.config.holdingPolicy = policy;
    this.config.autoEqualizeEnabled = policy !== 'NONE';
  }

  public setSourceMode(mode: 'INTERNAL_PHYSICS' | 'EXTERNAL_TRACI', fromUser = true): void {
    this.config.sourceMode = mode;
    if (fromUser) {
      this.manualOverrideToInternal = mode === 'INTERNAL_PHYSICS' && this.traciStatus.connected;
    }
    if (mode === 'INTERNAL_PHYSICS') {
      for (const bus of this.buses) {
        bus.telemetrySource = 'SUMO_GRAPH';
      }
    }
  }

  public onTraciConnected(clientAddress: string): void {
    this.manualOverrideToInternal = false;
    this.lastTraciStep = null;
    this.traciStatus = {
      ...this.traciStatus,
      connected: true,
      clientAddress,
      lastHeartbeatIso: new Date().toISOString(),
      syncedScenario: this.config.trafficScenario,
      syncedIntensity: this.config.trafficIntensity,
      lastCommandAck: 'Auto-switched to External SUMO TraCI & synced scenario edges',
    };
    this.setSourceMode('EXTERNAL_TRACI', false);
  }

  public onTraciDisconnected(): boolean {
    this.traciStatus = {
      ...this.traciStatus,
      connected: false,
      clientAddress: null,
      lastCommandAck: 'External SUMO bridge disconnected; external movement paused',
    };
    this.lastTraciStep = null;
    this.manualOverrideToInternal = false;

    // External mode is never silently replaced by internal physics. A user must
    // explicitly switch back to demo fallback mode.
    return this.config.sourceMode === 'EXTERNAL_TRACI';
  }

  public updateTraciStatus(partial: Partial<TraciBridgeStatus>): void {
    this.traciStatus = { ...this.traciStatus, ...partial };
  }

  private accumulateStopPassengers(simDt: number): void {
    const demandScale = DEMAND_RATES[this.config.demandRegime];
    const scenario = this.config.trafficScenario;
    for (const route of this.routes) {
      for (const stop of route.stops) {
        let scenarioStopScale = 1.0;
        if (scenario === 'HUB_EVENT_SURGE' && stop.isControlPoint) {
          scenarioStopScale = 2.45;
        } else if (scenario === 'DOWNTOWN_GRIDLOCK' && stop.isControlPoint) {
          scenarioStopScale = 1.25;
        } else if (scenario === 'CORRIDOR_INCIDENT') {
          scenarioStopScale = 1.15;
        }

        const expectedArrivals =
          (stop.arrivalRatePaxPerMin / 60) * demandScale * scenarioStopScale * simDt;
        const whole = Math.floor(expectedArrivals);
        const frac = expectedArrivals - whole;
        const arrivals = whole + (Math.random() < frac ? 1 : 0);
        stop.waitingPassengers = Math.min(60, stop.waitingPassengers + arrivals);
      }
    }
  }

  private processStopArrival(
    bus: SimulatedBus,
    route: TransitRoute,
    stop: TransitStop,
    stopIndex: number,
    simTimeSec: number,
    opts?: {
      externalControlled?: boolean;
      externalPax?: number;
    }
  ): boolean {
    this.predictor.recordStopArrival(bus, stop.stopId, simTimeSec);

    const isTerminus =
      bus.direction === 'INBOUND' ? stopIndex <= 0 : stopIndex >= route.stops.length - 1;
    const alighting = Math.min(
      bus.passengerLoad,
      Math.round(2 + bus.passengerLoad * (isTerminus ? 1.0 : 0.19))
    );
    const spaceAvailable = Math.max(0, bus.capacity - (bus.passengerLoad - alighting));
    const boarding = Math.min(spaceAvailable, stop.waitingPassengers);
    stop.waitingPassengers = Math.max(0, stop.waitingPassengers - boarding);

    const scheduledSimTimeSec =
      stop.scheduledArrivalTimeSec == null
        ? null
        : stop.scheduledArrivalTimeSec +
          (bus.scheduleOffsetSec ?? 0);
    const actualSimTimeSec = Math.round(simTimeSec);
    const delaySec =
      scheduledSimTimeSec === null ? null : actualSimTimeSec - scheduledSimTimeSec;

    if (typeof opts?.externalPax === 'number' && opts.externalPax > 0) {
      bus.passengerLoad = opts.externalPax;
    } else {
      bus.passengerLoad = Math.max(0, bus.passengerLoad - alighting + boarding);
    }

    const scenarioDwellScale =
      this.config.trafficScenario === 'RAIN_SLOWDOWN'
        ? 1.24
        : this.config.trafficScenario === 'HUB_EVENT_SURGE'
        ? 1.2
        : 1.0;
    const dwellSec = (4 + boarding * 1.85 + alighting * 0.95) * scenarioDwellScale;

    if (!opts?.externalControlled) {
      bus.dwellRemainingSec = Number(dwellSec.toFixed(1));
      bus.state = 'BOARDING';
      bus.speedKmh = 0;
    }

    if (stop.lastDepartureSimTimeSec > 0) {
      const arrivalHeadwaySec = Math.max(
        30,
        Math.min(
          route.scheduledHeadwaySec * 2.5,
          Math.round(simTimeSec - stop.lastDepartureSimTimeSec)
        )
      );
      const sampleQ = Math.min(0.28, Math.max(0.02, dwellSec / Math.max(60, arrivalHeadwaySec)));
      stop.qFactor = Number((stop.qFactor * 0.68 + sampleQ * 0.32).toFixed(3));
      stop.avgDwellSec = Math.round(stop.avgDwellSec * 0.65 + dwellSec * 0.35);
      stop.recentHeadways.push({
        simTimeSec: actualSimTimeSec,
        fleetCode: bus.fleetCode,
        headwaySec: arrivalHeadwaySec,
        dwellSec: Math.round(dwellSec),
        delaySec,
      });
      if (stop.recentHeadways.length > 16) stop.recentHeadways.shift();
      this.recomputeStopWaitStats(stop, route.scheduledHeadwaySec);
    } else {
      stop.avgDwellSec = Math.round(dwellSec);
    }
    stop.lastDepartureSimTimeSec = simTimeSec + dwellSec;

    bus.stopPassages.push({
      stopId: stop.stopId,
      stopName: stop.stopName,
      sequence: stop.sequence,
      actualSimTimeSec,
      departureSimTimeSec: null,
      scheduledSimTimeSec,
      delaySec,
      boardingPax: boarding,
    });
    if (bus.stopPassages.length > 35) bus.stopPassages.shift();

    // Execute selected Buskit Holding Control Policy at control stops
    if (
      this.config.holdingPolicy !== 'NONE' &&
      stop.isControlPoint &&
      !isTerminus
    ) {
      let holdToApply = 0;
      let holdMode: HoldingEvent['mode'] = 'AUTO_EQUALIZER';
      let holdReason = bus.predictions.controlReason;

      if (this.config.holdingPolicy === 'FIXED_60S') {
        if (bus.forwardHeadwaySec < route.scheduledHeadwaySec * 0.72) {
          holdToApply = 60;
          holdMode = 'FIXED_60S';
          holdReason = `Buskit Fixed 60s hold triggered (fwd headway ${bus.forwardHeadwaySec}s < 72% target).`;
        }
      } else if (this.config.holdingPolicy === 'NAIVE_HEADWAY') {
        const deficit = route.scheduledHeadwaySec - bus.forwardHeadwaySec;
        if (deficit > route.scheduledHeadwaySec * 0.15) {
          holdToApply = Math.min(this.config.maxHoldSec, Math.round(deficit));
          holdMode = 'NAIVE_HEADWAY';
          holdReason = `Buskit Naive Headway hold (${holdToApply}s = H_target − H_fwd).`;
        }
      } else if (this.config.holdingPolicy === 'ML_EQUALIZER') {
        if (bus.predictions.recommendedHoldSec >= 12) {
          holdToApply = bus.predictions.recommendedHoldSec;
          holdMode = 'AUTO_EQUALIZER';
        }
      }

      if (holdToApply >= 10) {
        this.applyHold(bus.busId, holdToApply, holdMode, holdReason);
      }
    }

    return isTerminus;
  }

  private recordStopDeparture(bus: SimulatedBus, simTimeSec: number): void {
    const passage = [...bus.stopPassages]
      .reverse()
      .find((item) => item.departureSimTimeSec === null);
    if (passage) passage.departureSimTimeSec = Math.round(simTimeSec);
  }

  public ingestTraciFrame(payload: {
    step?: number;
    mappingAuthority?: string;
    routeGeometry?: Array<{ routeId: string; geoReliable: boolean; shape: Array<{ lat: number; lng: number }> }>;
    scenario?: TrafficScenario;
    intensity?: number;
    vehicles?: {
      id: string;
      routeId?: string;
      lat: number | null;
      lng: number | null;
      geoReliable?: boolean;
      speedKmh: number;
      bearing?: number;
      passengerLoad?: number;
      distanceMeters?: number;
      roadId?: string;
      laneIndex?: number;
      isStopped?: boolean;
    }[];
  }): void {
    const wasConnected = this.traciStatus.connected;
    this.traciStatus.connected = true;
    this.traciStatus.lastHeartbeatIso = new Date().toISOString();
    if (payload.scenario) this.traciStatus.syncedScenario = payload.scenario;
    if (payload.mappingAuthority === "PILOT_UNVERIFIED") {
      this.config.gtfsSourceName = "UNVERIFIED SUMO PILOT - no geographic route mapping";
    } else if (payload.mappingAuthority === "SUMO_LANE_GEOMETRY") {
      this.config.gtfsSourceName = "SUMO lane geometry with geographic projection";
    }
    if (typeof payload.intensity === 'number') this.traciStatus.syncedIntensity = payload.intensity;

    if (!wasConnected && !this.manualOverrideToInternal) {
      this.setSourceMode('EXTERNAL_TRACI', false);
    }

    let simDt = 1.0;
    if (typeof payload.step === 'number') {
      if (this.lastTraciStep !== null && payload.step > this.lastTraciStep) {
        simDt = Math.max(0.5, Math.min(10, payload.step - this.lastTraciStep));
      }
      this.lastTraciStep = payload.step;
      this.traciStatus.sumoStep = payload.step;
    }

    if (Array.isArray(payload.routeGeometry)) {
      for (const geometry of payload.routeGeometry) {
        if (!geometry.geoReliable || !Array.isArray(geometry.shape) || geometry.shape.length < 2) continue;
        const rawRouteId = geometry.routeId.replace(/^R_/i, '');
        const directionMatch = /_(OUTBOUND|INBOUND)$/i.exec(rawRouteId);
        if (!directionMatch) continue;
        const direction = directionMatch[1].toUpperCase();
        const routeKey = rawRouteId
          .slice(0, -directionMatch[0].length)
          .replace(/^CAS_/i, '')
          .toUpperCase();
        const route = this.routes.find((candidate) =>
          [candidate.routeId, candidate.shortName, candidate.routeId.replace(/^CAS_/i, '')]
            .some((alias) => alias.toUpperCase() === routeKey)
        );
        if (!route) continue;
        const enriched = enrichShapeDistances(geometry.shape);
        if (direction === 'INBOUND') {
          route.inboundShape = enriched.shape;
          route.inboundGeometryAuthority = 'SUMO_LANE_GEOMETRY';
        } else {
          route.outboundShape = enriched.shape;
          route.shape = enriched.shape;
          route.totalLengthMeters = enriched.totalLengthMeters;
          route.outboundGeometryAuthority = 'SUMO_LANE_GEOMETRY';
        }
      }
    }

    if (!Array.isArray(payload.vehicles) || payload.vehicles.length === 0) return;

    this.traciStatus.mappedVehicles = payload.vehicles.length;

    if (this.config.sourceMode !== 'EXTERNAL_TRACI') return;

    this.config.simTimeSec += simDt;
    this.accumulateStopPassengers(simDt);

    for (const v of payload.vehicles) {
      const normalizedIncomingId = v.id.replace(/_/g, '-');
      const flowBaseId = v.id.split('.')[0];
      const target = this.buses.find(
        (b) =>
          b.busId === v.id ||
          b.fleetCode === v.id ||
          b.fleetCode === normalizedIncomingId ||
          b.fleetCode === flowBaseId ||
          b.busId === flowBaseId
      );
      if (!target) continue;

      const route =
        (v.routeId
          ? this.routes.find(
              (r) =>
                r.routeId === v.routeId ||
                r.shortName === v.routeId ||
                r.routeId.replace(/[^a-zA-Z0-9_]/g, '_') === v.routeId
            )
          : undefined) ?? this.routes.find((r) => r.routeId === target.routeId);

      target.telemetrySource = 'EXTERNAL_TRACI';
      target.speedKmh = Number(Math.max(0, v.speedKmh).toFixed(1));
      if (typeof v.laneIndex === 'number') {
        target.sumoLaneIndex = v.laneIndex;
      }

      if (target.activeHoldRemainingSec > 0) {
        target.activeHoldRemainingSec = Math.max(0, target.activeHoldRemainingSec - simDt);
      }

      if (route && route.shape.length >= 2) {
        const prevDist = target.distanceAlongRouteMeters;
        let hintDist = prevDist;
        let matchedEdge =
          typeof v.roadId === 'string' && !v.roadId.startsWith(':')
            ? this.sumoGraph.edgeMap[v.roadId]
            : undefined;

        if (!matchedEdge && typeof v.roadId === 'string' && !v.roadId.startsWith(':')) {
          const match = /^E_.+_(\d+)_(\d+)$/.exec(v.roadId);
          if (match) {
            const fromIdx = Number(match[1]);
            const toIdx = Number(match[2]);
            const dFrom = route.stops[fromIdx]?.distanceAlongRouteMeters;
            const dTo = route.stops[toIdx]?.distanceAlongRouteMeters;
            if (typeof dFrom === 'number' && typeof dTo === 'number') {
              hintDist = (dFrom + dTo) / 2;
            }
          }
        } else if (matchedEdge) {
          hintDist = (matchedEdge.startDistM + matchedEdge.endDistM) / 2;
        }

        const validGeoPoint =
          v.geoReliable === true &&
          typeof v.lat === 'number' &&
          typeof v.lng === 'number' &&
          Number.isFinite(v.lat) &&
          Number.isFinite(v.lng) &&
          v.lat >= 20 && v.lat <= 40 &&
          v.lng >= -12 && v.lng <= -3;
        target.geoReliable = validGeoPoint;

        let distanceByTelemetry = hintDist;
        if (typeof v.distanceMeters === 'number') {
          distanceByTelemetry = v.distanceMeters % Math.max(100, route.totalLengthMeters);
        }

        if (validGeoPoint && typeof v.lat === 'number' && typeof v.lng === 'number') {
          target.lat = v.lat;
          target.lng = v.lng;
          target.bearing = typeof v.bearing === 'number' ? v.bearing : target.bearing;
        } else {
          const pilotCycleMeters = 3000;
          const pilotHalfCycleMeters = 1500;
          const cycleDistance = typeof v.distanceMeters === 'number'
            ? ((v.distanceMeters % pilotCycleMeters) + pilotCycleMeters) % pilotCycleMeters
            : 0;
          const canonicalDirection = target.direction === 'INBOUND' ? 'INBOUND' : 'OUTBOUND';
          target.direction = canonicalDirection;
          const phaseDistance = cycleDistance <= pilotHalfCycleMeters
            ? cycleDistance
            : pilotCycleMeters - cycleDistance;
          const directedDistance = canonicalDirection === 'INBOUND'
            ? route.totalLengthMeters - (phaseDistance / pilotHalfCycleMeters) * route.totalLengthMeters
            : (phaseDistance / pilotHalfCycleMeters) * route.totalLengthMeters;
          target.distanceAlongRouteMeters = Math.max(
            0,
            Math.min(route.totalLengthMeters, directedDistance)
          );

          const position = positionAlongShape(route.shape, target.distanceAlongRouteMeters);
          target.lat = position.lat;
          target.lng = position.lng;
          target.bearing = target.direction === 'INBOUND'
            ? (position.bearing + 180) % 360
            : position.bearing;
        }

        const resolvedEdge =
          matchedEdge ??
          resolveEdgeForDistance(this.sumoGraph, route.routeId, target.distanceAlongRouteMeters);
        target.sumoEdgeId =
          typeof v.roadId === 'string' && v.roadId.length > 0
            ? v.roadId
            : resolvedEdge?.edgeId ?? target.sumoEdgeId;

        const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);
        const speedMps = (target.speedKmh * 1000) / 3600;
        if (resolvedEdge) {
          const scenarioEdge = computeScenarioEdgeSpeedMps(
            resolvedEdge,
            this.config.trafficScenario,
            this.config.trafficIntensity,
            DEMAND_RATES[this.config.demandRegime],
            this.config.simTimeSec
          );
          if (target.speedKmh >= 4) {
            const measuredRatio = route.baseSpeedKmh / target.speedKmh;
            target.congestionIndex = Number(
              Math.max(0.85, Math.min(3.5, measuredRatio * 0.65 + scenarioEdge.congestionIndex * 0.35)).toFixed(2)
            );
          } else {
            target.congestionIndex = scenarioEdge.congestionIndex;
          }
        }

        if (route.linkSpeedsMps && target.nextStopIndex > 0 && target.speedKmh >= 2) {
          const lIdx = Math.min(route.linkSpeedsMps.length - 1, target.nextStopIndex - 1);
          const prevLinkMps = route.linkSpeedsMps[lIdx] ?? baseSpeedMps;
          route.linkSpeedsMps[lIdx] = Number((prevLinkMps * 0.85 + speedMps * 0.15).toFixed(2));
        }

        // Detect continuous loop wrap-around or forward stop crossings directly from TraCI motion
        const wrappedToOrigin =
          prevDist > route.totalLengthMeters * 0.72 &&
          target.distanceAlongRouteMeters < route.totalLengthMeters * 0.25;

        if (wrappedToOrigin) {
          const terminusIdx = route.stops.length - 1;
          const terminusStop = route.stops[terminusIdx];
          if (terminusStop && target.lastPassedStopIndex < terminusIdx) {
            this.processStopArrival(target, route, terminusStop, terminusIdx, this.config.simTimeSec, {
              externalControlled: true,
              externalPax: v.passengerLoad,
            });
          }
          target.tripStartSimTimeSec = Math.round(this.config.simTimeSec);
          const originStop = route.stops[0];
          target.stopPassages = originStop
            ? [
                {
                  stopId: originStop.stopId,
                  stopName: originStop.stopName,
                  sequence: originStop.sequence,
                  actualSimTimeSec: Math.round(this.config.simTimeSec),
                  departureSimTimeSec: null,
                  scheduledSimTimeSec:
                    originStop.scheduledArrivalTimeSec == null
                      ? null
                      : originStop.scheduledArrivalTimeSec +
                        (target.scheduleOffsetSec ?? 0),
                  delaySec:
                    originStop.scheduledArrivalTimeSec == null
                      ? null
                      : Math.round(this.config.simTimeSec) -
                        (originStop.scheduledArrivalTimeSec +
                          (target.scheduleOffsetSec ?? 0)),
                  boardingPax: 0,
                },
              ]
            : [];
          target.lastPassedStopIndex = 0;
          target.lastPassedStopName = originStop?.stopName ?? 'Origin';
          target.nextStopIndex = 1 < route.stops.length ? 1 : 0;
          target.nextStopName = route.stops[target.nextStopIndex]?.stopName ?? 'Terminus';
          if (typeof v.passengerLoad !== 'number') {
            target.passengerLoad = Math.round(8 + Math.random() * 10);
          }
        } else {
          // Process any stops passed monotonically along the SUMO corridor
          while (target.nextStopIndex < route.stops.length) {
            const upcoming = route.stops[target.nextStopIndex];
            if (!upcoming) break;
            if (target.distanceAlongRouteMeters >= upcoming.distanceAlongRouteMeters - 20) {
              const hitTerminus = this.processStopArrival(
                target,
                route,
                upcoming,
                target.nextStopIndex,
                this.config.simTimeSec,
                {
                  externalControlled: true,
                  externalPax: v.passengerLoad,
                }
              );
              if (hitTerminus) {
                target.lastPassedStopIndex = target.nextStopIndex;
                target.lastPassedStopName = upcoming.stopName;
                break;
              } else {
                target.lastPassedStopIndex = target.nextStopIndex;
                target.lastPassedStopName = upcoming.stopName;
                target.nextStopIndex += 1;
              }
            } else {
              break;
            }
          }
          target.nextStopName = route.stops[target.nextStopIndex]?.stopName ?? 'Terminus';
        }

        const prevD = route.stops[target.lastPassedStopIndex]?.distanceAlongRouteMeters ?? 0;
        const nextD =
          route.stops[target.nextStopIndex]?.distanceAlongRouteMeters ?? route.totalLengthMeters;
        target.segmentProgressPct = Math.round(
          Math.max(0, Math.min(100, ((target.distanceAlongRouteMeters - prevD) / Math.max(1, nextD - prevD)) * 100))
        );
      } else {
        target.geoReliable = false;
        if (typeof v.lat === 'number' && typeof v.lng === 'number') {
          target.lat = v.lat;
          target.lng = v.lng;
        }
        if (typeof v.bearing === 'number') target.bearing = v.bearing;
        if (typeof v.distanceMeters === 'number') {
          target.distanceAlongRouteMeters = v.distanceMeters;
        }
        if (typeof v.roadId === 'string') target.sumoEdgeId = v.roadId;
      }

      if (typeof v.passengerLoad === 'number' && v.passengerLoad > 0) {
        target.passengerLoad = v.passengerLoad;
      }

      const stopped = Boolean(v.isStopped) || target.speedKmh < 1.4;
      if (target.activeHoldRemainingSec > 0 && stopped) {
        target.state = 'HOLDING';
        target.sumoSignalState = 'FREE';
      } else if (v.isStopped) {
        target.state = 'BOARDING';
        target.sumoSignalState = 'FREE';
      } else if (stopped) {
        target.state = 'BOARDING';
        target.sumoSignalState = 'RED_WAIT';
      } else {
        target.state = 'RUNNING';
        target.sumoSignalState = 'GREEN';
      }
      target.lastUpdatedSimTimeSec = this.config.simTimeSec;
    }

    this.recomputeHeadwaysAndPredictions(simDt);
    if (this.config.simTimeSec - this.lastHistorySampleSec >= 5) {
      this.sampleHistoryPoint();
    }
  }

  public injectBusDelay(busId: string, delaySec: number): void {
    const bus = this.buses.find((b) => b.busId === busId);
    if (!bus) return;
    const clampedDelay = Math.max(15, delaySec);
    bus.dwellRemainingSec += clampedDelay;
    bus.state = 'BOARDING';
    bus.speedKmh = 0;
    this.enqueueTraciCommand({
      type: 'traci:perturb',
      busId: bus.busId,
      fleetCode: bus.fleetCode,
      delaySec: clampedDelay,
    });
  }

  public surgeStopDemand(routeId: string, stopId: string, extraPax: number): void {
    const route = this.routes.find((r) => r.routeId === routeId);
    const stop = route?.stops.find((s) => s.stopId === stopId);
    if (!stop) return;
    stop.waitingPassengers = Math.min(65, stop.waitingPassengers + extraPax);
  }

  public applyHold(
    busId: string,
    holdSec: number,
    mode: HoldingEvent['mode'] = 'MANUAL',
    reason = 'Dispatcher manual holding command'
  ): void {
    const bus = this.buses.find((b) => b.busId === busId);
    if (!bus) return;
    const clamped = Math.max(10, Math.min(this.config.maxHoldSec, Math.round(holdSec)));
    bus.activeHoldRemainingSec = clamped;
    bus.totalHoldAppliedSec += clamped;
    bus.state = 'HOLDING';
    bus.speedKmh = 0;

    this.holdingEvents.unshift({
      id: `HOLD_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      simTimeSec: Math.round(this.config.simTimeSec),
      timestampIso: new Date().toISOString(),
      busId: bus.busId,
      fleetCode: bus.fleetCode,
      routeShortName: bus.routeShortName,
      stopName: bus.nextStopName,
      holdDurationSec: clamped,
      mode,
      reason,
    });
    if (this.holdingEvents.length > 50) this.holdingEvents.pop();

    if (this.config.sourceMode === 'EXTERNAL_TRACI' || this.traciStatus.connected) {
      this.enqueueTraciCommand({
        type: 'traci:hold',
        busId: bus.busId,
        fleetCode: bus.fleetCode,
        holdSec: clamped,
        stopName: bus.nextStopName,
      });
      this.traciStatus.lastCommandAck = `Hold ${clamped}s queued for ${bus.fleetCode}`;
    }
  }

  public releaseHold(busId: string): void {
    const bus = this.buses.find((b) => b.busId === busId);
    if (!bus) return;
    bus.activeHoldRemainingSec = 0;
    if (bus.state === 'HOLDING') {
      bus.state = bus.dwellRemainingSec > 0 ? 'BOARDING' : 'RUNNING';
    }
    this.enqueueTraciCommand({
      type: 'traci:releaseHold',
      busId: bus.busId,
      fleetCode: bus.fleetCode,
    });
  }

  public step(realDeltaSec: number): void {
    if (!this.config.running) return;
    if (this.config.sourceMode === 'EXTERNAL_TRACI') {
      // External SUMO TraCI is authoritative. It either advances through frames or is paused.
      return;
    }

    const simDt = Math.min(10, realDeltaSec * this.config.speedMultiplier);
    this.config.simTimeSec += simDt;
    const demandScale = DEMAND_RATES[this.config.demandRegime];
    const scenario = this.config.trafficScenario;
    const trafficIntensity = this.config.trafficIntensity;

    // 1. Accumulate passengers stochastically at every Casablanca stop
    this.accumulateStopPassengers(simDt);

    // Group buses by route for IDM car-following along SUMO edges
    const busesByRoute: Record<string, SimulatedBus[]> = {};
    for (const b of this.buses) {
      if (!busesByRoute[b.routeId]) busesByRoute[b.routeId] = [];
      busesByRoute[b.routeId].push(b);
    }
    const leadLookup: Record<string, { lead: SimulatedBus; gapM: number }> = {};
    for (const route of this.routes) {
      const fleet = busesByRoute[route.routeId] ?? [];
      const totalLen = Math.max(100, route.totalLengthMeters);
      const loopLen = 2 * totalLen;
      fleet.sort(
        (a, b) => this.getLoopProgressMeters(a, totalLen) - this.getLoopProgressMeters(b, totalLen)
      );
      for (let i = 0; i < fleet.length; i++) {
        const curr = fleet[i];
        const lead = fleet[(i + 1) % fleet.length];
        let gapM =
          this.getLoopProgressMeters(lead, totalLen) - this.getLoopProgressMeters(curr, totalLen);
        if (gapM <= 0) gapM += loopLen;
        leadLookup[curr.busId] = { lead, gapM };
      }
    }

    // 2. Advance each bus along its canonical SUMO junction/edge graph
    for (let rIdx = 0; rIdx < this.routes.length; rIdx++) {
      const route = this.routes[rIdx];
      const fleet = busesByRoute[route.routeId] ?? [];
      const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);

      for (const bus of fleet) {
        bus.telemetrySource = 'SUMO_GRAPH';
        const currentEdge = resolveEdgeForDistance(
          this.sumoGraph,
          route.routeId,
          bus.distanceAlongRouteMeters
        );
        if (currentEdge) {
          bus.sumoEdgeId = currentEdge.edgeId;
        }

        if (bus.activeHoldRemainingSec > 0) {
          bus.activeHoldRemainingSec = Math.max(0, bus.activeHoldRemainingSec - simDt);
          bus.state = 'HOLDING';
          bus.speedKmh = 0;
          bus.sumoLaneIndex = 0;
          bus.sumoSignalState = 'FREE';
          if (bus.activeHoldRemainingSec === 0) {
            bus.state = bus.dwellRemainingSec > 0 ? 'BOARDING' : 'RUNNING';
            if (bus.dwellRemainingSec === 0) {
              this.recordStopDeparture(bus, this.config.simTimeSec);
            }
          }
          continue;
        }

        if (bus.dwellRemainingSec > 0) {
          bus.dwellRemainingSec = Math.max(0, bus.dwellRemainingSec - simDt);
          bus.state = 'BOARDING';
          bus.speedKmh = 0;
          bus.sumoLaneIndex = 0;
          bus.sumoSignalState = 'FREE';
          if (bus.dwellRemainingSec === 0) {
            bus.state = 'RUNNING';
            if (bus.activeHoldRemainingSec === 0) {
              this.recordStopDeparture(bus, this.config.simTimeSec);
            }
          }
          continue;
        }

        // SUMO Edge scenario speed limit & congestion calculation
        const edgeMetrics = currentEdge
          ? computeScenarioEdgeSpeedMps(
              currentEdge,
              scenario,
              trafficIntensity,
              demandScale,
              this.config.simTimeSec
            )
          : { maxSpeedMps: baseSpeedMps, congestionIndex: 1.0 };

        bus.congestionIndex = edgeMetrics.congestionIndex;

        // Traffic signal phase check at shared SUMO junction ahead
        const toNode = currentEdge ? this.sumoGraph.junctionMap[currentEdge.toNodeId] : undefined;
        const signalState: SumoSignalState = getJunctionSignalState(
          toNode,
          this.config.simTimeSec,
          rIdx
        );
        bus.sumoSignalState = signalState;

        const distToEdgeEnd = currentEdge
          ? bus.direction === 'INBOUND'
            ? bus.distanceAlongRouteMeters - currentEdge.startDistM
            : currentEdge.endDistM - bus.distanceAlongRouteMeters
          : 999;

        if (signalState === 'RED_WAIT' && distToEdgeEnd >= 4 && distToEdgeEnd <= 28) {
          bus.speedKmh = 0;
          bus.state = 'RUNNING';
          bus.sumoLaneIndex = 0;
          continue;
        }

        // Intelligent Driver Model (IDM) car-following constraint on SUMO edge
        const leadInfo = leadLookup[bus.busId];
        let idmScale = 1.0;
        let laneIdx = 0;
        if (leadInfo && leadInfo.gapM < 120) {
          const desiredGap = 14 + ((bus.speedKmh / 3.6) * 1.6);
          if (leadInfo.gapM < 22 && leadInfo.lead.speedKmh < 2) {
            // Pull into passing lane 1 if lead bus is holding/boarding at curb bay
            laneIdx = 1;
            idmScale = 0.72;
          } else if (leadInfo.gapM < desiredGap) {
            idmScale = Math.max(0.25, leadInfo.gapM / Math.max(1, desiredGap));
          }
        }
        // Keep curb lane 0 when approaching next bus stop bay
        const nextStop = route.stops[bus.nextStopIndex];
        const distToNextStop = nextStop
          ? bus.direction === 'INBOUND'
            ? bus.distanceAlongRouteMeters - nextStop.distanceAlongRouteMeters
            : nextStop.distanceAlongRouteMeters - bus.distanceAlongRouteMeters
          : 999;
        bus.sumoLaneIndex = distToNextStop <= 120 ? 0 : laneIdx;

        const loadFactor = 1 - Math.min(0.18, (bus.passengerLoad / bus.capacity) * 0.16);
        const stochasticSpeedNoise = 0.94 + Math.random() * 0.12;
        const edgeMaxKmh = edgeMetrics.maxSpeedMps * 3.6;
        const targetSpeedKmh =
          edgeMaxKmh * loadFactor * stochasticSpeedNoise * idmScale;

        bus.speedKmh = Number(Math.max(4.0, Math.min(46, targetSpeedKmh)).toFixed(1));
        bus.state = 'RUNNING';

        const speedMps = (bus.speedKmh * 1000) / 3600;
        const prevDist = bus.distanceAlongRouteMeters;
        let nextDist =
          bus.direction === 'INBOUND'
            ? prevDist - speedMps * simDt
            : prevDist + speedMps * simDt;

        // Update Buskit per-link speed window gently while bus traverses the SUMO edge
        if (route.linkSpeedsMps && route.linkSpeedsMps.length > 0) {
          const rawLIdx = bus.direction === 'INBOUND' ? bus.nextStopIndex : bus.nextStopIndex - 1;
          const lIdx = Math.max(0, Math.min(route.linkSpeedsMps.length - 1, rawLIdx));
          const prevLinkMps = route.linkSpeedsMps[lIdx] ?? baseSpeedMps;
          route.linkSpeedsMps[lIdx] = Number((prevLinkMps * 0.9 + speedMps * 0.1).toFixed(2));
        }

        // Check if bus reaches its upcoming stop bay along its active travel direction
        const reachedStop =
          nextStop &&
          (bus.direction === 'INBOUND'
            ? nextDist <= nextStop.distanceAlongRouteMeters
            : nextDist >= nextStop.distanceAlongRouteMeters);

        if (reachedStop && nextStop) {
          nextDist = nextStop.distanceAlongRouteMeters;
          const isTerminus = this.processStopArrival(
            bus,
            route,
            nextStop,
            bus.nextStopIndex,
            this.config.simTimeSec
          );

          if (isTerminus) {
            const flipToInbound = bus.direction === 'OUTBOUND';
            bus.direction = flipToInbound ? 'INBOUND' : 'OUTBOUND';
            bus.tripCount = (bus.tripCount ?? 1) + 1;
            bus.tripId = `TRIP_${route.shortName}_${bus.fleetCode.split('-')[1] ?? '01'}_${bus.tripCount}`;
            bus.tripStartSimTimeSec = Math.round(this.config.simTimeSec + 18);
            bus.lastPassedStopIndex = bus.nextStopIndex;
            bus.lastPassedStopName = nextStop.stopName;
            bus.nextStopIndex = flipToInbound
              ? Math.max(0, route.stops.length - 2)
              : route.stops.length > 1
              ? 1
              : 0;
            bus.terminusStopName = flipToInbound
              ? (route.stops[0]?.stopName ?? 'Origin')
              : (route.stops[route.stops.length - 1]?.stopName ?? 'Terminus');
            bus.passengerLoad = Math.round(8 + Math.random() * 10);
            bus.dwellRemainingSec = 18;
            bus.state = 'LAYOVER';
          } else {
            bus.lastPassedStopIndex = bus.nextStopIndex;
            bus.lastPassedStopName = nextStop.stopName;
            bus.nextStopIndex += bus.direction === 'INBOUND' ? -1 : 1;
          }
          bus.nextStopName = route.stops[bus.nextStopIndex]?.stopName ?? bus.terminusStopName;
        }

        if (bus.direction === 'OUTBOUND' && nextDist >= route.totalLengthMeters) {
          nextDist = route.totalLengthMeters;
          bus.direction = 'INBOUND';
          bus.tripCount = (bus.tripCount ?? 1) + 1;
          bus.tripStartSimTimeSec = Math.round(this.config.simTimeSec + 18);
          bus.lastPassedStopIndex = Math.max(0, route.stops.length - 1);
          bus.lastPassedStopName = route.stops[bus.lastPassedStopIndex]?.stopName ?? 'Terminus';
          bus.nextStopIndex = Math.max(0, route.stops.length - 2);
          bus.terminusStopName = route.stops[0]?.stopName ?? 'Origin';
          bus.nextStopName = route.stops[bus.nextStopIndex]?.stopName ?? bus.terminusStopName;
          bus.dwellRemainingSec = 18;
          bus.state = 'LAYOVER';
        } else if (bus.direction === 'INBOUND' && nextDist <= 0) {
          nextDist = 0;
          bus.direction = 'OUTBOUND';
          bus.tripCount = (bus.tripCount ?? 1) + 1;
          bus.tripStartSimTimeSec = Math.round(this.config.simTimeSec + 18);
          bus.lastPassedStopIndex = 0;
          bus.lastPassedStopName = route.stops[0]?.stopName ?? 'Origin';
          bus.nextStopIndex = route.stops.length > 1 ? 1 : 0;
          bus.terminusStopName = route.stops[route.stops.length - 1]?.stopName ?? 'Terminus';
          bus.nextStopName = route.stops[bus.nextStopIndex]?.stopName ?? bus.terminusStopName;
          bus.dwellRemainingSec = 18;
          bus.state = 'LAYOVER';
        }

        bus.distanceAlongRouteMeters = Math.max(0, Math.min(route.totalLengthMeters, nextDist));
        const newEdge = resolveEdgeForDistance(
          this.sumoGraph,
          route.routeId,
          bus.distanceAlongRouteMeters
        );
        if (newEdge) bus.sumoEdgeId = newEdge.edgeId;

        const prevStopDist = route.stops[bus.lastPassedStopIndex]?.distanceAlongRouteMeters ?? 0;
        const upcomingStopDist =
          route.stops[bus.nextStopIndex]?.distanceAlongRouteMeters ?? route.totalLengthMeters;
        const segSpan = Math.max(1, Math.abs(upcomingStopDist - prevStopDist));
        bus.segmentProgressPct = Math.round(
          Math.max(
            0,
            Math.min(100, (Math.abs(bus.distanceAlongRouteMeters - prevStopDist) / segSpan) * 100)
          )
        );

        const geo = positionAlongShape(route.shape, bus.distanceAlongRouteMeters);
        bus.lat = geo.lat;
        bus.lng = geo.lng;
        bus.bearing = bus.direction === 'INBOUND' ? (geo.bearing + 180) % 360 : geo.bearing;
        bus.lastUpdatedSimTimeSec = this.config.simTimeSec;
      }
    }

    // 3. Recompute headways, 1-D physical spacing, bunching exposure, and ML predictions
    this.recomputeHeadwaysAndPredictions(simDt);

    // 4. Sample Time-Space & Bunching trend ring buffers every 5 simulated seconds
    if (this.config.simTimeSec - this.lastHistorySampleSec >= 5) {
      this.sampleHistoryPoint();
    }
  }

  private sampleHistoryPoint(): void {
    this.lastHistorySampleSec = this.config.simTimeSec;
    for (const bus of this.buses) {
      this.timeSpaceHistory.push({
        simTimeSec: Math.round(this.config.simTimeSec),
        busId: bus.busId,
        fleetCode: bus.fleetCode,
        routeId: bus.routeId,
        distanceMeters: Math.round(bus.distanceAlongRouteMeters),
        direction: bus.direction,
        bunchingStatus: bus.bunchingStatus,
        isHolding: bus.state === 'HOLDING',
      });
    }
    const maxPoints = this.buses.length * 72;
    if (this.timeSpaceHistory.length > maxPoints) {
      this.timeSpaceHistory = this.timeSpaceHistory.slice(-maxPoints);
    }

    const kpis = this.computeKPIs();
    this.bunchingTrend.push({
      simTimeSec: Math.round(this.config.simTimeSec),
      bunchedCount: kpis.bunchedPairsCount,
      spacingBunchedCount: kpis.spacingBunchedCount,
      convergingCount: kpis.convergingCount,
      nominalCount: Math.max(
        0,
        kpis.totalBuses - kpis.bunchedPairsCount - kpis.convergingCount
      ),
      activeHolds: kpis.activeHoldsCount,
      headwayCV: kpis.headwayCV,
      avgExcessWaitSec: kpis.avgExcessWaitSec,
      bunchingExposureVehSec: kpis.bunchingExposureVehSec,
    });
    if (this.bunchingTrend.length > 72) {
      this.bunchingTrend.shift();
    }
  }

  private recomputeHeadwaysAndPredictions(simDt = 0): void {
    this.predictor.clearPendingBatch();
    const busesByRoute: Record<string, SimulatedBus[]> = {};
    for (const bus of this.buses) {
      if (!busesByRoute[bus.routeId]) busesByRoute[bus.routeId] = [];
      busesByRoute[bus.routeId].push(bus);
    }

    for (const route of this.routes) {
      const fleet = busesByRoute[route.routeId] ?? [];
      if (fleet.length === 0) continue;

      const totalLen = Math.max(100, route.totalLengthMeters);
      const loopLen = 2 * totalLen;
      fleet.sort(
        (a, b) => this.getLoopProgressMeters(a, totalLen) - this.getLoopProgressMeters(b, totalLen)
      );
      const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);

      for (let i = 0; i < fleet.length; i++) {
        const current = fleet[i];
        const lead = fleet[(i + 1) % fleet.length];
        const trail = fleet[(i - 1 + fleet.length) % fleet.length];

        let fwdDist =
          this.getLoopProgressMeters(lead, totalLen) - this.getLoopProgressMeters(current, totalLen);
        if (fwdDist <= 0) fwdDist += loopLen;
        let bwdDist =
          this.getLoopProgressMeters(current, totalLen) - this.getLoopProgressMeters(trail, totalLen);
        if (bwdDist <= 0) bwdDist += loopLen;

        current.physicalSpacingMeters = Math.round(fwdDist);
        current.isSpacingBunched = fwdDist < 300;
        current.forwardHeadwaySec = Math.round(fwdDist / baseSpeedMps);
        current.backwardHeadwaySec = Math.round(bwdDist / baseSpeedMps);

        const ratio = current.forwardHeadwaySec / Math.max(60, route.scheduledHeadwaySec);
        let status: BunchingStatus = 'NOMINAL';
        if (ratio < 0.42 || current.isSpacingBunched) {
          status = 'BUNCHED';
        } else if (ratio < 0.72) {
          status = 'CONVERGING';
        }
        current.bunchingStatus = status;

        if (simDt > 0 && status === 'BUNCHED') {
          this.routeBunchingExposure[route.routeId] =
            (this.routeBunchingExposure[route.routeId] ?? 0) + simDt;
        }

        current.predictions = this.predictor.predictForBus(
          current,
          route,
          lead,
          this.config.demandRegime,
          this.config.simTimeSec,
          this.config.maxHoldSec,
          this.config.simClockBaseSec
        );
      }
    }
  }

  private computeRoutePerformance(): RoutePerformanceMetric[] {
    return this.routes.map((route) => {
      const fleet = this.buses.filter((b) => b.routeId === route.routeId);
      const headways = fleet.map((b) => b.forwardHeadwaySec);
      const meanH =
        headways.reduce((s, h) => s + h, 0) / Math.max(1, headways.length);
      const varianceH =
        headways.reduce((s, h) => s + Math.pow(h - meanH, 2), 0) /
        Math.max(1, headways.length);
      const stdH = Math.sqrt(varianceH);
      const headwayCV = meanH > 0 ? Number(((stdH / meanH) * 100).toFixed(1)) : 0;
      const excessWaitSec = meanH > 0 ? Math.round(varianceH / (2 * meanH)) : 0;

      const bunchedCount = fleet.filter((b) => b.bunchingStatus === 'BUNCHED').length;
      const spacingBunchedCount = fleet.filter((b) => b.isSpacingBunched).length;
      const convergingCount = fleet.filter((b) => b.bunchingStatus === 'CONVERGING').length;
      const nominalCount = fleet.filter((b) => b.bunchingStatus === 'NOMINAL').length;
      const holdingCount = fleet.filter((b) => b.state === 'HOLDING').length;

      const avgSpeedKmh = Number(
        (
          fleet.reduce((s, b) => s + b.speedKmh, 0) / Math.max(1, fleet.length)
        ).toFixed(1)
      );
      const avgLoadPct = Math.round(
        fleet.reduce((s, b) => s + (b.passengerLoad / Math.max(1, b.capacity)) * 100, 0) /
          Math.max(1, fleet.length)
      );
      const onTimePct = Math.round((nominalCount / Math.max(1, fleet.length)) * 100);
      const totalWaitingPax = route.stops.reduce((s, st) => s + st.waitingPassengers, 0);
      const totalHoldAppliedSec = fleet.reduce((s, b) => s + b.totalHoldAppliedSec, 0);
      const avgQFactor = Number(
        (
          route.stops.reduce((s, st) => s + st.qFactor, 0) / Math.max(1, route.stops.length)
        ).toFixed(3)
      );

      return {
        routeId: route.routeId,
        shortName: route.shortName,
        longName: route.longName,
        color: route.color,
        activeBuses: fleet.length,
        bunchedCount,
        spacingBunchedCount,
        convergingCount,
        nominalCount,
        holdingCount,
        scheduledHeadwaySec: route.scheduledHeadwaySec,
        avgForwardHeadwaySec: Math.round(meanH),
        headwayCV,
        avgSpeedKmh,
        excessWaitSec,
        onTimePct,
        avgLoadPct,
        totalWaitingPax,
        bunchingExposureVehSec: Math.round(this.routeBunchingExposure[route.routeId] ?? 0),
        totalHoldAppliedSec: Math.round(totalHoldAppliedSec),
        avgQFactor,
      };
    });
  }

  private computeAvgStopQFactor(): number {
    let sum = 0;
    let count = 0;
    for (const r of this.routes) {
      for (const s of r.stops) {
        sum += s.qFactor;
        count += 1;
      }
    }
    return count > 0 ? Number((sum / count).toFixed(3)) : 0.08;
  }

  private computeKPIs(): NetworkKPIs {
    // Normalize forward headways by each route's scheduled headway so mixing 450s & 900s lines never inflates CV
    const normHeadways = this.buses.map(
      (b) => b.forwardHeadwaySec / Math.max(60, b.scheduledHeadwaySec)
    );
    const meanNorm =
      normHeadways.reduce((s, h) => s + h, 0) / Math.max(1, normHeadways.length);
    const varNorm =
      normHeadways.reduce((s, h) => s + Math.pow(h - meanNorm, 2), 0) /
      Math.max(1, normHeadways.length);
    const stdNorm = Math.sqrt(varNorm);
    const headwayCV = meanNorm > 0 ? Number(((stdNorm / meanNorm) * 100).toFixed(1)) : 0;

    // Bus-weighted network mean of per-route Buskit Excess Wait: Var(H_r) / (2 * Mean(H_r))
    const routeMetrics = this.computeRoutePerformance();
    let totalExcessWaitWeighted = 0;
    let totalBusesWeighted = 0;
    for (const rm of routeMetrics) {
      totalExcessWaitWeighted += rm.excessWaitSec * rm.activeBuses;
      totalBusesWeighted += rm.activeBuses;
    }
    const avgExcessWaitSec =
      totalBusesWeighted > 0 ? Math.round(totalExcessWaitWeighted / totalBusesWeighted) : 0;

    const bunchedPairsCount = this.buses.filter(
      (b) => b.bunchingStatus === 'BUNCHED'
    ).length;
    const spacingBunchedCount = this.buses.filter((b) => b.isSpacingBunched).length;
    const convergingCount = this.buses.filter(
      (b) => b.bunchingStatus === 'CONVERGING'
    ).length;
    const activeHoldsCount = this.buses.filter(
      (b) => b.state === 'HOLDING'
    ).length;

    const nominalCount = this.buses.filter(
      (b) => b.bunchingStatus === 'NOMINAL'
    ).length;
    const onTimePct = Math.round(
      (nominalCount / Math.max(1, this.buses.length)) * 100
    );

    const totalWaitingPassengers = this.routes.reduce(
      (sum, r) =>
        sum + r.stops.reduce((sSum, st) => sSum + st.waitingPassengers, 0),
      0
    );

    const bunchingExposureVehSec = Math.round(
      Object.values(this.routeBunchingExposure).reduce((a, b) => a + b, 0)
    );
    const totalHoldPenaltySec = Math.round(
      this.buses.reduce((s, b) => s + b.totalHoldAppliedSec, 0)
    );
    const avgStopQFactor = this.computeAvgStopQFactor();
    const mlDiag = this.predictor.getDiagnostics(avgStopQFactor, 0);

    return {
      totalBuses: this.buses.length,
      activeRoutes: this.routes.length,
      bunchedPairsCount,
      spacingBunchedCount,
      convergingCount,
      activeHoldsCount,
      headwayCV,
      avgExcessWaitSec,
      onTimePct,
      mlNextStopMaeSec: mlDiag.nextStopMaeSec,
      mlTerminusMaeSec: mlDiag.terminusMaeSec,
      totalWaitingPassengers,
      bunchingExposureVehSec,
      totalHoldPenaltySec,
      avgStopQFactor,
    };
  }

  public getRunSummaryForPersistence() {
    const kpis = this.computeKPIs();
    return {
      simClockBaseSec: this.config.simClockBaseSec,
      elapsedSimSec: Math.round(this.config.simTimeSec),
      scenario: this.config.trafficScenario,
      demandRegime: this.config.demandRegime,
      trafficIntensity: this.config.trafficIntensity,
      totalBuses: kpis.totalBuses,
      bunchedCount: kpis.bunchedPairsCount,
      headwayCv: kpis.headwayCV,
      avgExcessWaitSec: kpis.avgExcessWaitSec,
      onTimePct: kpis.onTimePct,
    };
  }

  public getSnapshot(): SimulationSnapshot {
    const avgQ = this.computeAvgStopQFactor();
    const liveSource = this.config.sourceMode === 'EXTERNAL_TRACI';
    const snapshotBuses = this.buses;
    const liveRouteIds = new Set(snapshotBuses.map((bus) => bus.routeId));
    const snapshotRoutes = this.routes;
    const snapshotKpis = this.computeKPIs();
    const snapshotRoutePerformance = this.computeRoutePerformance().filter((route) => liveSource
      ? liveRouteIds.has(route.routeId)
      : true);

    return {
      config: { ...this.config },
      routes: snapshotRoutes,
      buses: snapshotBuses,
      kpis: {
        ...snapshotKpis,
        totalBuses: snapshotBuses.length,
      },
      routePerformance: snapshotRoutePerformance,
      bunchingTrend: [...this.bunchingTrend],
      holdingEvents: this.holdingEvents,
      timeSpaceHistory: this.timeSpaceHistory.filter((point) => liveSource
        ? snapshotBuses.some((bus) => bus.fleetCode === point.fleetCode)
        : true),
      traciStatus: { ...this.traciStatus },
      mlDiagnostics: this.predictor.getDiagnostics(avgQ, 0),
    };
  }
}
