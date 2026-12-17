import type {
  BusPredictions,
  DemandRegime,
  MLModelDiagnostics,
  SimConfig,
  SimulatedBus,
  StopPredictionAuditItem,
  TransitRoute,
  UpcomingStopPrediction,
} from '../shared/types.ts';
import {
  FastApiPredictionClient,
  type FastApiBusBatchItem,
} from './fastApiPredictionClient.ts';

interface PredictedStopSample {
  busId: string;
  stopId: string;
  stopName: string;
  predictedArrivalSimSec: number;
  scheduledArrivalSimSec: number;
  predictedBunchProb: number;
}

const DEMAND_MULTIPLIER: Record<DemandRegime, number> = {
  OFF_PEAK: 0.72,
  MIDDAY: 1.0,
  MORNING_PEAK: 1.48,
  EVENING_SURGE: 1.65,
};

/**
 * Features are prepared in TypeScript; FastAPI is the only XGBoost inference engine.
 */
export class TransitMLPredictor {
  private xgbRuntime: FastApiPredictionClient;
  private routeKalmanBiasSec: Record<string, number> = {};
  private routeKalmanGain = 0.24;
  private evaluatedArrivals = 0;
  private recentMlErrorsSec: number[] = [];
  private recentBaselineErrorsSec: number[] = [];
  private recentBunchHits: boolean[] = [];
  private errorHistory: {
    simTimeSec: number;
    mlMaeSec: number;
    baselineScheduleMaeSec: number;
  }[] = [];
  private recentAudits: StopPredictionAuditItem[] = [];
  private activePredictions: Record<string, PredictedStopSample> = {};
  private pendingFastApiBatch: FastApiBusBatchItem[] = [];
  private fastApiSyncInFlight = false;
  constructor(sharedRuntime?: FastApiPredictionClient) {
    this.xgbRuntime = sharedRuntime ?? new FastApiPredictionClient();
  }

  public getRuntime(): FastApiPredictionClient {
    return this.xgbRuntime;
  }

  public clearPendingBatch(): void {
    if (this.pendingFastApiBatch.length > 0) {
      this.pendingFastApiBatch.length = 0;
    }
  }

  public updatePredictions(
    buses: SimulatedBus[],
    routes: TransitRoute[],
    config: SimConfig
  ): void {
    for (const bus of buses) {
      const route = routes.find((candidate) => candidate.routeId === bus.routeId);
      if (!route) continue;
      const leadBus = buses
        .filter((candidate) =>
          candidate.routeId === bus.routeId
          && candidate.direction === bus.direction
          && candidate.busId !== bus.busId)
        .sort((a, b) => b.distanceAlongRouteMeters - a.distanceAlongRouteMeters)[0] ?? null;
      bus.predictions = this.predictForBus(
        bus,
        route,
        leadBus,
        config.demandRegime,
        config.simTimeSec,
        config.maxHoldSec,
        config.simClockBaseSec
      );
    }
  }

  public async flushFastApiSync(): Promise<void> {
    if (this.fastApiSyncInFlight) return;
    this.fastApiSyncInFlight = true;
    try {
      const batch = this.pendingFastApiBatch.splice(0);
      if (!this.xgbRuntime.fastapiConnected && batch.length === 0) {
        await this.xgbRuntime.probeAndSyncBatch([]);
        return;
      }
      if (batch.length === 0) return;
      await this.xgbRuntime.probeAndSyncBatch(batch);
    } finally {
      this.fastApiSyncInFlight = false;
    }
  }

  public recordStopArrival(
    bus: SimulatedBus,
    stopId: string,
    actualSimTimeSec: number
  ): void {
    const key = `${bus.busId}:${stopId}`;
    const sample = this.activePredictions[key];
    if (!sample) return;
    delete this.activePredictions[key];

    const mlError = Math.abs(actualSimTimeSec - sample.predictedArrivalSimSec);
    const baseError = Math.abs(actualSimTimeSec - sample.scheduledArrivalSimSec);
    const signedResidual = actualSimTimeSec - sample.predictedArrivalSimSec;

    const prevBias = this.routeKalmanBiasSec[bus.routeId] ?? 0;
    const clampedResidual = Math.max(-45, Math.min(45, signedResidual));
    this.routeKalmanBiasSec[bus.routeId] =
      prevBias * 0.88 + this.routeKalmanGain * clampedResidual;

    this.evaluatedArrivals += 1;
    this.recentMlErrorsSec.push(mlError);
    this.recentBaselineErrorsSec.push(baseError);
    if (this.recentMlErrorsSec.length > 50) this.recentMlErrorsSec.shift();
    if (this.recentBaselineErrorsSec.length > 50) this.recentBaselineErrorsSec.shift();

    const actualBunched =
      bus.bunchingStatus === 'BUNCHED' ||
      bus.isSpacingBunched ||
      bus.forwardHeadwaySec < bus.scheduledHeadwaySec * 0.48;
    const predictedBunched = sample.predictedBunchProb >= 50;
    this.recentBunchHits.push(actualBunched === predictedBunched);
    if (this.recentBunchHits.length > 60) this.recentBunchHits.shift();

    this.recentAudits.unshift({
      id: `AUD_${Math.round(actualSimTimeSec)}_${bus.busId}_${stopId}`,
      simTimeSec: Math.round(actualSimTimeSec),
      busId: bus.busId,
      fleetCode: bus.fleetCode,
      routeShortName: bus.routeShortName,
      stopName: sample.stopName,
      predictedArrivalSimSec: Math.round(sample.predictedArrivalSimSec),
      actualArrivalSimSec: Math.round(actualSimTimeSec),
      scheduledArrivalSimSec: Math.round(sample.scheduledArrivalSimSec),
      mlErrorSec: Number(mlError.toFixed(1)),
      baselineErrorSec: Number(baseError.toFixed(1)),
      predictedBunchProb: Math.round(sample.predictedBunchProb),
      wasBunched: actualBunched,
    });
    if (this.recentAudits.length > 24) this.recentAudits.pop();

    const lastBucket = this.errorHistory[this.errorHistory.length - 1];
    const nextMae = this.getNextStopMaeSec();
    const baseMae = this.getBaselineMaeSec();
    if (
      nextMae !== null &&
      baseMae !== null &&
      (!lastBucket || actualSimTimeSec - lastBucket.simTimeSec >= 10)
    ) {
      this.errorHistory.push({
        simTimeSec: Math.round(actualSimTimeSec),
        mlMaeSec: nextMae,
        baselineScheduleMaeSec: baseMae,
      });
      if (this.errorHistory.length > 28) this.errorHistory.shift();
    }
  }

  public getNextStopMaeSec(): number | null {
    if (this.recentMlErrorsSec.length === 0) return null;
    const avg =
      this.recentMlErrorsSec.reduce((a, b) => a + b, 0) / this.recentMlErrorsSec.length;
    return Number(avg.toFixed(1));
  }

  public getBaselineMaeSec(): number | null {
    if (this.recentBaselineErrorsSec.length === 0) return null;
    const avg =
      this.recentBaselineErrorsSec.reduce((a, b) => a + b, 0) /
      this.recentBaselineErrorsSec.length;
    return Number(avg.toFixed(1));
  }

  public getBunchingAccuracyPct(): number | null {
    if (this.recentBunchHits.length < 3) return null;
    const hits = this.recentBunchHits.filter(Boolean).length;
    return Number(((hits / this.recentBunchHits.length) * 100).toFixed(1));
  }

  public predictForBus(
    bus: SimulatedBus,
    route: TransitRoute,
    leadBus: SimulatedBus | null,
    demandRegime: DemandRegime,
    simTimeSec: number,
    maxHoldSec: number,
    simClockBaseSec: number
  ): BusPredictions {
    const demandFactor = DEMAND_MULTIPLIER[demandRegime];
    const kalmanBias = this.routeKalmanBiasSec[route.routeId] ?? 0;
    const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);
    const liveSpeedMps = Math.max(2.0, (bus.speedKmh * 1000) / 3600);

    const activeLinkIdx = Math.max(
      0,
      Math.min((route.linkSpeedsMps?.length ?? 1) - 1, bus.nextStopIndex - 1)
    );
    const currentLinkSpeedMps =
      route.linkSpeedsMps?.[activeLinkIdx] ?? baseSpeedMps / Math.max(1.0, bus.congestionIndex);

    const hasDirectionalStops = route.stops.some((stop) => stop.direction === 'OUTBOUND' || stop.direction === 'INBOUND');
    const routeStops = hasDirectionalStops
      ? route.stops
          .filter((stop) => stop.direction === bus.direction)
          .sort((a, b) => a.sequence - b.sequence)
      : route.stops;
    const legacyInbound = !hasDirectionalStops && bus.direction === 'INBOUND';
    const fastApiPred = this.xgbRuntime.getFastApiBusPrediction(bus.busId);
    const batchSegments: FastApiBusBatchItem['segments'] = [];

    const upcomingStops: UpcomingStopPrediction[] = [];
    let cumulativeMlSec: number | null = fastApiPred
      ? bus.dwellRemainingSec + bus.activeHoldRemainingSec
      : null;
    let prevDist = bus.distanceAlongRouteMeters;

    let totalQImpactSec = 0;

    const step = legacyInbound ? -1 : 1;
    const stopCount = routeStops.length;

    for (
      let idx = bus.nextStopIndex;
      legacyInbound ? idx >= 0 : idx < stopCount;
      idx += step
    ) {
      const stop = routeStops[idx];
      if (!stop) continue;
      const segDist = Math.max(
        0,
        legacyInbound
          ? prevDist - stop.distanceAlongRouteMeters
          : stop.distanceAlongRouteMeters - prevDist
      );
      const isNextStop = idx === bus.nextStopIndex ? 1 : 0;

      const linkIdx = Math.max(
        0,
        Math.min((route.linkSpeedsMps?.length ?? 1) - 1, legacyInbound ? idx : idx - 1)
      );
      const linkWindowMps =
        route.linkSpeedsMps?.[linkIdx] ?? baseSpeedMps / Math.max(1.0, bus.congestionIndex);

      const effectiveSpeedMps =
        isNextStop > 0.5 && bus.state === 'RUNNING'
          ? 0.52 * liveSpeedMps +
            0.34 * linkWindowMps +
            0.14 * (baseSpeedMps / Math.max(1.0, bus.congestionIndex))
          : 0.65 * linkWindowMps + 0.35 * (baseSpeedMps / Math.max(1.0, bus.congestionIndex));

      const kinematicSec = segDist / Math.max(2.0, effectiveSpeedMps);

      const stopQ = stop.qFactor ?? 0.08;
      const predictedWaitPax =
        isNextStop > 0.5
          ? stop.waitingPassengers
          : Math.max(1, stop.arrivalRatePaxPerMin * (bus.forwardHeadwaySec / 60) * demandFactor);
      const loadRatio = Math.min(1, bus.passengerLoad / Math.max(1, bus.capacity));

      batchSegments.push({
        kinematic_base_sec: Number(kinematicSec.toFixed(2)),
        seg_dist_m: Number(segDist.toFixed(1)),
        live_speed_mps: Number(liveSpeedMps.toFixed(2)),
        link_speed_mps: Number(linkWindowMps.toFixed(2)),
        congestion_idx: bus.congestionIndex,
        demand_factor: demandFactor,
        stop_q_factor: stopQ,
        waiting_pax: Number(predictedWaitPax.toFixed(1)),
        load_ratio: Number(loadRatio.toFixed(3)),
        forward_headway_sec: bus.forwardHeadwaySec,
        is_next_stop: isNextStop,
      });

      const segIdxOffset = upcomingStops.length;
      const fastApiSegTotal = fastApiPred?.segment_eta_sec?.[segIdxOffset];

      const qDwellComponent =
        stopQ * Math.max(90, bus.forwardHeadwaySec) * demandFactor * 1.12;
      if (!isNextStop) {
        totalQImpactSec += Math.max(0, qDwellComponent * 0.45);
      }

      const kalmanAdj = isNextStop > 0.5 ? kalmanBias * 0.45 : kalmanBias * 0.25;
      if (
        typeof fastApiSegTotal === 'number' &&
        Number.isFinite(fastApiSegTotal) &&
        cumulativeMlSec !== null
      ) {
        cumulativeMlSec += Math.max(3, fastApiSegTotal + kalmanAdj);
      } else {
        cumulativeMlSec = null;
      }

      const scheduledArrivalSimTimeSec =
        stop.scheduledArrivalTimeSec == null
          ? null
          : stop.scheduledArrivalTimeSec +
            (bus.scheduleOffsetSec ?? 0);
      const scheduledEtaSec =
        scheduledArrivalSimTimeSec === null
          ? null
          : scheduledArrivalSimTimeSec - simTimeSec;
      const predictedArrivalSimTimeSec =
        cumulativeMlSec === null ? null : simTimeSec + cumulativeMlSec;

      upcomingStops.push({
        stopId: stop.stopId,
        stopName: stop.stopName,
        sequence: stop.sequence,
        distanceMeters: Math.round(
          Math.max(
            0,
            legacyInbound
              ? bus.distanceAlongRouteMeters - stop.distanceAlongRouteMeters
              : stop.distanceAlongRouteMeters - bus.distanceAlongRouteMeters
          )
        ),
        mlEtaSec: cumulativeMlSec === null ? null : Math.round(cumulativeMlSec),
        scheduledEtaSec: scheduledEtaSec === null ? null : Math.round(scheduledEtaSec),
        predictedArrivalSimTimeSec:
          predictedArrivalSimTimeSec === null
            ? null
            : Math.round(predictedArrivalSimTimeSec),
        scheduledArrivalSimTimeSec,
        predictedDeviationSec:
          predictedArrivalSimTimeSec === null || scheduledArrivalSimTimeSec === null
            ? null
            : Math.round(predictedArrivalSimTimeSec - scheduledArrivalSimTimeSec),
        ci90Sec: null,
        isControlPoint: stop.isControlPoint,
      });

      prevDist = stop.distanceAlongRouteMeters;
    }

    const fallbackStop = legacyInbound ? routeStops[0] : routeStops[routeStops.length - 1];
    const nextStop = upcomingStops[0] ?? {
      stopId: fallbackStop?.stopId ?? 'TERM',
      stopName: bus.terminusStopName,
      sequence: fallbackStop?.sequence ?? routeStops.length,
      distanceMeters: 0,
      mlEtaSec: null,
      scheduledEtaSec: null,
      predictedArrivalSimTimeSec: null,
      scheduledArrivalSimTimeSec: null,
      predictedDeviationSec: null,
      ci90Sec: null,
      isControlPoint: true,
    };

    const terminusEtaSec = cumulativeMlSec === null ? null : Math.round(cumulativeMlSec);
    const terminusScheduledEtaSec =
      upcomingStops.length > 0
        ? upcomingStops[upcomingStops.length - 1].scheduledEtaSec
        : null;

    // XGBClassifier bunching risk
    const targetH = route.scheduledHeadwaySec;
    const fwdRatio = bus.forwardHeadwaySec / Math.max(60, targetH);
    const closingDeltaKmh = leadBus ? bus.speedKmh - leadBus.speedKmh : 0;
    const nextStopObj = routeStops[bus.nextStopIndex];
    const leadStopLoad = leadBus
      ? (routeStops[leadBus.nextStopIndex]?.waitingPassengers ?? 0)
      : 0;
    const queueImbalance = leadStopLoad - (nextStopObj?.waitingPassengers ?? 0);
    const nextStopQ = nextStopObj?.qFactor ?? 0.08;

    const batchItem: FastApiBusBatchItem = {
      bus_id: bus.busId,
      segments: batchSegments,
      bunch_features: {
        headway_ratio: Number(fwdRatio.toFixed(3)),
        physical_spacing_m: bus.physicalSpacingMeters,
        closing_speed_kmh: Number(closingDeltaKmh.toFixed(2)),
        queue_imbalance: queueImbalance,
        stop_q_factor: nextStopQ,
        congestion_idx: bus.congestionIndex,
        demand_factor: demandFactor,
      },
    };
    const pendingIndex = this.pendingFastApiBatch.findIndex(
      (item) => item.bus_id === bus.busId
    );
    if (pendingIndex < 0) this.pendingFastApiBatch.push(batchItem);
    else this.pendingFastApiBatch[pendingIndex] = batchItem;

    const bunchingProbability = fastApiPred
      ? Math.round(Math.max(1, Math.min(99, fastApiPred.bunching_prob * 100)))
      : null;

    const sampleKey = `${bus.busId}:${nextStop.stopId}`;
    for (const [key, active] of Object.entries(this.activePredictions)) {
      if (active.busId === bus.busId && active.stopId !== nextStop.stopId) {
        delete this.activePredictions[key];
      }
    }
    if (
      nextStop.mlEtaSec !== null &&
      nextStop.mlEtaSec > 3 &&
      nextStop.scheduledArrivalSimTimeSec !== null &&
      bunchingProbability !== null
    ) {
      const activeKeys = Object.keys(this.activePredictions);
      if (activeKeys.length > 4000) {
        this.activePredictions = {};
      }
      this.activePredictions[sampleKey] = {
        busId: bus.busId,
        stopId: nextStop.stopId,
        stopName: nextStop.stopName,
        predictedArrivalSimSec: simTimeSec + nextStop.mlEtaSec,
        scheduledArrivalSimSec: nextStop.scheduledArrivalSimTimeSec,
        predictedBunchProb: bunchingProbability,
      };
    } else {
      delete this.activePredictions[sampleKey];
    }

    const fwdGapDiff = targetH - bus.forwardHeadwaySec;
    const bwdGapDiff = bus.backwardHeadwaySec - targetH;
    let recommendedHoldSec = 0;
    let controlReason = 'Headway and corridor spacing within nominal window.';

    if (fwdGapDiff > targetH * 0.14 || bus.physicalSpacingMeters < 340) {
      const rawHold = 0.56 * Math.max(0, fwdGapDiff) + 0.24 * Math.max(0, bwdGapDiff);
      recommendedHoldSec = Math.round(Math.max(12, Math.min(maxHoldSec, rawHold)));
      controlReason =
        bus.physicalSpacingMeters < 300
          ? `Buskit <300m spacing alert (${Math.round(bus.physicalSpacingMeters)}m behind lead); hold ${recommendedHoldSec}s to break convoy.`
          : `Forward headway (${Math.round(bus.forwardHeadwaySec)}s) compressed vs target (${targetH}s); hold ${recommendedHoldSec}s at next control stop.`;
    } else if (bus.forwardHeadwaySec > targetH * 1.35) {
      controlReason = `Trailing gap expanded (+${Math.round(
        bus.forwardHeadwaySec - targetH
      )}s); maintain priority speed, do not hold.`;
    }

    return {
      inferenceAvailable:
        fastApiPred !== null &&
        nextStop.mlEtaSec !== null &&
        bunchingProbability !== null,
      nextStopEtaSec: nextStop.mlEtaSec,
      nextStopScheduledEtaSec: nextStop.scheduledEtaSec,
      nextStopCi90Sec: null,
      terminusEtaSec,
      terminusScheduledEtaSec,
      terminusCi90Sec: null,
      scheduleDeviationSec:
        terminusEtaSec === null || terminusScheduledEtaSec === null
          ? null
          : terminusEtaSec - terminusScheduledEtaSec,
      bunchingProbability,
      recommendedHoldSec,
      controlReason,
      modelConfidence: null,
      stopQImpactSec: Math.round(totalQImpactSec),
      linkSpeedKmh: Number((currentLinkSpeedMps * 3.6).toFixed(1)),
      topFeatures: [],
      upcomingStops,
    };
  }

  public getDiagnostics(avgQFactor = 0, linkSpeedCoveragePct = 0): MLModelDiagnostics {
    const nextMae = this.getNextStopMaeSec();
    const etaImp = this.xgbRuntime.etaFeatureImportance;
    const bunchImp = this.xgbRuntime.bunchingFeatureImportance;
    const isFastApi = this.xgbRuntime.fastapiConnected;

    return {
      architecture: 'FastAPI + XGBoost',
      engine: isFastApi ? 'FASTAPI_XGBOOST' : 'UNAVAILABLE',
      trainingSource: this.xgbRuntime.trainingSource,
      fastapiConnected: isFastApi,
      fastapiUrl: this.xgbRuntime.fastapiUrl,
      xgboostVersion: this.xgbRuntime.xgboostVersion,
      numTreesEta: this.xgbRuntime.numTreesEta,
      numTreesBunching: this.xgbRuntime.numTreesBunching,
      maxDepth: this.xgbRuntime.maxDepth,
      etaTrainingSamples: this.xgbRuntime.etaTrainingSamples,
      bunchingTrainingSamples: this.xgbRuntime.bunchingTrainingSamples,
      validationSource: this.xgbRuntime.validationSource,
      artifactEtaMaeSec: this.xgbRuntime.artifactEtaMaeSec,
      artifactEtaRmseSec: this.xgbRuntime.artifactEtaRmseSec,
      artifactBunchingBrierRmse: this.xgbRuntime.artifactBunchingBrierRmse,
      inferenceError: this.xgbRuntime.lastError,
      evaluatedArrivals: this.evaluatedArrivals,
      nextStopMaeSec: nextMae,
      terminusMaeSec: null,
      bunchingAccuracyPct: this.getBunchingAccuracyPct(),
      bunchingEvaluatedCount: this.recentBunchHits.length,
      onlineKalmanGain: this.routeKalmanGain,
      avgQFactor: Number(avgQFactor.toFixed(3)),
      linkSpeedCoveragePct,
      featureWeights: Object.entries({
        ...etaImp,
        ...bunchImp,
      }).flatMap(([name, weight]) =>
        typeof weight === 'number' && Number.isFinite(weight)
          ? [{ name, weight: Number(weight.toFixed(4)), unit: 'model feature importance' }]
          : []
      ),
      recentErrorHistory: [...this.errorHistory],
      recentAudits: [...this.recentAudits],
    };
  }
}
