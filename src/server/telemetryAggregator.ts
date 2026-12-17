import type {
  BusDirection,
  BusOperationalState,
  BunchingStatus,
  DemandRegime,
  HoldingEvent,
  HoldingPolicy,
  LatLngPoint,
  NetworkKPIs,
  RoutePerformanceMetric,
  SimConfig,
  SimSourceMode,
  SimTelemetrySource,
  SimulatedBus,
  SimulationSnapshot,
  StopHeadwaySample,
  SumoSignalState,
  TimeSpacePoint,
  TrafficScenario,
  TransitRoute,
  TransitStop,
  TraciBridgeStatus,
  TraciOutgoingCommand,
} from '../shared/types.ts';
import { TransitMLPredictor } from './mlPredictor.ts';
import {
  enrichShapeDistances,
  projectStopsSequentiallyOntoShape,
} from './gtfsData.ts';

const DEMAND_RATES: Record<DemandRegime, number> = {
  OFF_PEAK: 0.65,
  MIDDAY: 1.0,
  MORNING_PEAK: 1.5,
  EVENING_SURGE: 1.75,
};

function geometryAuthority(value?: string): 'PRELOADED_UNVERIFIED' | 'SUMO_LANE_GEOMETRY' {
  if (!value) return 'PRELOADED_UNVERIFIED';
  if (value !== 'PRELOADED_UNVERIFIED' && value !== 'SUMO_LANE_GEOMETRY') {
    throw new Error(`Unsupported route geometry authority: ${value}`);
  }
  return value;
}

export class TelemetryAggregator {
  private routes: TransitRoute[] = [];
  private buses: SimulatedBus[] = [];
  private predictor: TransitMLPredictor;
  private config: SimConfig;
  private holdingEvents: HoldingEvent[] = [];
  private timeSpaceHistory: TimeSpacePoint[] = [];
  private bunchingTrend: Array<{
    simTimeSec: number;
    bunchedCount: number;
    spacingBunchedCount: number;
    convergingCount: number;
    nominalCount: number;
    activeHolds: number;
    headwayCV: number;
    avgExcessWaitSec: number;
    bunchingExposureVehSec: number;
  }> = [];
  private lastHistorySampleSec = -10;
  private lastTraciStep: number | null = null;
  private previousDistanceByBus = new Map<string, number>();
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

  public loadCanonicalManifest(manifest: {
    routes: Array<{
      routeId: string;
      shortName: string;
      longName: string;
      sumoRouteId: string;
      sumoEdges: string[];
      active: boolean;
      outboundShape?: LatLngPoint[];
      inboundShape?: LatLngPoint[];
      outboundGeometryAuthority?: string;
      inboundGeometryAuthority?: string;
      stopsGeometryAuthority?: string;
      stops?: Array<{
        stopId: string;
        name: string;
        sequence: number;
        direction?: 'OUTBOUND' | 'INBOUND';
        lat?: number;
        lng?: number;
        distanceAlongRouteMeters?: number;
        scheduledArrivalTimeSec?: number | null;
        scheduledDepartureTimeSec?: number | null;
        sumoBusStopId?: string;
        sumoLaneId?: string;
        startPosM?: number;
        endPosM?: number;
        geometryAuthority?: string;
        isControlPoint?: boolean;
        arrivalRatePaxPerMin?: number;
      }>;
    }>;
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
    this.routes = manifest.routes.map((route) => {
      const outboundGeometry = enrichShapeDistances(route.outboundShape ?? []);
      const inboundGeometry = enrichShapeDistances(route.inboundShape ?? []);
      const rawStops = route.stops ?? [];
      const hasDirectionalStops = rawStops.some((stop) => stop.direction === 'OUTBOUND' || stop.direction === 'INBOUND');
      const buildDirectionalStops = (
        direction: BusDirection,
        shape: LatLngPoint[]
      ): TransitStop[] => {
        const directionRows = hasDirectionalStops
          ? rawStops
              .filter((stop) => stop.direction === direction)
              .sort((a, b) => a.sequence - b.sequence)
          : direction === 'INBOUND'
            ? [...rawStops].sort((a, b) => b.sequence - a.sequence)
            : [...rawStops].sort((a, b) => a.sequence - b.sequence);
        const projectedDistances = projectStopsSequentiallyOntoShape(
          shape,
          directionRows.map((stop) => ({
            lat: stop.lat ?? 0,
            lng: stop.lng ?? 0,
          }))
        );
        return directionRows.map((stop, index) => ({
          stopId: stop.stopId,
          stopName: stop.name,
          direction,
          lat: stop.lat ?? 0,
          lng: stop.lng ?? 0,
          sequence: hasDirectionalStops ? stop.sequence : index + 1,
          distanceAlongRouteMeters:
            typeof stop.distanceAlongRouteMeters === 'number' &&
            Number.isFinite(stop.distanceAlongRouteMeters)
              ? stop.distanceAlongRouteMeters
              : projectedDistances[index] ?? 0,
          scheduledArrivalTimeSec: stop.scheduledArrivalTimeSec ?? null,
          scheduledDepartureTimeSec: stop.scheduledDepartureTimeSec ?? null,
          sumoBusStopId: stop.sumoBusStopId,
          sumoLaneId: stop.sumoLaneId,
          sumoStartPosM: stop.startPosM,
          sumoEndPosM: stop.endPosM,
          isControlPoint: stop.isControlPoint ?? false,
          arrivalRatePaxPerMin: stop.arrivalRatePaxPerMin ?? 1.0,
          waitingPassengers: 0,
          lastDepartureSimTimeSec: 0,
          qFactor: 0.1,
          avgDwellSec: 12,
          expectedWaitSec: 225,
          maxWaitSec: 450,
          recentHeadways: [],
        }));
      };
      const outboundStops = buildDirectionalStops('OUTBOUND', outboundGeometry.shape);
      const inboundStops = buildDirectionalStops('INBOUND', inboundGeometry.shape);
      const outboundShape = outboundGeometry.shape;
      const inboundShape = inboundGeometry.shape;

      return {
        routeId: route.routeId,
        shortName: route.shortName,
        longName: route.longName,
        color: this.getRouteColor(route.shortName),
        textColor: '#FFFFFF',
        scheduledHeadwaySec: 450,
        totalLengthMeters: outboundGeometry.totalLengthMeters || inboundGeometry.totalLengthMeters,
        baseSpeedKmh: 24,
        stops: [...outboundStops, ...inboundStops],
        shape: outboundShape,
        outboundShape,
        inboundShape,
        outboundGeometryAuthority: geometryAuthority(route.outboundGeometryAuthority),
        inboundGeometryAuthority: geometryAuthority(route.inboundGeometryAuthority),
        stopsGeometryAuthority: geometryAuthority(route.stopsGeometryAuthority),
        linkSpeedsMps: [],
      };
    });

    const departures = manifest.fleet
      .map((assignment) => assignment.departureSec)
      .filter((departureSec) => Number.isFinite(departureSec));
    if (departures.length > 0) {
      this.config.simClockBaseSec = Math.min(...departures);
    }
    this.initializeFleetFromManifest(manifest.fleet);
    this.config.gtfsSourceName = `Spring canonical manifest (${this.routes.length} routes)`;
    this.enqueueTraciCommand(this.getTraciSyncConfigPacket());
  }

  private getStopsForDirection(route: TransitRoute, direction: BusDirection): TransitStop[] {
    const directionalStops = route.stops
      .filter((stop) => stop.direction === direction)
      .sort((a, b) => a.sequence - b.sequence);
    if (directionalStops.length > 0) return directionalStops;
    return route.stops.filter((stop) => !stop.direction).sort((a, b) =>
      direction === 'INBOUND' ? b.sequence - a.sequence : a.sequence - b.sequence
    );
  }

  private getRouteColor(shortName: string): string {
    const colors: Record<string, string> = {
      L05: '#0EA5E9',
      L07: '#2563EB',
      L11: '#7C3AED',
      L19: '#DB2777',
      L38: '#EA580C',
    };
    return colors[shortName] ?? '#6366F1';
  }

  private calculateShapeLength(shape: LatLngPoint[]): number {
    if (shape.length < 2) return 0;
    let len = 0;
    for (let i = 1; i < shape.length; i++) {
      const R = 6371000;
      const toRad = (deg: number) => (deg * Math.PI) / 180;
      const dLat = toRad(shape[i].lat - shape[i - 1].lat);
      const dLng = toRad(shape[i].lng - shape[i - 1].lng);
      const sinLat = Math.sin(dLat / 2);
      const sinLng = Math.sin(dLng / 2);
      const h = sinLat * sinLat + Math.cos(toRad(shape[i - 1].lat)) * Math.cos(toRad(shape[i].lat)) * sinLng * sinLng;
      len += 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    }
    return len;
  }

  private initializeFleetFromManifest(fleet: Array<{
    busId: string;
    fleetCode: string;
    sumoVehicleId: string;
    routeId: string;
    routeShortName: string;
    capacity: number;
    departureSec: number;
    direction?: 'OUTBOUND' | 'INBOUND';
    tripId?: string;
  }>): void {
    this.buses = [];
    for (const assignment of fleet) {
      const route = this.routes.find((r) => r.routeId === assignment.routeId);
      if (!route) continue;

      const direction = assignment.direction === 'INBOUND' ? 'INBOUND' : 'OUTBOUND';
      const shape = (direction === 'INBOUND' ? route.inboundShape : route.outboundShape) ?? [];
      const totalLen = this.calculateShapeLength(shape);
      const directionStops = this.getStopsForDirection(route, direction);
      const firstStop = directionStops[0];
      const lastStop = directionStops[directionStops.length - 1];
      const scheduleOffsetSec =
        firstStop?.scheduledDepartureTimeSec != null
          ? assignment.departureSec - firstStop.scheduledDepartureTimeSec
          : 0;
      const position = this.positionAlongShape(shape, 0);
      const relativeDepartureSec = assignment.departureSec - this.config.simClockBaseSec;

      this.buses.push({
        busId: assignment.busId,
        fleetCode: assignment.fleetCode,
        routeId: route.routeId,
        routeShortName: route.shortName,
        routeColor: route.color,
        tripId: assignment.tripId ?? `TRIP_${assignment.sumoVehicleId}`,
        tripStartSimTimeSec: relativeDepartureSec,
        scheduleOffsetSec,
        direction,
        tripCount: 1,
        geoReliable: false,
        lat: position.lat,
        lng: position.lng,
        bearing: position.bearing,
        distanceAlongRouteMeters: 0,
        speedKmh: 0,
        passengerLoad: 0,
        capacity: assignment.capacity,
        lastPassedStopIndex: -1,
        lastPassedStopName: 'Origin',
        nextStopIndex: 0,
        nextStopName: firstStop?.stopName ?? 'Terminus',
        segmentProgressPct: 0,
        terminusStopName: lastStop?.stopName ?? 'Terminus',
        state: relativeDepartureSec > 0 ? 'LAYOVER' : 'RUNNING',
        dwellRemainingSec: 0,
        activeHoldRemainingSec: 0,
        totalHoldAppliedSec: 0,
        forwardHeadwaySec: route.scheduledHeadwaySec,
        backwardHeadwaySec: route.scheduledHeadwaySec,
        scheduledHeadwaySec: route.scheduledHeadwaySec,
        physicalSpacingMeters: totalLen,
        isSpacingBunched: false,
        bunchingStatus: 'NOMINAL',
        congestionIndex: 1,
        stopPassages: [],
        activeStopId: null,
        predictions: this.emptyPredictions(),
        sumoEdgeId: 'PILOT_EDGE',
        sumoLaneIndex: 0,
        sumoSignalState: 'FREE',
        telemetrySource: 'SUMO_GRAPH',
        lastUpdatedSimTimeSec: 0,
      });
    }
    this.recomputeDerivedMetrics();
  }

  private emptyPredictions() {
    return {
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
      controlReason: 'Waiting for ML predictions',
      modelConfidence: null,
      stopQImpactSec: 4,
      linkSpeedKmh: 24,
      topFeatures: [],
      upcomingStops: [],
    };
  }

  private positionAlongShape(shape: LatLngPoint[], distanceMeters: number): { lat: number; lng: number; bearing: number } {
    if (shape.length === 0) {
      return { lat: 33.5731, lng: -7.5898, bearing: 0 };
    }
    if (shape.length === 1) {
      return { lat: shape[0].lat, lng: shape[0].lng, bearing: 0 };
    }
    
    // Find segment
    let cumulative = 0;
    for (let i = 1; i < shape.length; i++) {
      const R = 6371000;
      const toRad = (deg: number) => (deg * Math.PI) / 180;
      const dLat = toRad(shape[i].lat - shape[i - 1].lat);
      const dLng = toRad(shape[i].lng - shape[i - 1].lng);
      const sinLat = Math.sin(dLat / 2);
      const sinLng = Math.sin(dLng / 2);
      const h = sinLat * sinLat + Math.cos(toRad(shape[i - 1].lat)) * Math.cos(toRad(shape[i].lat)) * sinLng * sinLng;
      const segLen = 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
      
      if (cumulative + segLen >= distanceMeters) {
        const t = (distanceMeters - cumulative) / segLen;
        const lat = shape[i - 1].lat + (shape[i].lat - shape[i - 1].lat) * t;
        const lng = shape[i - 1].lng + (shape[i].lng - shape[i - 1].lng) * t;
        const bearing = this.computeBearing(shape[i - 1], shape[i]);
        return { lat, lng, bearing };
      }
      cumulative += segLen;
    }
    const last = shape[shape.length - 1];
    const prev = shape[shape.length - 2];
    return { lat: last.lat, lng: last.lng, bearing: this.computeBearing(prev, last) };
  }

  private computeBearing(from: LatLngPoint, to: LatLngPoint): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const toDeg = (rad: number) => (rad * 180) / Math.PI;
    const lat1 = toRad(from.lat);
    const lat2 = toRad(to.lat);
    const dLng = toRad(to.lng - from.lng);
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  public reset(): void {
    this.traciStatus.resetStatus = 'RESETTING';
    this.traciStatus.lastCommandAck = 'Reloading SUMO network and fleet';
    this.config.simTimeSec = 0;
    this.lastTraciStep = null;
    this.holdingEvents = [];
    this.timeSpaceHistory = [];
    this.bunchingTrend = [];
    this.lastHistorySampleSec = -10;
    this.predictor = new TransitMLPredictor();
    this.initializeFleetFromManifest(
      this.buses.map(b => ({
        busId: b.busId,
        fleetCode: b.fleetCode,
        sumoVehicleId: b.busId,
        routeId: b.routeId,
        routeShortName: b.routeShortName,
        capacity: b.capacity,
        departureSec: 0,
        direction: b.direction,
      }))
    );
    this.enqueueTraciCommand({ type: 'traci:reset' });
    this.enqueueTraciCommand(this.getTraciSyncConfigPacket());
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

  public setVehicleSpeedCap(speedCapKmh: number): void {
    this.config.vehicleSpeedCapKmh = Math.max(5, Math.min(60, Math.round(speedCapKmh)));
    this.enqueueTraciCommand({
      type: 'traci:vehicleSpeedCap',
      speedCapKmh: this.config.vehicleSpeedCapKmh,
    });
    if (this.traciStatus.connected) {
      this.traciStatus.lastCommandAck = `Vehicle speed cap set to ${this.config.vehicleSpeedCapKmh} km/h`;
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

  public setSourceMode(mode: SimSourceMode, fromUser = true): void {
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
    return this.config.sourceMode === 'EXTERNAL_TRACI';
  }

  public updateTraciStatus(partial: Partial<TraciBridgeStatus>): void {
    this.traciStatus = { ...this.traciStatus, ...partial };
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
      activeStopId?: string | null;
      boardingPax?: number;
      waitingPax?: number;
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

    // Update route geometry if provided (georeferenced)
    if (Array.isArray(payload.routeGeometry)) {
      for (const geometry of payload.routeGeometry) {
        if (!geometry.geoReliable || !Array.isArray(geometry.shape) || geometry.shape.length < 2) continue;
        const route = this.routes.find((r) => 
          r.routeId === geometry.routeId || 
          r.shortName === geometry.routeId.replace(/^R_/, '').replace(/_OUTBOUND$|_INBOUND$/, '')
        );
        if (!route) continue;
        
        const directionMatch = /_(OUTBOUND|INBOUND)$/i.exec(geometry.routeId);
        if (!directionMatch) continue;
        const direction = directionMatch[1].toUpperCase();
        
        if (direction === 'INBOUND') {
          route.inboundShape = geometry.shape;
          route.inboundGeometryAuthority = 'SUMO_LANE_GEOMETRY';
        } else {
          route.outboundShape = geometry.shape;
          route.shape = geometry.shape;
          route.totalLengthMeters = this.calculateShapeLength(geometry.shape);
          route.outboundGeometryAuthority = 'SUMO_LANE_GEOMETRY';
        }
      }
    }

    if (!Array.isArray(payload.vehicles) || payload.vehicles.length === 0) return;

    this.traciStatus.mappedVehicles = payload.vehicles.length;

    if (this.config.sourceMode !== 'EXTERNAL_TRACI') return;

    this.config.simTimeSec += simDt;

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

      const route = this.routes.find((r) => r.routeId === target.routeId);
      if (!route) continue;

      target.telemetrySource = 'EXTERNAL_TRACI';
      target.speedKmh = Number(Math.max(0, v.speedKmh).toFixed(1));
      if (typeof v.laneIndex === 'number') {
        target.sumoLaneIndex = v.laneIndex;
      }

      if (target.activeHoldRemainingSec > 0) {
        target.activeHoldRemainingSec = Math.max(0, target.activeHoldRemainingSec - simDt);
      }

      // Update position from TraCI
      const validGeoPoint =
        v.geoReliable === true &&
        typeof v.lat === 'number' &&
        typeof v.lng === 'number' &&
        Number.isFinite(v.lat) &&
        Number.isFinite(v.lng) &&
        v.lat >= 20 && v.lat <= 40 &&
        v.lng >= -12 && v.lng <= -3;
      target.geoReliable = validGeoPoint;

      if (validGeoPoint && typeof v.lat === 'number' && typeof v.lng === 'number') {
        target.lat = v.lat;
        target.lng = v.lng;
        target.bearing = typeof v.bearing === 'number' ? v.bearing : target.bearing;
      }

      if (typeof v.distanceMeters === 'number') {
        target.distanceAlongRouteMeters = v.distanceMeters;
      }
      if (typeof v.roadId === 'string') target.sumoEdgeId = v.roadId;

      // Update stop index based on distance along route
      this.updateStopIndices(target, route, simDt);
      this.updateStopEvent(
        target,
        route,
        v.activeStopId ?? null,
        Boolean(v.isStopped),
        v.boardingPax ?? 0,
        typeof v.waitingPax === 'number' ? v.waitingPax : 0
      );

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

    this.recomputeDerivedMetrics(simDt);
    if (this.config.simTimeSec - this.lastHistorySampleSec >= 5) {
      this.sampleHistoryPoint();
    }
  }

  private updateStopIndices(bus: SimulatedBus, route: TransitRoute, frameDt = 1): void {
    const dist = bus.distanceAlongRouteMeters;
    const totalLen = route.totalLengthMeters;
    const stops = this.getStopsForDirection(route, bus.direction);
    if (stops.length === 0) {
      this.previousDistanceByBus.set(bus.busId, dist);
      bus.nextStopIndex = 0;
      bus.nextStopName = 'Stop data unavailable';
      bus.lastPassedStopIndex = -1;
      bus.lastPassedStopName = 'Origin';
      bus.segmentProgressPct = 0;
      return;
    }

    const previousDist = this.previousDistanceByBus.get(bus.busId);
    this.previousDistanceByBus.set(bus.busId, dist);

    if (previousDist !== undefined) {
      const segmentStart = Math.min(previousDist, dist);
      const segmentEnd = Math.max(previousDist, dist);

      for (const stop of stops) {
        const stopDist = stop.distanceAlongRouteMeters;
        if (stopDist < segmentStart - 20 || stopDist > segmentEnd + 20) continue;
        if (bus.stopPassages.some((passage) => passage.stopId === stop.stopId)) continue;

        const scheduledSimTimeSec = stop.scheduledArrivalTimeSec == null
          ? null
          : stop.scheduledArrivalTimeSec +
            (bus.scheduleOffsetSec ?? 0);
        const span = segmentEnd - segmentStart;
        const crossingRatio = span > 0
          ? Math.max(0, Math.min(1, (stopDist - segmentStart) / span))
          : 1;
        const actualSimTimeSec = Math.round(
          this.config.simTimeSec - frameDt * (1 - crossingRatio)
        );

        bus.stopPassages.push({
          stopId: stop.stopId,
          stopName: stop.stopName,
          sequence: stop.sequence,
          actualSimTimeSec,
          departureSimTimeSec: null,
          scheduledSimTimeSec,
          delaySec: scheduledSimTimeSec == null
            ? null
            : actualSimTimeSec - scheduledSimTimeSec,
          boardingPax: 0,
        });
      }

      if (bus.stopPassages.length > 35) {
        bus.stopPassages.splice(0, bus.stopPassages.length - 35);
      }
    }

    let nextIdx = stops.findIndex((stop) => stop.distanceAlongRouteMeters > dist - 20);
    if (nextIdx < 0) nextIdx = stops.length - 1;
    bus.nextStopIndex = nextIdx;
    bus.nextStopName = stops[nextIdx]?.stopName ?? 'Terminus';
    bus.lastPassedStopIndex = Math.max(-1, nextIdx - 1);
    bus.lastPassedStopName =
      bus.lastPassedStopIndex >= 0 ? stops[bus.lastPassedStopIndex].stopName : 'Origin';

    const prevD =
      bus.lastPassedStopIndex >= 0
        ? stops[bus.lastPassedStopIndex].distanceAlongRouteMeters
        : 0;
    const nextD = stops[bus.nextStopIndex]?.distanceAlongRouteMeters ?? totalLen;
    bus.segmentProgressPct = Math.round(
      Math.max(0, Math.min(100, ((dist - prevD) / Math.max(1, nextD - prevD)) * 100))
    );
  }

  private updateStopEvent(
    bus: SimulatedBus,
    route: TransitRoute,
    activeSumoStopId: string | null,
    isStopped: boolean,
    boardingPax: number,
    waitingPax: number
  ): void {
    const stops = this.getStopsForDirection(route, bus.direction);
    const activeStop = activeSumoStopId
      ? stops.find((stop) => stop.sumoBusStopId === activeSumoStopId)
      : undefined;
    const activeStopIsObserved = Boolean(activeStop && isStopped);

    if (
      bus.activeStopId &&
      (!activeStopIsObserved || activeStop?.stopId !== bus.activeStopId)
    ) {
      const previousPassage = [...bus.stopPassages]
        .reverse()
        .find((passage) => passage.stopId === bus.activeStopId && passage.departureSimTimeSec === null);
      if (previousPassage) {
        previousPassage.departureSimTimeSec = this.config.simTimeSec;
      }
      bus.activeStopId = null;
    }

    if (!activeStopIsObserved || !activeStop) {
      return;
    }

    activeStop.waitingPassengers = Math.max(0, Math.round(waitingPax));

    if (bus.activeStopId === activeStop.stopId) {
      const existingPassage = bus.stopPassages.find((passage) => passage.stopId === activeStop.stopId);
      if (existingPassage && boardingPax > 0) {
        existingPassage.boardingPax = Math.max(existingPassage.boardingPax, Math.round(boardingPax));
      }
      return;
    }

    const actualSimTimeSec = this.config.simTimeSec;
    const scheduledSimTimeSec =
      activeStop.scheduledArrivalTimeSec == null
        ? null
        : activeStop.scheduledArrivalTimeSec +
          (bus.scheduleOffsetSec ?? 0);
    const existingPassage = bus.stopPassages.find((passage) => passage.stopId === activeStop.stopId);
    if (existingPassage) {
      if (existingPassage.scheduledSimTimeSec == null && scheduledSimTimeSec != null) {
        existingPassage.scheduledSimTimeSec = scheduledSimTimeSec;
        existingPassage.delaySec = existingPassage.actualSimTimeSec - scheduledSimTimeSec;
      }
      existingPassage.boardingPax = Math.max(existingPassage.boardingPax, Math.round(boardingPax));
    } else {
      bus.stopPassages.push({
        stopId: activeStop.stopId,
        stopName: activeStop.stopName,
        sequence: activeStop.sequence,
        actualSimTimeSec,
        departureSimTimeSec: null,
        scheduledSimTimeSec,
        delaySec:
          scheduledSimTimeSec === null ? null : actualSimTimeSec - scheduledSimTimeSec,
        boardingPax: Math.max(0, Math.round(boardingPax)),
      });
    }
    if (bus.stopPassages.length > 35) bus.stopPassages.shift();
    bus.activeStopId = activeStop.stopId;
    this.predictor.recordStopArrival(bus, activeStop.stopId, actualSimTimeSec);
  }

  private recomputeDerivedMetrics(simDt = 1.0): void {
    // Group buses by route
    const busesByRoute: Record<string, SimulatedBus[]> = {};
    for (const bus of this.buses) {
      if (!busesByRoute[bus.routeId]) busesByRoute[bus.routeId] = [];
      busesByRoute[bus.routeId].push(bus);
    }

    // Compute headways and bunching PER DIRECTION
    for (const route of this.routes) {
      for (const direction of ['OUTBOUND', 'INBOUND'] as BusDirection[]) {
        const fleet = (busesByRoute[route.routeId] ?? []).filter(b => b.direction === direction);
        if (fleet.length < 2) continue;

        const totalLen = route.totalLengthMeters || 10000;
        fleet.sort((a, b) => a.distanceAlongRouteMeters - b.distanceAlongRouteMeters);

        // Compute headways for each bus to the one ahead
        for (let i = 0; i < fleet.length; i++) {
          const curr = fleet[i];
          const lead = fleet[(i + 1) % fleet.length];
          
          const currDist = curr.distanceAlongRouteMeters;
          const leadDist = lead.distanceAlongRouteMeters;
          
          let gapM = leadDist - currDist;
          const loopLen = 2 * totalLen;
          if (gapM <= 0) gapM += loopLen;
          
          const leadSpeedMps = Math.max(0.1, lead.speedKmh / 3.6);
          const currSpeedMps = Math.max(0.1, curr.speedKmh / 3.6);
          const headwaySec = leadSpeedMps > 0 ? gapM / leadSpeedMps : route.scheduledHeadwaySec;

          curr.forwardHeadwaySec = Math.round(headwaySec);
          curr.backwardHeadwaySec = curr.forwardHeadwaySec;
          curr.physicalSpacingMeters = Math.round(gapM);
          curr.isSpacingBunched = gapM < 300;
          
          if (gapM < 300) {
            curr.bunchingStatus = 'BUNCHED';
          } else if (gapM < 500) {
            curr.bunchingStatus = 'CONVERGING';
          } else {
            curr.bunchingStatus = 'NOMINAL';
          }
        }
      }
    }

    // Call FastAPI for ML predictions
    void this.predictor.updatePredictions(this.buses, this.routes, this.config);
  }

  private sampleHistoryPoint(): void {
    this.lastHistorySampleSec = this.config.simTimeSec;
    
    const bunchedCount = this.buses.filter(b => b.bunchingStatus === 'BUNCHED').length;
    const spacingBunchedCount = this.buses.filter(b => b.isSpacingBunched).length;
    const convergingCount = this.buses.filter(b => b.bunchingStatus === 'CONVERGING').length;
    const nominalCount = this.buses.filter(b => b.bunchingStatus === 'NOMINAL').length;
    const activeHolds = this.buses.filter(b => b.state === 'HOLDING').length;
    
    const headways = this.buses.map(b => b.forwardHeadwaySec).filter(h => h > 0);
    const headwayCV = headways.length > 1 
      ? (Math.sqrt(headways.reduce((a, b) => a + Math.pow(b - headways.reduce((x, y) => x + y, 0) / headways.length, 2), 0) / headways.length) / (headways.reduce((a, b) => a + b, 0) / headways.length)) * 100
      : 0;
    
    this.bunchingTrend.push({
      simTimeSec: Math.round(this.config.simTimeSec),
      bunchedCount,
      spacingBunchedCount,
      convergingCount,
      nominalCount,
      activeHolds,
      headwayCV: Math.round(headwayCV * 10) / 10,
      avgExcessWaitSec: 0,
      bunchingExposureVehSec: 0,
    });
    if (this.bunchingTrend.length > 200) this.bunchingTrend.shift();

    this.timeSpaceHistory.push({
      simTimeSec: Math.round(this.config.simTimeSec),
      busId: '',
      fleetCode: '',
      routeId: '',
      distanceMeters: 0,
      bunchingStatus: 'NOMINAL',
      isHolding: false,
    });
    if (this.timeSpaceHistory.length > 500) this.timeSpaceHistory.shift();
  }

  public getSnapshot(): SimulationSnapshot {
    const totalBuses = this.buses.length;
    const activeRoutes = this.routes.filter(r => r.stops.length > 0).length;
    const bunchedPairsCount = this.buses.filter(b => b.bunchingStatus === 'BUNCHED').length;
    const spacingBunchedCount = this.buses.filter(b => b.isSpacingBunched).length;
    const convergingCount = this.buses.filter(b => b.bunchingStatus === 'CONVERGING').length;
    const activeHoldsCount = this.buses.filter(b => b.state === 'HOLDING').length;
    
    const headways = this.buses.map(b => b.forwardHeadwaySec).filter(h => h > 0);
    const meanHeadway = headways.length > 0 ? headways.reduce((a, b) => a + b, 0) / headways.length : 0;
    const headwayCV = headways.length > 1 && meanHeadway > 0
      ? (Math.sqrt(headways.reduce((a, b) => a + Math.pow(b - meanHeadway, 2), 0) / headways.length) / meanHeadway) * 100
      : 0;

    const kpis: NetworkKPIs = {
      totalBuses,
      activeRoutes,
      bunchedPairsCount,
      spacingBunchedCount,
      convergingCount,
      activeHoldsCount,
      headwayCV: Math.round(headwayCV * 10) / 10,
      avgExcessWaitSec: 0,
      onTimePct: 100,
      mlNextStopMaeSec: null,
      mlTerminusMaeSec: null,
      totalWaitingPassengers: 0,
      bunchingExposureVehSec: 0,
      totalHoldPenaltySec: 0,
      avgStopQFactor: 0,
    };

    const routePerformance: RoutePerformanceMetric[] = this.routes.map(route => {
      const routeBuses = this.buses.filter(b => b.routeId === route.routeId);
      return {
        routeId: route.routeId,
        shortName: route.shortName,
        longName: route.longName,
        color: route.color,
        activeBuses: routeBuses.length,
        bunchedCount: routeBuses.filter(b => b.bunchingStatus === 'BUNCHED').length,
        spacingBunchedCount: routeBuses.filter(b => b.isSpacingBunched).length,
        convergingCount: routeBuses.filter(b => b.bunchingStatus === 'CONVERGING').length,
        nominalCount: routeBuses.filter(b => b.bunchingStatus === 'NOMINAL').length,
        holdingCount: routeBuses.filter(b => b.state === 'HOLDING').length,
        scheduledHeadwaySec: route.scheduledHeadwaySec,
        avgForwardHeadwaySec: routeBuses.length > 0 ? Math.round(routeBuses.reduce((a, b) => a + b.forwardHeadwaySec, 0) / routeBuses.length) : 0,
        headwayCV: 0,
        avgSpeedKmh: routeBuses.length > 0 ? Math.round(routeBuses.reduce((a, b) => a + b.speedKmh, 0) / routeBuses.length) : 0,
        excessWaitSec: 0,
        onTimePct: 100,
        avgLoadPct: routeBuses.length > 0 ? Math.round(routeBuses.reduce((a, b) => a + b.passengerLoad / b.capacity, 0) / routeBuses.length * 100) : 0,
        totalWaitingPax: 0,
        bunchingExposureVehSec: 0,
        totalHoldAppliedSec: routeBuses.reduce((a, b) => a + b.totalHoldAppliedSec, 0),
        avgQFactor: 0,
      };
    });

    return {
      config: this.config,
      routes: this.routes,
      buses: this.buses,
      kpis,
      routePerformance,
      bunchingTrend: this.bunchingTrend,
      holdingEvents: this.holdingEvents,
      timeSpaceHistory: this.timeSpaceHistory,
      traciStatus: this.traciStatus,
      mlDiagnostics: this.predictor.getDiagnostics(0, 0),
    };
  }

  public injectBusDelay(busId: string, delaySec: number): void {
    const bus = this.buses.find((b) => b.busId === busId);
    if (!bus) return;
    bus.dwellRemainingSec += Math.max(15, delaySec);
    bus.state = 'BOARDING';
    bus.speedKmh = 0;
    this.enqueueTraciCommand({
      type: 'traci:perturb',
      busId: bus.busId,
      fleetCode: bus.fleetCode,
      delaySec: Math.max(15, delaySec),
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
}