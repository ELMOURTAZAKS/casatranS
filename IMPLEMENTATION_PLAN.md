# Casabus Transit Studio - Implementation Plan

## Goal
A working georeferenced SUMO simulation of Casablanca bus network with:
- Realistic bus movement on actual roads (Google Maps)
- Controllable scenarios: passenger demand, traffic intensity, rush hour
- Adjustable simulation speed (pacing) + vehicle speed cap
- FastAPI ML service: next-stop ETA predictions + CP-SAT holding optimization
- Clean architecture: single source of truth, no duplicate logic

---

## Phase 0: Clarify Architecture (Decision Required)

### Current Confusing State
| Component | Current Role | Problem |
|-----------|-------------|---------|
| **Spring Boot** | Manifest seeder (L05), snapshot persistence, MQTT bridge, REST/WebSocket gateway | Duplicates Node's route data; unclear if it should own geometry |
| **Node Simulator (`simulatorWorker.ts`)** | Physics simulation (IDM car-following), stop dwell, bunching calc, holding policies, GTFS import, SUMO export | Does too much; bunching logic conflicts with FastAPI CP-SAT |
| **FastAPI ML (`ml_service/app.py`)** | XGBoost ETA residuals + bunching probability + CP-SAT holding optimization | Good CP-SAT, but Node also computes bunching/holding |
| **TraCI Bridge (`traci_bridge.py`)** | Runs SUMO, publishes frames, applies holds | Uses non-georeferenced pilot network |

### Proposed Clean Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                      FRONTEND (React)                           │
│  - Map (georeferenced SUMO geometry only)                       │
│  - Controls: pacing speed, vehicle speed cap, scenarios         │
│  - Commands → Spring (REST/WS)                                  │
└──────────────────────────┬──────────────────────────────────────┘
                           │ REST / WebSocket
                           ▼
┌─────────────────────────────────────────────────────────────────┐
│                   SPRING BOOT (Orchestrator)                    │
│  - Single source of truth: GTFS routes, stops, fleet            │
│  - Persists: snapshots, holding events, run history             │
│  - Routes commands: Frontend ↔ MQTT ↔ Node ↔ TraCI              │
│  - Serves manifest WITH validated georeferenced geometry        │
│  - Calls FastAPI for predictions & holding decisions            │
└──────────────────────────┬──────────────────────────────────────┘
                           │ MQTT (transit/commands/control)
                           ▼
┌─────────────────────────────────────────────────────────────────┐
│                  NODE SIMULATOR (Lightweight)                   │
│  - Subscribes to TraCI frames → updates bus positions           │
│  - Computes derived metrics: headways, spacing, congestion      │
│  - NO bunching logic, NO holding policies, NO physics           │
│  - Publishes snapshot to MQTT (transit/telemetry/snapshot)      │
│  - HTTP: GTFS import, SUMO export                               │
└──────────────────────────┬──────────────────────────────────────┘
                           │ WS (traci:frame)
                           ▼
┌─────────────────────────────────────────────────────────────────┐
│                    TRACI BRIDGE (Python)                        │
│  - Runs georeferenced SUMO (casablanca.net.xml)                 │
│  - Applies scenario edge speeds, vehicle speed caps             │
│  - Executes hold/release from Spring via MQTT                   │
│  - Publishes frames with geoReliable positions                  │
└──────────────────────────┬──────────────────────────────────────┘
                           │ HTTP (predictions, optimize/holdings)
                           ▼
┌─────────────────────────────────────────────────────────────────┐
│                    FASTAPI ML SERVICE                           │
│  - XGBoost: next-stop ETA residuals (per segment)               │
│  - XGBoost: bunching probability                                │
│  - CP-SAT: holding optimization (respects constraints)          │
│    * min headway, max hold, passenger weight                    │
│    * Returns: {bus_id, recommended_hold_sec, target_departure}  │
└─────────────────────────────────────────────────────────────────┘
```

### Key Decisions Needed
1. **Spring owns geometry** — Extend manifest to include `outboundShape`/`inboundShape`/`stops` with `geoReliable: true`. Node consumes this, removes `buildPreloadedCasablancaRoutes()`.
2. **Node becomes pure telemetry aggregator** — No physics, no bunching, no holding. Just merges TraCI frames with manifest data.
3. **FastAPI owns all optimization** — CP-SAT receives current state from Spring, returns hold decisions. Spring forwards to TraCI.
4. **Remove `server.ts` (legacy Express)** — Docker Compose is the only deployment.

---

## Phase 1: Georeferenced SUMO Network (Week 1)

### 1.1 Clip OSM PBF to Casablanca BBox
```bash
# BBox: [minLon, minLat, maxLon, maxLat] for Casablanca metro
osmium extract sumo/casablanca/morocco-latest.osm.pbf \
  -b -7.8,33.4,-7.3,33.7 \
  -o sumo/casablanca/casablanca.osm.pbf
```

### 1.2 Run Build Script (Fix GTFS Date)
```bash
# Use a valid service date from GTFS
python3 scripts/build_casablanca_sumo.py \
  --osm sumo/casablanca/casablanca.osm.pbf \
  --gtfs mdb-GTFS.zip \
  --date 20260115 \
  --out sumo/casablanca
```
Verify `sumo/casablanca/casablanca.net.xml` has `<location projParameter="..." origBoundary="..."/>`.

### 1.3 Update Docker Compose & SUMO Dockerfile
- `docker/sumo.Dockerfile`: Multi-stage build (builder runs script, runtime copies network)
- `docker-compose.yml`: `SUMO_PILOT_DIR=/app/sumo/casablanca`

### 1.4 Fix TraCI Bridge for Georeferenced Network
- `network_is_georeferenced()` will return `true`
- `make_route_geometry()` extracts lane shapes via `traci.lane.getShape()` + `traci.simulation.convertGeo()`
- Vehicle positions become `geoReliable: true` with valid lat/lng in Casablanca bbox

---

## Phase 2: Clean Architecture Refactor (Week 2)

### 2.1 Spring Boot: Extend Manifest with Geometry
**Files:** `TransitManifestService.java`, `TransitRouteEntity.java`, `L05ManifestSeeder.java`

Add to manifest response:
```json
{
  "routes": [{
    "routeId": "CAS_L05",
    "shortName": "L05",
    "outboundShape": [{"lat": 33.598, "lng": -7.612}, ...],
    "inboundShape": [{"lat": 33.541, "lng": -7.691}, ...],
    "outboundGeometryAuthority": "SUMO_LANE_GEOMETRY",
    "inboundGeometryAuthority": "SUMO_LANE_GEOMETRY",
    "stops": [{
      "stopId": "L05_S01",
      "lat": 33.59803,
      "lng": -7.612422,
      "stopsGeometryAuthority": "SUMO_LANE_GEOMETRY"
    }]
  }]
}
```

### 2.2 Node Simulator: Strip to Telemetry Aggregator
**File:** `src/server/simulator.ts` → **NEW** `src/server/telemetryAggregator.ts`

**REMOVE from simulator.ts:**
- `recomputeHeadwaysAndPredictions()` (bunching logic)
- `processStopArrival()` (dwell/boarding — TraCI handles this)
- `step()` physics loop (IDM car-following — SUMO does this)
- Holding policies (FIXED_60S, NAIVE_HEADWAY, ML_EQUALIZER)
- `applyHold()`, `releaseHold()` (TraCI executes holds)
- Passenger accumulation (SUMO handles via TraCI parameters)
- Bunching trend, time-space history, KPIs (frontend computes from snapshot)

**KEEP:**
- `ingestTraciFrame()` → updates bus positions from TraCI
- `getSnapshot()` → merges manifest routes + TraCI vehicles → snapshot
- `loadCanonicalManifest()` → stores manifest routes (with geometry)
- `syncFastApiMl()` → calls FastAPI for predictions
- HTTP endpoints: GTFS import, SUMO export

### 2.3 FastAPI: Enhance CP-SAT with Real Constraints
**File:** `ml_service/app.py` — `optimize_holdings()` already good, needs:
- Input: current snapshot (buses with position, headway, passenger load, next stop)
- Constraints from Spring config: `min_headway_sec`, `max_hold_sec`, `scheduled_headway_sec`
- Output: hold decisions per bus

### 2.4 Spring: Call FastAPI for Predictions & Holding
**New Service:** `FastApiOptimizationClient.java` (already exists, wire it up)
- On snapshot received from Node → call `/predict/batch` + `/optimize/holdings`
- Forward hold decisions to MQTT `transit/commands/control` → TraCI

---

## Phase 3: Frontend Controls & UX (Week 3)

### 3.1 Separate Pacing Speed vs Vehicle Speed Cap
**File:** `src/App.tsx` — Simulation Controls section

```tsx
// Current: "Simulation Speed" [1x, 2x, 5x, 10x] → pacing multiplier
// ADD: "Max Bus Speed (km/h)" [15, 25, 35, 45, 55] → vehicle speed cap

const SPEED_CAP_OPTIONS = [15, 25, 35, 45, 55]; // km/h
const [vehicleSpeedCap, setVehicleSpeedCap] = useState(35);

// Send both to Spring
const setSpeed = (multiplier) => sendCommand({ type: 'sim:setSpeed', speedMultiplier: multiplier });
const setVehicleSpeedCap = (cap) => sendCommand({ type: 'sim:setVehicleSpeedCap', speedCapKmh: cap });
```

### 3.2 TraCI Bridge: Apply Vehicle Speed Cap
**File:** `sumo/traci_bridge.py` — New command type

```python
elif command_type == "sim:setVehicleSpeedCap":
    speed_cap = max(5.0, min(60.0, float(command.get("speedCapKmh", 35))))  # km/h
    speed_cap_mps = speed_cap / 3.6
    for veh_id in traci.vehicle.getIDList():
        traci.vehicle.setMaxSpeed(veh_id, speed_cap_mps)
    message = f"Vehicle speed cap set to {speed_cap} km/h"
```

Also update `apply_scenario_to_edges()` to respect cap: `edge_speed = min(scenario_limit / intensity, speed_cap_mps)`.

### 3.3 Scenario Controls Work End-to-End
Fix scenario name mismatch (Phase 1.4). Test each:
- `NORMAL_FLOW` → 40 km/h
- `RAIN_SLOWDOWN` → 25 km/h
- `DOWNTOWN_GRIDLOCK` → 15 km/h
- `CORRIDOR_INCIDENT` → 10 km/h on affected edges
- `HUB_EVENT_SURGE` → higher passenger demand at control stops

---

## Phase 4: Validation & Cleanup (Week 4)

### 4.1 Verify Map Renders
- Both outbound/inbound polylines visible on Google Maps
- Bus markers move along actual roads (geoReliable=true)
- Stop markers appear at correct locations

### 4.2 Verify Bunching + Holding Flow
1. Run simulation → buses bunch naturally
2. FastAPI CP-SAT returns hold decisions
3. Spring forwards to TraCI → buses hold at stops
4. Headways equalize → bunching resolves

### 4.3 Remove Dead Code
- `server.ts` (legacy Express)
- `src/server/simulator.ts` (replace with `telemetryAggregator.ts`)
- `src/server/casablancaRoadRoutes.ts` (preloaded routes — Spring owns now)
- `src/server/gtfsData.ts` (projection logic — Spring/GTFS import handles)
- `src/server/sumoNetwork.ts`, `sumoExporter.ts` (if not used)
- Pilot network files (`sumo/pilot/`)

### 4.4 Add Integration Test
Script that:
1. Starts Docker stack
2. Waits for health checks
3. Sends `sim:setRunning=true`
4. Verifies snapshot has geoReliable buses
5. Sends `control:applyHold` → verifies bus holds
6. Checks FastAPI predictions returned

---

## File Mapping: What to Delete / Keep / Create

| File | Action | Reason |
|------|--------|--------|
| `server.ts` | **DELETE** | Legacy Express dev server |
| `src/server/simulator.ts` | **DELETE** | Physics/bunching/holding → remove |
| `src/server/telemetryAggregator.ts` | **CREATE** | Lightweight frame ingestion + snapshot |
| `src/server/casablancaRoadRoutes.ts` | **DELETE** | Preloaded routes → Spring owns |
| `src/server/gtfsData.ts` | **DELETE** | Projection logic → GTFS import in Spring |
| `src/server/sumoNetwork.ts` | **DELETE** | SUMO graph compilation → not needed |
| `src/server/sumoExporter.ts` | **KEEP** | SUMO export for GTFS/SUMO studio |
| `src/server/xgbTreeEvaluator.ts` | **DELETE** | Local XGBoost → FastAPI owns |
| `src/server/mlPredictor.ts` | **DELETE** | Local predictor → FastAPI owns |
| `sumo/pilot/` | **DELETE** | Non-georeferenced pilot |
| `sumo/casablanca/casablanca.osm.xml` | **DELETE** | Corrupted HTML file |
| `scripts/build_casablanca_sumo.py` | **KEEP** | Build georeferenced network |
| `backend-spring/.../L05ManifestSeeder.java` | **MODIFY** | Seed with geometry from built network |
| `ml_service/app.py` | **KEEP+ENHANCE** | CP-SAT + XGBoost (already good) |

---

## Command Contract (Frontend → Spring → MQTT → Node/TraCI)

### Frontend Commands (useTransitStream.ts)
```typescript
// Existing
sim:setRunning, sim:setSpeed, sim:setDemand, sim:setScenario, 
sim:setTrafficIntensity, sim:reset, sim:perturb, sim:surgeStop,
control:setAutoEqualize, control:setHoldingPolicy,
control:applyHold, control:releaseHold, sim:setSourceMode

// NEW
sim:setVehicleSpeedCap { speedCapKmh: number }
```

### Spring → MQTT (transit/commands/control)
```json
{ "type": "traci:speed", "speedMultiplier": 2 }           // pacing
{ "type": "traci:vehicleSpeedCap", "speedCapMps": 9.72 }  // vehicle cap (35 km/h)
{ "type": "traci:scenario", "scenario": "RAIN_SLOWDOWN" }
{ "type": "traci:intensity", "intensity": 1.5 }
{ "type": "control:applyHold", "busId": "L05-01", "holdSec": 30, "stopName": "Stop 3" }
{ "type": "control:releaseHold", "busId": "L05-01" }
```

### TraCI Bridge Commands (apply_command)
Add `traci:vehicleSpeedCap` handling.

---

## Success Criteria

| Criterion | Verification |
|-----------|--------------|
| Map shows routes on real roads | Google Maps polylines match OSM |
| Buses move at controlled speed | Vehicle speed cap respected (GPS trace) |
| Scenarios change behavior | Rain → slower; Gridlock → much slower |
| Bunching detected per direction | Opposite buses at terminus not "bunched" |
| CP-SAT holds reduce bunching | Headway CV decreases after holds |
| FastAPI predictions accurate | Next-stop MAE < 30s |
| No duplicate logic | Single bunching/holding in FastAPI |
| Clean dev/prod parity | `docker compose up` = only way to run |

---

## Questions for You Before Starting

1. **Confirm architecture**: Spring owns geometry + persistence + orchestration; Node = telemetry aggregator; FastAPI = all ML/optimization?
2. **GTFS date**: What service date should `build_casablanca_sumo.py` use? (Need a date with full service in `mdb-GTFS.zip`)
3. **Map provider**: Keep Google Maps, or add OSM/Leaflet fallback for offline dev?
4. **Spring Boot scope**: Should it also serve the frontend static files (replace Nginx), or keep Nginx?
5. **Immediate priority**: Start with Phase 1 (georeferenced SUMO) or Phase 2 (architecture cleanup)?

---

*Ready to execute Phase 1 when you confirm. The georeferenced network is the blocker for everything else.*