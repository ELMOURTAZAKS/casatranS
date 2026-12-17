import React, { useMemo, useState } from 'react';
import { RefreshCw, CheckCircle2, AlertCircle } from 'lucide-react';
import type { MLModelDiagnostics, SimulatedBus } from '../shared/types';
import { formatSec } from './BusInspectorDrawer';
import { SplineAreaChart } from './charts/TransitCharts';

interface MLDiagnosticsViewProps {
  diagnostics: MLModelDiagnostics;
  buses: SimulatedBus[];
  onSelectBus: (busId: string) => void;
}

export const MLDiagnosticsView: React.FC<MLDiagnosticsViewProps> = ({
  diagnostics,
  buses,
  onSelectBus,
}) => {
  const errHistory = diagnostics.recentErrorHistory;
  const [retraining, setRetraining] = useState(false);
  const [retrainNotice, setRetrainNotice] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const handleRetrain = async () => {
    setRetraining(true);
    setRetrainNotice(null);
    try {
      const res = await fetch('/api/ml/retrain', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to sync or retrain XGBoost.');
      }
      setRetrainNotice({
        type: 'ok',
        text:
          data.mode === 'FASTAPI_XGBOOST'
            ? 'FastAPI XGBoost model refresh completed.'
            : data.message || 'FastAPI XGBoost model refresh completed.',
      });
    } catch (err) {
      setRetrainNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'XGBoost sync failed.',
      });
    } finally {
      setRetraining(false);
    }
  };

  const { xLabels, maeSeries } = useMemo(() => {
    return {
      xLabels: errHistory.map((e) => formatSec(e.simTimeSec)),
      maeSeries: [
        {
          id: 'baseline',
          label: 'Static GTFS Schedule',
          color: '#94A3B8',
          values: errHistory.map((e) => e.baselineScheduleMaeSec),
          fillArea: true,
          fillOpacity: 0.14,
          strokeWidth: 1.9,
          dashed: true,
          unit: 's',
        },
        {
          id: 'ml',
          label: 'FastAPI XGBoost',
          color: '#1A73E8',
          values: errHistory.map((e) => e.mlMaeSec),
          fillArea: true,
          fillOpacity: 0.25,
          strokeWidth: 2.5,
          unit: 's',
        },
      ],
    };
  }, [errHistory]);

  const totalTrees = diagnostics.numTreesEta + diagnostics.numTreesBunching;

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6">
      <div className="mx-auto max-w-6xl space-y-5">
        {/* XGBoost Runtime & FastAPI Backend Banner */}
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  {diagnostics.fastapiConnected
                    ? 'Python FastAPI + XGBoost Service Active'
                    : 'Python FastAPI + XGBoost Service Unavailable'}
                </h2>
                <span
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                    diagnostics.fastapiConnected
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {diagnostics.fastapiConnected ? 'FastAPI Connected' : 'Inference unavailable'}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-600 tabular-nums">
                {diagnostics.xgboostVersion}
                {totalTrees > 0
                  ? ` · ${diagnostics.numTreesEta} ETA trees + ${diagnostics.numTreesBunching} bunching trees (${totalTrees} boosters, max depth ${diagnostics.maxDepth})`
                  : ' · model details unavailable'}
                {' · '}Training source{' '}
                <span className="font-medium text-slate-800">{diagnostics.trainingSource}</span>
                {' · '}
                <span className="font-mono text-slate-700">{diagnostics.fastapiUrl}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={handleRetrain}
              disabled={retraining}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${retraining ? 'animate-spin' : ''}`} />
              {retraining ? 'Syncing XGBoost...' : 'Sync / Retrain XGBoost'}
            </button>
          </div>

          {diagnostics.inferenceError && (
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 space-y-1">
              <div>FastAPI inference error: {diagnostics.inferenceError}</div>
            </div>
          )}

          {retrainNotice && (
            <div
              className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                retrainNotice.type === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              {retrainNotice.type === 'ok' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              )}
              <span>{retrainNotice.text}</span>
            </div>
          )}
        </div>

        {/* Model Architecture Summary */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Model Architecture</div>
            <div className="mt-1 text-sm font-semibold text-slate-900">
              {diagnostics.architecture}
            </div>
            <div className="mt-1 font-mono tabular-nums text-[11px] text-slate-500">
              Training samples: ETA {diagnostics.etaTrainingSamples?.toLocaleString() ?? '—'} · bunching{' '}
              {diagnostics.bunchingTrainingSamples?.toLocaleString() ?? '—'}
              {' · '}Validation: {diagnostics.validationSource}
            </div>
            <div className="mt-1 font-mono tabular-nums text-[11px] text-slate-500">
              Artifact ETA MAE{' '}
              {diagnostics.artifactEtaMaeSec === null
                ? '—'
                : `${diagnostics.artifactEtaMaeSec.toFixed(1)}s`}
              {' · '}RMSE{' '}
              {diagnostics.artifactEtaRmseSec === null
                ? '—'
                : `${diagnostics.artifactEtaRmseSec.toFixed(1)}s`}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Live SUMO Next-Stop ETA MAE</div>
            <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-blue-700">
              {diagnostics.nextStopMaeSec !== null
                ? `${diagnostics.nextStopMaeSec.toFixed(1)}s`
                : 'Sampling…'}
            </div>
            <div className="mt-1 font-mono tabular-nums text-[11px] text-emerald-700 font-medium">
              {diagnostics.evaluatedArrivals} live stop crossings · Kalman α={diagnostics.onlineKalmanGain}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Buskit Stop q-Factor &amp; Links</div>
            <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-slate-900">
              {(diagnostics.avgQFactor * 100).toFixed(1)}%
            </div>
            <div className="mt-1 font-mono tabular-nums text-[11px] text-slate-500">
              {diagnostics.linkSpeedCoveragePct}% link speed window active
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Live SUMO Bunching Accuracy</div>
            <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-slate-900">
              {diagnostics.bunchingAccuracyPct !== null
                ? `${diagnostics.bunchingAccuracyPct}%`
                : 'Sampling…'}
            </div>
            <div className="mt-1 font-mono tabular-nums text-[11px] text-slate-500">
              {diagnostics.bunchingEvaluatedCount} checks · Terminus MAE not measured
            </div>
          </div>
        </div>

        {/* Smooth Spline MAE Comparison + Feature Weights */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Live Prediction Error Spline: FastAPI XGBoost vs. Static GTFS
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Evaluated continuously as buses cross Casablanca stops
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs">
                <span className="inline-flex items-center gap-1.5 text-slate-700">
                  <span className="h-2.5 w-2.5 rounded-sm bg-blue-600" />
                  XGBoost Predictor
                </span>
                <span className="inline-flex items-center gap-1.5 text-slate-700">
                  <span className="h-2.5 w-2.5 rounded-sm bg-slate-400" />
                  Static Schedule
                </span>
              </div>
            </div>

            <div className="mt-3 w-full">
              <SplineAreaChart
                series={maeSeries}
                xLabels={xLabels}
                height={220}
                leftUnit="s"
                leftMaxFloor={35}
              />
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-sm font-semibold text-slate-900">
              XGBoost Feature Importance
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              FastAPI-reported XGBoost feature importance
            </p>
            <div className="mt-4 space-y-3">
              {diagnostics.featureWeights.length === 0 && (
                <p className="text-xs text-slate-500">
                  Feature importance is not reported by FastAPI.
                </p>
              )}
              {diagnostics.featureWeights.map((fw) => (
                <div key={fw.name}>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700">{fw.name}</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900">
                      {Math.round(fw.weight * 100)}%
                    </span>
                  </div>
                  <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-blue-600"
                      style={{ width: `${Math.round(fw.weight * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Live Predicted-vs-Actual Stop Crossing Audit Log */}
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Live Predicted-vs-Actual Stop Arrival Audit
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Each row compares the prior XGBoost forecast against actual measured stop arrival time ({diagnostics.evaluatedArrivals} total verified crossings)
              </p>
            </div>
          </div>

          {diagnostics.recentAudits.length === 0 ? (
            <div className="mt-3 rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-4 py-6 text-center text-xs text-slate-500">
              Waiting for the next live bus stop crossing to verify forecast vs. actual arrival…
            </div>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 font-medium">Bus</th>
                    <th className="py-2 font-medium">Stop</th>
                    <th className="py-2 font-medium text-right">Predicted</th>
                    <th className="py-2 font-medium text-right">Actual</th>
                    <th className="py-2 font-medium text-right">ML Error</th>
                    <th className="py-2 font-medium text-right">Schedule Error</th>
                    <th className="py-2 font-medium text-right">Bunch Pred / Actual</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {diagnostics.recentAudits.map((aud) => (
                    <tr
                      key={aud.id}
                      onClick={() => onSelectBus(aud.busId)}
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="py-2 font-mono tabular-nums font-semibold text-blue-700 whitespace-nowrap">
                        {aud.fleetCode} · {aud.routeShortName}
                      </td>
                      <td className="py-2 text-slate-700 max-w-[190px] truncate">
                        {aud.stopName}
                      </td>
                      <td className="py-2 font-mono tabular-nums text-right text-slate-600">
                        {formatSec(aud.predictedArrivalSimSec)}
                      </td>
                      <td className="py-2 font-mono tabular-nums text-right font-medium text-slate-900">
                        {formatSec(aud.actualArrivalSimSec)}
                      </td>
                      <td
                        className={`py-2 font-mono tabular-nums text-right font-semibold ${
                          aud.mlErrorSec <= 12
                            ? 'text-emerald-700'
                            : aud.mlErrorSec <= 25
                            ? 'text-amber-700'
                            : 'text-red-700'
                        }`}
                      >
                        {aud.mlErrorSec.toFixed(1)}s
                      </td>
                      <td className="py-2 font-mono tabular-nums text-right text-slate-500">
                        {aud.baselineErrorSec.toFixed(1)}s
                      </td>
                      <td className="py-2 font-mono tabular-nums text-right whitespace-nowrap">
                        <span className="text-slate-700">{aud.predictedBunchProb}%</span>
                        <span className="mx-1 text-slate-300">/</span>
                        <span
                          className={`font-semibold ${
                            aud.wasBunched ? 'text-red-700' : 'text-emerald-700'
                          }`}
                        >
                          {aud.wasBunched ? 'Bunched' : 'Nominal'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Fleet-wide Live ML Prediction Table */}
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">
            Fleet-Wide Live Next-Stop &amp; Terminus Forecasts
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 font-medium">Bus</th>
                  <th className="py-2 font-medium">Corridor</th>
                  <th className="py-2 font-medium">Next Stop</th>
                  <th className="py-2 font-medium text-right">Link Speed</th>
                  <th className="py-2 font-medium text-right">q-Impact</th>
                  <th className="py-2 font-medium text-right">ML Next ETA</th>
                  <th className="py-2 font-medium text-right">ML Terminus ETA</th>
                  <th className="py-2 font-medium text-right">Bunching Model Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {buses.map((b) => (
                  <tr
                    key={b.busId}
                    onClick={() => onSelectBus(b.busId)}
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="py-2 font-mono tabular-nums font-semibold text-blue-700">
                      {b.fleetCode}
                    </td>
                    <td className="py-2 text-slate-700">{b.routeShortName}</td>
                    <td className="py-2 text-slate-700 max-w-[190px] truncate">
                      {b.nextStopName}
                    </td>
                    <td className="py-2 font-mono tabular-nums text-right text-slate-700">
                      {b.predictions.linkSpeedKmh} km/h
                    </td>
                    <td className="py-2 font-mono tabular-nums text-right text-amber-700">
                      +{b.predictions.stopQImpactSec}s
                    </td>
                    <td className="py-2 font-mono tabular-nums text-right font-semibold text-slate-900">
                      {formatSec(b.predictions.nextStopEtaSec)}
                      {b.predictions.nextStopCi90Sec === null
                        ? ' · uncertainty unavailable'
                        : ` ±${b.predictions.nextStopCi90Sec}s`}
                    </td>
                    <td className="py-2 font-mono tabular-nums text-right text-slate-700">
                      {formatSec(b.predictions.terminusEtaSec)}
                    </td>
                    <td
                      className={`py-2 font-mono tabular-nums text-right font-semibold ${
                        b.predictions.bunchingProbability !== null &&
                        b.predictions.bunchingProbability >= 65
                          ? 'text-red-700'
                          : b.predictions.bunchingProbability !== null &&
                            b.predictions.bunchingProbability >= 38
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {b.predictions.bunchingProbability === null
                        ? 'Unavailable'
                        : `${b.predictions.bunchingProbability}%`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
