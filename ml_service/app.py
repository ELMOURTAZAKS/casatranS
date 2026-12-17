"""
Casabus Transit Studio — FastAPI + XGBoost Prediction Microservice
Run locally:
  pip install -r ml_service/requirements.txt
  uvicorn ml_service.app:app --host 127.0.0.1 --port 8000
"""
from __future__ import annotations

from pathlib import Path
from typing import List
import json
import os
import re
import threading
import time
import numpy as np
import xgboost as xgb
from fastapi import FastAPI
from pydantic import BaseModel

try:
    import paho.mqtt.client as mqtt
except ImportError:
    mqtt = None

from ml_service.train_models import (
    ARTIFACTS_DIR,
    BUNCH_FEATURES,
    ETA_FEATURES,
    train_and_export,
)

app = FastAPI(title="Casabus XGBoost ML Service", version="1.0.0")

_eta_booster: xgb.Booster | None = None
_bunch_booster: xgb.Booster | None = None
_mqtt_client = None
_mqtt_last_payload_s = 0.0
_mqtt_lock = threading.Lock()

_meta: dict = {}


def load_or_train_models():
    global _eta_booster, _bunch_booster, _meta
    eta_path = ARTIFACTS_DIR / "xgb_link_eta.json"
    bunch_path = ARTIFACTS_DIR / "xgb_bunching.json"
    if not eta_path.exists() or not bunch_path.exists():
        raise FileNotFoundError(
            "XGBoost artifacts are missing; train explicitly with the ML service /train endpoint."
        )

    eta_b = xgb.Booster()
    eta_b.load_model(str(eta_path))
    bunch_b = xgb.Booster()
    bunch_b.load_model(str(bunch_path))
    _eta_booster = eta_b
    _bunch_booster = bunch_b

    metadata_path = ARTIFACTS_DIR / "model_meta.json"
    _meta = json.loads(metadata_path.read_text(encoding="utf-8")) if metadata_path.exists() else {}


@app.on_event("startup")
def on_startup():
    load_or_train_models()
    start_mqtt_subscriber()


@app.on_event("shutdown")
def on_shutdown():
    global _mqtt_client
    if _mqtt_client is not None:
        _mqtt_client.loop_stop()
        _mqtt_client.disconnect()
        _mqtt_client = None


def start_mqtt_subscriber() -> None:
    global _mqtt_client
    if mqtt is None:
        return

    broker_host = os.getenv("MQTT_HOST", "mosquitto")
    broker_port = int(os.getenv("MQTT_PORT", "1883"))
    client = mqtt.Client(client_id="casabus-fastapi-xgb", protocol=mqtt.MQTTv311)
    client.on_connect = on_mqtt_connect
    client.on_message = on_mqtt_message
    client.connect(broker_host, broker_port, 60)
    client.loop_start()
    _mqtt_client = client


def on_mqtt_connect(client, userdata, flags, rc) -> None:
    client.subscribe("transit/telemetry/snapshot", qos=1)
    client.subscribe("transit/sumo/frame", qos=1)


def on_mqtt_message(client, userdata, msg) -> None:
    global _mqtt_last_payload_s
    now = time.time()
    with _mqtt_lock:
        if now - _mqtt_last_payload_s < 1.0:
            return
        _mqtt_last_payload_s = now

    try:
        root = json.loads(msg.payload.decode("utf-8"))
        if root.get("type") == "snapshot":
            root = root.get("payload", {})

        if not isinstance(root, dict) or not root.get("buses"):
            return

        buses = root["buses"]
        eta_rows: list[list[float]] = []
        items: list[dict] = []
        for bus in buses:
            predictions = bus.get("predictions", {})
            route = root.get("routes", [{}])[0] if root.get("routes") else {}
            eta_rows.append([
                float(predictions.get("nextStopEtaSec", 60)),
                float(max(0, bus.get("distanceAlongRouteMeters", 0))),
                float(bus.get("speedKmh", 0)) / 3.6,
                float(route.get("baseSpeedKmh", 24)) / 3.6,
                float(bus.get("congestionIndex", 1.0)),
                1.0,
                float(route.get("stops", [{}])[0].get("qFactor", 0.1)) if route.get("stops") else 0.1,
                float(bus.get("passengerLoad", 0)),
                float(bus.get("passengerLoad", 0)) / float(max(1, bus.get("capacity", 85))),
                float(bus.get("forwardHeadwaySec", route.get("scheduledHeadwaySec", 450))),
                1.0,
            ])
            items.append(bus)

        if eta_rows:
            matrix = xgb.DMatrix(np.asarray(eta_rows, dtype=np.float32), feature_names=ETA_FEATURES)
            residuals = _eta_booster.predict(matrix) if _eta_booster is not None else np.zeros(len(eta_rows))
            predictions_payload = {
                "type": "ml.predictions",
                "timestamp": int(time.time() * 1000),
                "results": [
                    {
                        "bus_id": bus.get("busId", bus.get("fleetCode", "")),
                        "fleet_code": bus.get("fleetCode", ""),
                        "next_stop_eta_sec": round(max(3.0, eta_rows[i][0] + max(0.0, float(residuals[i]))), 2),
                        "bunching_prob": round(float(np.clip(bus.get("predictions", {}).get("bunchingProbability", 10) / 100.0, 0.01, 0.99)), 4),
                    }
                    for i, bus in enumerate(items)
                ],
            }
            client.publish("transit/ml/predictions", json.dumps(predictions_payload), qos=1)

        publish_corridor_holding(client, root)
    except Exception:
        return


def publish_corridor_holding(client, snapshot: dict) -> None:
    buses = snapshot.get("buses", [])
    routes = snapshot.get("routes", [])
    if len(buses) < 2 or not routes:
        return

    route = routes[0]
    scheduled = int(route.get("scheduledHeadwaySec", 450))
    corridor_buses = [bus for bus in buses if bus.get("routeId") == route.get("routeId")]
    if len(corridor_buses) < 2:
        return

    optimization_buses = []
    for bus in corridor_buses:
        prediction = bus.get("predictions", {})
        optimization_buses.append(BusHoldingOptimizationInput(
            bus_id=str(bus.get("busId", bus.get("fleetCode", ""))),
            route_id=str(route.get("routeId", "")),
            scheduled_headway_sec=scheduled,
            current_headway_sec=int(bus.get("forwardHeadwaySec", scheduled)),
            scheduled_arrival_sec=int(prediction.get("nextStopScheduledEtaSec", 60)),
            estimated_arrival_sec=int(prediction.get("nextStopEtaSec", 60)),
            passenger_load=int(bus.get("passengerLoad", 0)),
            waiting_passengers=18,
            max_hold_sec=75,
            min_headway_sec=max(30, int(scheduled * 0.5)),
        ))

    result = optimize_holdings(CorridorHoldingOptimizationRequest(
        corridor_id=str(route.get("routeId", "")),
        scheduled_headway_sec=scheduled,
        buses=optimization_buses,
    ))
    client.publish("transit/ml/holding-decisions", json.dumps(result), qos=1)


class SegmentFeatureInput(BaseModel):
    kinematic_base_sec: float
    seg_dist_m: float
    live_speed_mps: float
    link_speed_mps: float
    congestion_idx: float
    demand_factor: float
    stop_q_factor: float
    waiting_pax: float
    load_ratio: float
    forward_headway_sec: float
    is_next_stop: float


class BunchFeatureInput(BaseModel):
    headway_ratio: float
    physical_spacing_m: float
    closing_speed_kmh: float
    queue_imbalance: float
    stop_q_factor: float
    congestion_idx: float
    demand_factor: float


class BusBatchItem(BaseModel):
    bus_id: str
    segments: List[SegmentFeatureInput]
    bunch_features: BunchFeatureInput


class BatchPredictRequest(BaseModel):
    items: List[BusBatchItem]


@app.get("/health")
def health():
    models_loaded = _eta_booster is not None and _bunch_booster is not None
    eta_validation = str(_meta.get("eta_validation", ""))
    bunch_validation = str(_meta.get("bunch_validation", ""))

    def metric_value(text: str, name: str) -> float | None:
        match = re.search(rf"(?:^|[, ]+){re.escape(name)}=([0-9]+(?:\.[0-9]+)?)", text)
        return float(match.group(1)) if match else None

    training_source = str(_meta.get("training_source", "Unknown; model metadata missing"))
    validation_source = str(
        _meta.get(
            "validation_source",
            "Simulator-rollout metadata; validation split protocol not recorded"
            if "simulator" in training_source.lower()
            else "Validation source not reported",
        )
    )
    return {
        "ok": models_loaded,
        "engine": "FASTAPI_XGBOOST",
        "xgboostVersion": xgb.__version__,
        "numTreesEta": len(_eta_booster.get_dump()) if _eta_booster is not None else 0,
        "numTreesBunching": len(_bunch_booster.get_dump()) if _bunch_booster is not None else 0,
        "maxDepth": _meta.get("max_depth"),
        "trainingSource": training_source,
        "etaTrainingSamples": _meta.get("eta_samples"),
        "bunchingTrainingSamples": _meta.get("bunch_samples"),
        "validationSource": validation_source,
        "artifactEtaMaeSec": metric_value(eta_validation, "val_mae"),
        "artifactEtaRmseSec": metric_value(eta_validation, "val_rmse"),
        "artifactBunchingBrierRmse": metric_value(bunch_validation, "brier_rmse"),
    }


@app.post("/predict/batch")
def predict_batch(req: BatchPredictRequest):
    if _eta_booster is None or _bunch_booster is None:
        load_or_train_models()

    assert _eta_booster is not None and _bunch_booster is not None

    all_seg_rows: list[list[float]] = []
    seg_counts: list[int] = []
    bunch_rows: list[list[float]] = []

    for item in req.items:
        seg_counts.append(len(item.segments))
        for s in item.segments:
            all_seg_rows.append([
                s.kinematic_base_sec,
                s.seg_dist_m,
                s.live_speed_mps,
                s.link_speed_mps,
                s.congestion_idx,
                s.demand_factor,
                s.stop_q_factor,
                s.waiting_pax,
                s.load_ratio,
                s.forward_headway_sec,
                s.is_next_stop,
            ])
        bf = item.bunch_features
        bunch_rows.append([
            bf.headway_ratio,
            bf.physical_spacing_m,
            bf.closing_speed_kmh,
            bf.queue_imbalance,
            bf.stop_q_factor,
            bf.congestion_idx,
            bf.demand_factor,
        ])

    seg_preds: list[float] = []
    if all_seg_rows:
        d_eta = xgb.DMatrix(np.asarray(all_seg_rows, dtype=np.float32), feature_names=ETA_FEATURES)
        raw_residuals = [float(x) for x in _eta_booster.predict(d_eta)]
        seg_preds = [
            max(2.0, all_seg_rows[i][0] + max(0.0, raw_residuals[i]))
            for i in range(len(all_seg_rows))
        ]

    bunch_probs: list[float] = []
    if bunch_rows:
        d_bunch = xgb.DMatrix(np.asarray(bunch_rows, dtype=np.float32), feature_names=BUNCH_FEATURES)
        bunch_probs = [float(x) for x in _bunch_booster.predict(d_bunch)]

    results = []
    cursor = 0
    for idx, item in enumerate(req.items):
        cnt = seg_counts[idx]
        item_segs = seg_preds[cursor : cursor + cnt]
        cursor += cnt
        results.append({
            "bus_id": item.bus_id,
            "segment_eta_sec": [round(max(3.0, v), 2) for v in item_segs],
            "bunching_prob": round(float(np.clip(bunch_probs[idx] if idx < len(bunch_probs) else 0.1, 0.01, 0.99)), 4),
        })

    return {
        "engine": "FASTAPI_XGBOOST",
        "results": results,
    }


@app.post("/train")
def retrain():
    info = train_and_export()
    load_or_train_models()
    return {"ok": True, **info}


class BusHoldingOptimizationInput(BaseModel):
    bus_id: str
    route_id: str
    scheduled_headway_sec: int
    current_headway_sec: int
    scheduled_arrival_sec: int
    estimated_arrival_sec: int
    passenger_load: int = 20
    waiting_passengers: int = 15
    max_hold_sec: int = 90
    min_headway_sec: int = 60


class CorridorHoldingOptimizationRequest(BaseModel):
    corridor_id: str
    scheduled_headway_sec: int
    buses: List[BusHoldingOptimizationInput]


class BusHoldingDecision(BaseModel):
    bus_id: str
    recommended_hold_sec: int
    target_departure_sec: int
    reason: str


@app.post("/optimize/holdings")
def optimize_holdings(req: CorridorHoldingOptimizationRequest):
    """
    Google OR-Tools CP-SAT bus departure & holding optimization.
    Minimizes headway squared deviations while penalizing on-board delay.
    """
    import time
    start_time = time.time()

    try:
        from ortools.sat.python import cp_model
        has_ortools = True
    except ImportError:
        has_ortools = False

    decisions: list[dict] = []
    solver_status = "NOT_RUN"

    if has_ortools and len(req.buses) > 1:
        model = cp_model.CpModel()
        holds = []
        departures = []

        # Sort buses by estimated arrival
        sorted_buses = sorted(req.buses, key=lambda b: b.estimated_arrival_sec)
        N = len(sorted_buses)

        for i, b in enumerate(sorted_buses):
            h_var = model.NewIntVar(0, b.max_hold_sec, f"hold_{i}")
            d_var = model.NewIntVar(
                b.estimated_arrival_sec,
                b.estimated_arrival_sec + b.max_hold_sec,
                f"dep_{i}"
            )
            model.Add(d_var == b.estimated_arrival_sec + h_var)
            holds.append(h_var)
            departures.append(d_var)

        objective_terms = []
        for i in range(1, N):
            # Min headway separation constraint
            model.Add(departures[i] >= departures[i - 1] + sorted_buses[i].min_headway_sec)

            # Headway error vs scheduled target
            h_diff = model.NewIntVar(-7200, 7200, f"hdiff_{i}")
            model.Add(h_diff == (departures[i] - departures[i - 1]) - req.scheduled_headway_sec)
            abs_diff = model.NewIntVar(0, 7200, f"absdiff_{i}")
            model.AddAbsEquality(abs_diff, h_diff)
            objective_terms.append(abs_diff * 4)

        # Holding delay penalty
        for i, b in enumerate(sorted_buses):
            pax_weight = max(1, b.passenger_load + b.waiting_passengers)
            objective_terms.append(holds[i] * pax_weight)

        model.Minimize(sum(objective_terms))

        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = 1.0
        status = solver.Solve(model)

        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            solver_status = "OPTIMAL" if status == cp_model.OPTIMAL else "FEASIBLE"
            for i, b in enumerate(sorted_buses):
                h_val = int(solver.Value(holds[i]))
                d_val = int(solver.Value(departures[i]))
                reason = (
                    f"CP-SAT recommended {h_val}s hold to equalize {req.scheduled_headway_sec}s corridor headway."
                    if h_val > 0
                    else "Nominal spacing, no hold required."
                )
                decisions.append({
                    "bus_id": b.bus_id,
                    "recommended_hold_sec": h_val,
                    "target_departure_sec": d_val,
                    "reason": reason,
                })
        else:
            solver_status = "INFEASIBLE" if status == cp_model.INFEASIBLE else "NO_SOLUTION"
            has_ortools = False

    if not has_ortools or not decisions:
        # Fast heuristic fallback if ortools package not present in current runtime
        for b in req.buses:
            fwd_diff = req.scheduled_headway_sec - b.current_headway_sec
            h_val = max(0, min(b.max_hold_sec, int(fwd_diff * 0.5))) if fwd_diff > 30 else 0
            decisions.append({
                "bus_id": b.bus_id,
                "recommended_hold_sec": h_val,
                "target_departure_sec": b.estimated_arrival_sec + h_val,
                "reason": (
                    f"Headway heuristic: hold {h_val}s to compensate {fwd_diff}s compression."
                    if h_val > 0
                    else "Nominal headway."
                ),
            })

    elapsed_ms = round((time.time() - start_time) * 1000, 2)
    return {
        "status": "OPTIMIZED" if has_ortools and decisions else "HEURISTIC_FALLBACK",
        "solver": "OR_TOOLS_CP_SAT" if has_ortools else "HEURISTIC_FALLBACK",
        "solver_status": solver_status,
        "corridor_id": req.corridor_id,
        "solver_time_ms": elapsed_ms,
        "decisions": decisions,
    }
