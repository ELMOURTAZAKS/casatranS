export type BusOperationalState = 'RUNNING' | 'BOARDING' | 'HOLDING' | 'LAYOVER';

export type BusDirection = 'OUTBOUND' | 'INBOUND';

export type BunchingStatus = 'NOMINAL' | 'CONVERGING' | 'BUNCHED';

export type DemandRegime = 'OFF_PEAK' | 'MIDDAY' | 'MORNING_PEAK' | 'EVENING_SURGE';

export type TrafficScenario =
  | 'NORMAL_FLOW'
  | 'DOWNTOWN_GRIDLOCK'
  | 'HUB_EVENT_SURGE'
  | 'RAIN_SLOWDOWN'
  | 'CORRIDOR_INCIDENT';

export type SimSourceMode = 'INTERNAL_PHYSICS' | 'EXTERNAL_TRACI';

export type SimTelemetrySource = 'SUMO_GRAPH' | 'EXTERNAL_TRACI';

export type SumoSignalState = 'FREE' | 'GREEN' | 'RED_WAIT';

export type HoldingPolicy = 'NONE' | 'FIXED_60S' | 'NAIVE_HEADWAY' | 'ML_EQUALIZER';

export interface LatLngPoint {
  lat: number;
  lng: number;
  distFromStartMeters?: number;
}

export interface StopHeadwaySample {
  simTimeSec: number;
  fleetCode: string;
  headwaySec: number;
  dwellSec: number;
  delaySec: number | null;
}

export interface TransitStop {
  stopId: string;
  stopName: string;
  direction?: BusDirection;
  lat: number;
  lng: number;
  sequence: number;
  distanceAlongRouteMeters: number;
  scheduledArrivalTimeSec?: number | null;
  scheduledDepartureTimeSec?: number | null;
  sumoBusStopId?: string;
  sumoLaneId?: string;
  sumoStartPosM?: number;
  sumoEndPosM?: number;
  isControlPoint: boolean;
  arrivalRatePaxPerMin: number;
  waitingPassengers: number;
  lastDepartureSimTimeSec: number;
  // Buskit stop-level analytics
  qFactor: number; // rolling dwell / headway amplification factor
  avgDwellSec: number;
  expectedWaitSec: number;
  maxWaitSec: number;
  recentHeadways: StopHeadwaySample[];
}

export interface TransitRoute {
  routeId: string;
  shortName: string;
  longName: string;
  color: string;
  textColor: string;
  scheduledHeadwaySec: number;
  totalLengthMeters: number;
  baseSpeedKmh: number;
  stops: TransitStop[];
  shape: LatLngPoint[];
  outboundShape?: LatLngPoint[];
  inboundShape?: LatLngPoint[];
  outboundGeometryAuthority?: 'PRELOADED_UNVERIFIED' | 'SUMO_LANE_GEOMETRY';
  inboundGeometryAuthority?: 'PRELOADED_UNVERIFIED' | 'SUMO_LANE_GEOMETRY';
  stopsGeometryAuthority?: 'PRELOADED_UNVERIFIED' | 'SUMO_LANE_GEOMETRY';
  linkSpeedsMps?: number[];
  encodedPolyline?: string;
}

export interface FeatureContribution {
  feature: string;
  label: string;
  impactSec: number;
}

export interface UpcomingStopPrediction {
  stopId: string;
  stopName: string;
  sequence: number;
  distanceMeters: number;
  mlEtaSec: number | null;
  scheduledEtaSec: number | null;
  predictedArrivalSimTimeSec: number | null;
  scheduledArrivalSimTimeSec: number | null;
  predictedDeviationSec: number | null;
  ci90Sec: number | null;
  isControlPoint: boolean;
}

export interface StopPassageRecord {
  stopId: string;
  stopName: string;
  sequence: number;
  actualSimTimeSec: number;
  departureSimTimeSec: number | null;
  scheduledSimTimeSec: number | null;
  delaySec: number | null;
  boardingPax: number;
}

export interface BusPredictions {
  inferenceAvailable: boolean;
  nextStopEtaSec: number | null;
  nextStopScheduledEtaSec: number | null;
  nextStopCi90Sec: number | null;
  terminusEtaSec: number | null;
  terminusScheduledEtaSec: number | null;
  terminusCi90Sec: number | null;
  scheduleDeviationSec: number | null;
  bunchingProbability: number | null; // 0..100; an uncalibrated model score
  recommendedHoldSec: number;
  controlReason: string;
  modelConfidence: number | null; // null until calibrated against observed arrivals
  stopQImpactSec: number;
  linkSpeedKmh: number;
  topFeatures: FeatureContribution[];
  upcomingStops: UpcomingStopPrediction[];
}

export interface SimulatedBus {
  busId: string;
  fleetCode: string;
  routeId: string;
  routeShortName: string;
  routeColor: string;
  tripId: string;
  tripStartSimTimeSec: number;
  scheduleOffsetSec?: number;
  direction: BusDirection;
  tripCount: number;
  geoReliable: boolean;
  lat: number;
  lng: number;
  bearing: number;
  distanceAlongRouteMeters: number;
  speedKmh: number;
  passengerLoad: number;
  capacity: number;
  lastPassedStopIndex: number;
  lastPassedStopName: string;
  nextStopIndex: number;
  nextStopName: string;
  segmentProgressPct: number; // 0..100 between lastPassedStop and nextStop
  terminusStopName: string;
  state: BusOperationalState;
  dwellRemainingSec: number;
  activeHoldRemainingSec: number;
  totalHoldAppliedSec: number;
  forwardHeadwaySec: number;
  backwardHeadwaySec: number;
  scheduledHeadwaySec: number;
  physicalSpacingMeters: number; // 1-D spacing to leading vehicle
  isSpacingBunched: boolean; // Buskit < 300m threshold
  bunchingStatus: BunchingStatus;
  congestionIndex: number; // 1.0 = free flow, > 1.5 = congested
  stopPassages: StopPassageRecord[];
  activeStopId?: string | null;
  predictions: BusPredictions;
  sumoEdgeId: string;
  sumoLaneIndex: number;
  sumoSignalState: SumoSignalState;
  telemetrySource: SimTelemetrySource;
  lastUpdatedSimTimeSec: number;
}

export interface TimeSpacePoint {
  simTimeSec: number;
  busId: string;
  fleetCode: string;
  routeId: string;
  distanceMeters: number;
  direction?: BusDirection;
  bunchingStatus: BunchingStatus;
  isHolding: boolean;
}

export interface HoldingEvent {
  id: string;
  simTimeSec: number;
  timestampIso: string;
  busId: string;
  fleetCode: string;
  routeShortName: string;
  stopName: string;
  holdDurationSec: number;
  mode: 'MANUAL' | 'AUTO_EQUALIZER' | 'FIXED_60S' | 'NAIVE_HEADWAY' | 'TRACI';
  reason: string;
}

export interface RoutePerformanceMetric {
  routeId: string;
  shortName: string;
  longName: string;
  color: string;
  activeBuses: number;
  bunchedCount: number;
  spacingBunchedCount: number;
  convergingCount: number;
  nominalCount: number;
  holdingCount: number;
  scheduledHeadwaySec: number;
  avgForwardHeadwaySec: number;
  headwayCV: number;
  avgSpeedKmh: number;
  excessWaitSec: number;
  onTimePct: number;
  avgLoadPct: number;
  totalWaitingPax: number;
  bunchingExposureVehSec: number;
  totalHoldAppliedSec: number;
  avgQFactor: number;
}

export interface BunchingTrendPoint {
  simTimeSec: number;
  bunchedCount: number;
  spacingBunchedCount: number;
  convergingCount: number;
  nominalCount: number;
  activeHolds: number;
  headwayCV: number;
  avgExcessWaitSec: number;
  bunchingExposureVehSec: number;
}

export interface NetworkKPIs {
  totalBuses: number;
  activeRoutes: number;
  bunchedPairsCount: number;
  spacingBunchedCount: number;
  convergingCount: number;
  activeHoldsCount: number;
  headwayCV: number; // Coefficient of variation (%)
  avgExcessWaitSec: number;
  onTimePct: number;
  mlNextStopMaeSec: number | null;
  mlTerminusMaeSec: number | null;
  totalWaitingPassengers: number;
  bunchingExposureVehSec: number;
  totalHoldPenaltySec: number;
  avgStopQFactor: number;
}

export interface SimConfig {
  running: boolean;
  speedMultiplier: number; // 1, 2, 5, 10 (pacing multiplier)
  vehicleSpeedCapKmh: number; // 15, 25, 35, 45, 55 (max bus speed in km/h)
  simTimeSec: number;
  simClockBaseSec: number; // e.g., 7 * 3600 (07:00:00)
  demandRegime: DemandRegime;
  trafficScenario: TrafficScenario;
  trafficIntensity: number; // 0.7..1.8 traffic wave multiplier
  holdingPolicy: HoldingPolicy;
  autoEqualizeEnabled: boolean;
  maxHoldSec: number;
  sourceMode: SimSourceMode;
  gtfsSourceName: string;
}

export interface TraciBridgeStatus {
  connected: boolean;
  clientAddress: string | null;
  lastHeartbeatIso: string | null;
  sumoStep: number;
  mappedVehicles: number;
  lastCommandAck: string | null;
  resetStatus: 'READY' | 'RESETTING' | 'ERROR';
  syncedScenario?: TrafficScenario;
  syncedIntensity?: number;
}

export type MLInferenceEngine = 'FASTAPI_XGBOOST' | 'UNAVAILABLE';

export interface StopPredictionAuditItem {
  id: string;
  simTimeSec: number;
  busId: string;
  fleetCode: string;
  routeShortName: string;
  stopName: string;
  predictedArrivalSimSec: number;
  actualArrivalSimSec: number;
  scheduledArrivalSimSec: number;
  mlErrorSec: number;
  baselineErrorSec: number;
  predictedBunchProb: number;
  wasBunched: boolean;
}

export interface MLModelDiagnostics {
  architecture: string;
  engine: MLInferenceEngine;
  trainingSource: string;
  fastapiConnected: boolean;
  fastapiUrl: string;
  xgboostVersion: string;
  numTreesEta: number;
  numTreesBunching: number;
  maxDepth: number;
  etaTrainingSamples: number | null;
  bunchingTrainingSamples: number | null;
  validationSource: string;
  artifactEtaMaeSec: number | null;
  artifactEtaRmseSec: number | null;
  artifactBunchingBrierRmse: number | null;
  inferenceError: string | null;
  evaluatedArrivals: number;
  nextStopMaeSec: number | null;
  terminusMaeSec: number | null;
  bunchingAccuracyPct: number | null;
  bunchingEvaluatedCount: number;
  onlineKalmanGain: number;
  avgQFactor: number;
  linkSpeedCoveragePct: number;
  featureWeights: {
    name: string;
    weight: number;
    unit: string;
  }[];
  recentErrorHistory: {
    simTimeSec: number;
    mlMaeSec: number;
    baselineScheduleMaeSec: number;
  }[];
  recentAudits: StopPredictionAuditItem[];
}

export interface SimulationSnapshot {
  config: SimConfig;
  routes: TransitRoute[];
  buses: SimulatedBus[];
  kpis: NetworkKPIs;
  routePerformance: RoutePerformanceMetric[];
  bunchingTrend: BunchingTrendPoint[];
  holdingEvents: HoldingEvent[];
  timeSpaceHistory: TimeSpacePoint[];
  traciStatus: TraciBridgeStatus;
  mlDiagnostics: MLModelDiagnostics;
}

export type WsClientMessage =
  | { type: 'sim:setRunning'; running: boolean }
  | { type: 'sim:setSpeed'; speedMultiplier: number }
  | { type: 'sim:setDemand'; demandRegime: DemandRegime }
  | { type: 'sim:setScenario'; scenario: TrafficScenario }
  | { type: 'sim:setTrafficIntensity'; intensity: number }
  | { type: 'sim:setVehicleSpeedCap'; speedCapKmh: number }
  | { type: 'sim:reset' }
  | { type: 'sim:refreshFleet' }
  | { type: 'sim:perturb'; busId: string; delaySec: number }
  | { type: 'sim:surgeStop'; routeId: string; stopId: string; extraPax: number }
  | { type: 'control:setAutoEqualize'; enabled: boolean }
  | { type: 'control:setHoldingPolicy'; policy: HoldingPolicy }
  | { type: 'control:applyHold'; busId: string; holdSec: number }
  | { type: 'control:releaseHold'; busId: string }
  | { type: 'sim:setSourceMode'; sourceMode: SimSourceMode };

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
  | { type: 'traci:hold'; busId: string; fleetCode: string; holdSec: number; stopName: string }
  | { type: 'traci:releaseHold'; busId: string; fleetCode: string }
  | { type: 'traci:perturb'; busId: string; fleetCode: string; delaySec: number }
  | { type: 'traci:reset' }
  | { type: 'sim:setRunning'; running: boolean };

export type WsServerMessage =
  | { type: 'snapshot'; payload: SimulationSnapshot }
  | { type: 'sumo_frame'; payload: { step?: number; source?: string; mappingAuthority?: string; routeGeometry?: Array<{ routeId: string; shape: Array<{ lat: number; lng: number }>; geoReliable: boolean }>; vehicles?: Array<{ id: string; lat: number | null; lng: number | null; geoReliable?: boolean; speedKmh: number; bearing?: number; distanceMeters?: number; roadId?: string }> } }
  | { type: 'ml_predictions'; payload: unknown }
  | { type: 'holding_decisions'; payload: unknown }
  | { type: 'notice'; level: 'info' | 'warning' | 'error'; message: string };
