"""
Train real XGBoost GBDT models on Casablanca Buskit corridor & dwell trajectories
and export standard JSON model artifacts to ml_service/artifacts/.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import numpy as np
import xgboost as xgb

ARTIFACTS_DIR = Path(__file__).resolve().parent / "artifacts"
ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)

ETA_FEATURES = [
    "kinematic_base_sec",
    "seg_dist_m",
    "live_speed_mps",
    "link_speed_mps",
    "congestion_idx",
    "demand_factor",
    "stop_q_factor",
    "waiting_pax",
    "load_ratio",
    "forward_headway_sec",
    "is_next_stop",
]

BUNCH_FEATURES = [
    "headway_ratio",
    "physical_spacing_m",
    "closing_speed_kmh",
    "queue_imbalance",
    "stop_q_factor",
    "congestion_idx",
    "demand_factor",
]


def generate_training_data(n_samples: int = 8000, seed: int = 42):
    rng = np.random.default_rng(seed)

    # --- Link & Stop Travel-Time Dataset ---
    seg_dist = rng.uniform(180.0, 2600.0, n_samples)
    congestion = rng.uniform(0.95, 2.35, n_samples)
    demand = rng.choice([0.72, 1.0, 1.48, 1.65], size=n_samples)
    base_speed = rng.uniform(5.2, 8.8, n_samples)
    link_speed = np.clip(base_speed / congestion * rng.normal(1.0, 0.08, n_samples), 2.3, 12.5)
    live_speed = np.clip(link_speed * rng.normal(1.0, 0.14, n_samples), 2.0, 13.5)
    q_factor = rng.uniform(0.04, 0.18, n_samples)
    fwd_headway = rng.uniform(90.0, 950.0, n_samples)
    waiting_pax = np.clip(rng.poisson(np.maximum(1.0, q_factor * fwd_headway * 0.18 * demand)), 0, 55).astype(float)
    load_ratio = rng.uniform(0.1, 0.96, n_samples)
    is_next_stop = rng.integers(0, 2, n_samples).astype(float)

    eff_speed = np.where(
        is_next_stop > 0.5,
        0.52 * live_speed + 0.34 * link_speed + 0.14 * (base_speed / congestion),
        0.65 * link_speed + 0.35 * (base_speed / congestion),
    )
    kinematic_sec = seg_dist / np.maximum(2.2, eff_speed)
    congestion_pen = np.maximum(0.0, congestion - 1.0) * 16.5 * np.maximum(0.4, seg_dist / 1000.0)
    signal_delay = (seg_dist / 1000.0) * 8.6 * demand
    dwell_sec = np.where(
        is_next_stop > 0.5,
        0.0,
        0.55 * (3.4 + waiting_pax * 1.68 + load_ratio * 0.9)
        + 0.45 * (5.0 + q_factor * np.maximum(90.0, fwd_headway) * demand * 1.12),
    )
    y_residual = np.maximum(0.0, congestion_pen + signal_delay + dwell_sec + rng.normal(0.0, 2.0, n_samples))

    X_eta = np.column_stack([
        kinematic_sec,
        seg_dist,
        live_speed,
        link_speed,
        congestion,
        demand,
        q_factor,
        waiting_pax,
        load_ratio,
        fwd_headway,
        is_next_stop,
    ])

    # --- Bunching Risk Dataset ---
    hw_ratio = rng.uniform(0.15, 1.65, n_samples)
    spacing_m = np.clip(hw_ratio * rng.uniform(1600.0, 3200.0, n_samples) + rng.normal(0, 120, n_samples), 40.0, 5500.0)
    closing_kmh = rng.uniform(-10.0, 18.0, n_samples)
    q_imb = rng.uniform(-6.0, 24.0, n_samples)
    b_q = random_q = rng.uniform(0.04, 0.18, n_samples)
    b_cong = rng.uniform(0.95, 2.3, n_samples)
    b_dem = rng.choice([0.72, 1.0, 1.48, 1.65], size=n_samples)

    logit = (
        -2.55
        + 5.2 * np.maximum(0.0, 1.0 - hw_ratio)
        + 0.055 * np.maximum(0.0, closing_kmh)
        + 0.048 * np.maximum(0.0, q_imb)
        + b_q * 6.2
        + np.where(spacing_m < 320.0, 1.8, 0.0)
        + np.where(hw_ratio < 0.42, 1.7, 0.0)
    )
    prob = 1.0 / (1.0 + np.exp(-logit))
    y_bunch = (rng.random(n_samples) < prob).astype(int)

    X_bunch = np.column_stack([
        hw_ratio,
        spacing_m,
        closing_kmh,
        q_imb,
        b_q,
        b_cong,
        b_dem,
    ])

    return X_eta, y_residual, X_bunch, y_bunch


def load_training_data(n_samples: int = 8000, seed: int = 42):
    traj_path = ARTIFACTS_DIR / "sim_trajectories.json"
    if traj_path.exists():
        payload = json.loads(traj_path.read_text(encoding="utf-8"))
        X_eta = np.asarray(payload["X_eta"], dtype=np.float32)
        y_eta = np.asarray(payload["y_eta"], dtype=np.float32)
        X_bunch = np.asarray(payload["X_bunch"], dtype=np.float32)
        y_bunch = np.asarray(payload["y_bunch"], dtype=np.int32)
        source = payload.get("training_source", "Casabus Simulator Rollouts (20 Lines · 5 Scenarios)")
        return X_eta, y_eta, X_bunch, y_bunch, source

    X_eta, y_eta, X_bunch, y_bunch = generate_training_data(n_samples=n_samples, seed=seed)
    return X_eta, y_eta, X_bunch, y_bunch, "Casabus Kinematic Rollouts (Synthetic Fallback)"


def train_and_export(n_samples: int = 8000):
    X_eta, y_eta, X_bunch, y_bunch, training_source = load_training_data(n_samples=n_samples)

    eta_model = xgb.XGBRegressor(
        n_estimators=48,
        max_depth=4,
        learning_rate=0.12,
        subsample=0.85,
        colsample_bytree=0.9,
        objective="reg:squarederror",
        random_state=42,
    )
    eta_model.fit(X_eta, y_eta)
    eta_path = ARTIFACTS_DIR / "xgb_link_eta.json"
    eta_model.get_booster().save_model(str(eta_path))

    bunch_model = xgb.XGBClassifier(
        n_estimators=36,
        max_depth=4,
        learning_rate=0.14,
        subsample=0.85,
        colsample_bytree=0.9,
        objective="binary:logistic",
        random_state=42,
    )
    bunch_model.fit(X_bunch, y_bunch)
    bunch_path = ARTIFACTS_DIR / "xgb_bunching.json"
    bunch_model.get_booster().save_model(str(bunch_path))

    meta = {
        "eta_features": ETA_FEATURES,
        "bunch_features": BUNCH_FEATURES,
        "training_samples": int(len(X_eta) + len(X_bunch)),
        "eta_samples": int(len(X_eta)),
        "bunch_samples": int(len(X_bunch)),
        "eta_trees": 48,
        "bunch_trees": 36,
        "max_depth": 4,
        "training_source": training_source,
        "validation_source": "No independent validation is computed by this training code.",
        "xgboost_version": xgb.__version__,
    }
    (ARTIFACTS_DIR / "model_meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta


if __name__ == "__main__":
    info = train_and_export()
    print("Trained XGBoost models:", info)
