export interface FastApiBusBatchItem {
  bus_id: string;
  segments: {
    kinematic_base_sec: number;
    seg_dist_m: number;
    live_speed_mps: number;
    link_speed_mps: number;
    congestion_idx: number;
    demand_factor: number;
    stop_q_factor: number;
    waiting_pax: number;
    load_ratio: number;
    forward_headway_sec: number;
    is_next_stop: number;
  }[];
  bunch_features: {
    headway_ratio: number;
    physical_spacing_m: number;
    closing_speed_kmh: number;
    queue_imbalance: number;
    stop_q_factor: number;
    congestion_idx: number;
    demand_factor: number;
  };
}

export interface FastApiBusPrediction {
  bus_id: string;
  segment_eta_sec: number[];
  bunching_prob: number;
}

export interface FastApiHealthMetadata {
  ok: boolean;
  engine?: string;
  xgboostVersion?: string;
  numTreesEta?: number;
  numTreesBunching?: number;
  maxDepth?: number;
  trainingSource?: string;
  etaTrainingSamples?: number;
  bunchingTrainingSamples?: number;
  validationSource?: string;
  artifactEtaMaeSec?: number | null;
  artifactEtaRmseSec?: number | null;
  artifactBunchingBrierRmse?: number | null;
  etaFeatureImportance?: Record<string, number>;
  bunchingFeatureImportance?: Record<string, number>;
}

interface FastApiBatchResponse {
  engine: string;
  results: FastApiBusPrediction[];
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

export class FastApiPredictionClient {
  public readonly fastapiUrl =
    process.env.ML_SERVICE_URL ||
    process.env.FASTAPI_ML_URL ||
    'http://127.0.0.1:8000';
  public fastapiConnected = false;
  public xgboostVersion = 'Unavailable';
  public trainingSource = 'Unavailable until FastAPI is connected';
  public etaTrainingSamples: number | null = null;
  public bunchingTrainingSamples: number | null = null;
  public numTreesEta = 0;
  public numTreesBunching = 0;
  public maxDepth = 0;
  public validationSource = 'Not reported';
  public artifactEtaMaeSec: number | null = null;
  public artifactEtaRmseSec: number | null = null;
  public artifactBunchingBrierRmse: number | null = null;
  public etaFeatureImportance: Record<string, number> = {};
  public bunchingFeatureImportance: Record<string, number> = {};
  public lastError: string | null = null;

  private fastApiResults: Record<string, FastApiBusPrediction> = {};
  private lastProbeMs = 0;
  private offlineProbeFailures = 0;
  private inFlightBatch = false;
  private lastLoggedError: string | null = null;

  public getFastApiBusPrediction(busId: string): FastApiBusPrediction | null {
    if (!this.fastapiConnected) return null;
    return this.fastApiResults[busId] ?? null;
  }

  public async probeAndSyncBatch(items: FastApiBusBatchItem[]): Promise<void> {
    if (this.inFlightBatch) return;
    const now = Date.now();
    const backoffMs = Math.min(60000, 5000 * 2 ** Math.min(4, this.offlineProbeFailures));
    if (!this.fastapiConnected && now - this.lastProbeMs < backoffMs) return;
    this.lastProbeMs = now;
    this.inFlightBatch = true;

    try {
      if (!this.fastapiConnected) {
        const response = await fetchWithTimeout(
          `${this.fastapiUrl}/health`,
          { method: 'GET' },
          1500
        );
        if (!response.ok) {
          throw new Error(`FastAPI health returned HTTP ${response.status}`);
        }
        const health = (await response.json()) as FastApiHealthMetadata;
        if (health.ok !== true || health.engine !== 'FASTAPI_XGBOOST') {
          throw new Error('FastAPI health response did not confirm the XGBoost inference engine');
        }
        this.applyHealthMetadata(health);
        this.fastapiConnected = true;
        this.offlineProbeFailures = 0;
        this.lastError = null;
        this.lastLoggedError = null;
      }

      if (items.length === 0) return;

      const response = await fetchWithTimeout(
        `${this.fastapiUrl}/predict/batch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items }),
        },
        3000
      );
      if (!response.ok) {
        throw new Error(`FastAPI batch prediction returned HTTP ${response.status}`);
      }
      const data = (await response.json()) as FastApiBatchResponse;
      if (data.engine !== 'FASTAPI_XGBOOST' || !Array.isArray(data.results)) {
        throw new Error('FastAPI batch response has an invalid engine or result list');
      }

      const nextResults: Record<string, FastApiBusPrediction> = {};
      for (const result of data.results) {
        if (
          !result.bus_id ||
          !Array.isArray(result.segment_eta_sec) ||
          !result.segment_eta_sec.every((value) => Number.isFinite(value) && value >= 0) ||
          !Number.isFinite(result.bunching_prob) ||
          result.bunching_prob < 0 ||
          result.bunching_prob > 1
        ) {
          throw new Error(`FastAPI returned invalid predictions for bus ${result.bus_id || '(unknown)'}`);
        }
        nextResults[result.bus_id] = result;
      }
      const missingBus = items.find((item) => !nextResults[item.bus_id]);
      if (missingBus) {
        throw new Error(`FastAPI response omitted bus ${missingBus.bus_id}`);
      }
      this.fastApiResults = nextResults;
      this.lastError = null;
      this.lastLoggedError = null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.fastapiConnected = false;
      this.fastApiResults = {};
      this.lastError = message;
      this.offlineProbeFailures += 1;
      if (message !== this.lastLoggedError) {
        console.warn(`FastAPI inference unavailable: ${message}`);
        this.lastLoggedError = message;
      }
    } finally {
      this.inFlightBatch = false;
    }
  }

  private applyHealthMetadata(health: FastApiHealthMetadata): void {
    this.xgboostVersion = health.xgboostVersion ?? 'Unknown';
    this.trainingSource = health.trainingSource ?? 'Not reported by FastAPI';
    this.etaTrainingSamples = health.etaTrainingSamples ?? null;
    this.bunchingTrainingSamples = health.bunchingTrainingSamples ?? null;
    this.numTreesEta = health.numTreesEta ?? 0;
    this.numTreesBunching = health.numTreesBunching ?? 0;
    this.maxDepth = health.maxDepth ?? 0;
    this.validationSource = health.validationSource ?? 'Not reported';
    this.artifactEtaMaeSec = health.artifactEtaMaeSec ?? null;
    this.artifactEtaRmseSec = health.artifactEtaRmseSec ?? null;
    this.artifactBunchingBrierRmse = health.artifactBunchingBrierRmse ?? null;
    this.etaFeatureImportance = health.etaFeatureImportance ?? {};
    this.bunchingFeatureImportance = health.bunchingFeatureImportance ?? {};
  }
}
