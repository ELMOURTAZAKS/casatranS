# Casabus Transit Studio - Code Review

## Executive Summary

The project is a sophisticated multi-service stack for simulating Casablanca's bus network using SUMO, with a React frontend, Spring Boot orchestrator, Node.js simulator worker, Python TraCI bridge, and FastAPI ML service. **The core issue is architectural**: the SUMO network is not georeferenced, so the frontend correctly refuses to render unverified geometry. The "bug mess" stems from multiple disconnected data paths, duplicated logic, and a pilot network that cannot satisfy the frontend's validation gates.

---

## Critical Issues (Blocking Production)

### 1. SUMO Network Is Not Georeferenced — Map Shows Nothing
**Files:** `sumo/pilot/nodes.nod.xml`, `sumo/pilot/edges.edg.xml`, `sumo/traci_bridge.py:279-294`

The pilot network uses local Cartesian coordinates (0,0 → 1500,0) with **no geographic projection**:
```xml
<!-- nodes.nod.xml -->
<node id="n0" x="0.0" y="0.0"/>
<node id="n1" x="500.0" y="0.0"/>
```

`traci_bridge.py:network_is_georeferenced()` correctly detects this and returns `false`. The frontend (`CasablancaMap.tsx:390-405`, `App.tsx:156-163`) **requires** `SUMO_LANE_GEOMETRY` authority for both directions before rendering anything. Since the pilot network fails this check, the map displays "Verified SUMO route geometry unavailable" — no lines, no buses, no stops.

**Fix:** Run `scripts/build_casablanca_sumo.py` with the valid OSM PBF (`sumo/casablanca/morocco-latest.osm.pbf`) and GTFS (`mdb-GTFS.zip`) to produce a georeferenced `casablanca.net.xml`. Update `docker-compose.yml` SUMO service to use this network instead of `/app/sumo/pilot`.

---

### 2. Build Script Exists But Is Not Wired Into Deployment
**Files:** `scripts/build_casablanca_sumo.py`, `docker-compose.yml:101-129`, `docker/sumo.Dockerfile`

The build script correctly uses `netconvert` + `gtfs2pt.py` to create a georeferenced network from OSM + GTFS. However:
- Docker Compose SUMO service mounts `SUMO_PILOT_DIR=/app/sumo/pilot` (the non-georeferenced pilot)
- `sumo/casablanca/casablanca.osm.xml` is an **HTML error page**, not OSM XML
- The valid 234 MB `morocco-latest.osm.pbf` sits unused

**Fix:** 
1. Clip the PBF to Casablanca bbox (e.g., using `osmium extract`)
2. Add a build stage in `docker/sumo.Dockerfile` that runs `build_casablanca_sumo.py`
3. Point `SUMO_PILOT_DIR` to the built output

---

### 3. Bunching Calculation Conflates Opposite Directions
**Files:** `src/server/simulator.ts:255-259, 1197-1212`, `src/components/QuickBunchingChart.tsx`

`getLoopProgressMeters()` maps inbound progress to `2*totalLen - distance`, causing opposite-direction buses near a terminus to appear artificially close:
```typescript
// At outbound terminus (distance ≈ totalLen):
// Outbound bus progress = totalLen - ε
// Inbound bus progress = 2*totalLen - (totalLen - ε) = totalLen + ε
// Gap = 2ε (should be ~totalLen)
```

This corrupts: `physicalSpacingMeters`, `forwardHeadwaySec`, `isSpacingBunched`, `bunchingStatus`, predictions, holding decisions, and KPIs. The 1-D corridor chart (`QuickBunchingChart`) has the same bug — it never checks direction.

**Fix:** Compute bunching **per (routeId, direction)** group using directed distance along the route.

---

### 4. Spring Boot and Node Simulator Duplicate Canonical Data
**Files:** `backend-spring/src/main/java/.../L05ManifestSeeder.java`, `src/server/gtfsData.ts:394-455`, `src/server/simulator.ts:174-193`

Two independent sources of truth for routes/stops/fleet:
| | Spring Boot | Node Simulator |
|--|-------------|----------------|
| Route geometry | DB (seeded from `L05ManifestSeeder`) | `buildPreloadedCasablancaRoutes()` (hardcoded in `casablancaRoadRoutes.ts`) |
| Fleet assignments | DB (seeded) | Manifest from Spring at runtime |
| Stop coordinates | DB | Projected onto preloaded shape |

Spring seeds L05 on startup; Node fetches manifest from Spring but **replaces route geometry with its own preloaded version** (`loadCanonicalManifest` at line 174-193). If they drift, the frontend shows Spring's route IDs but Node's geometry.

**Fix:** Single source of truth. Either:
- Spring owns geometry → Node uses Spring's shapes (extend manifest with geoReliable shapes), OR
- Node owns geometry → Spring becomes pure persistence/manifest API

---

### 5. Speed Multiplier ≠ Bus Speed (UI Misleads Users)
**Files:** `src/App.tsx:306-327`, `src/server/simulator.ts:100-106, 117-122`, `sumo/traci_bridge.py:38, 545-547`

The UI shows "Simulation Speed" with buttons `[1x, 2x, 5x, 10x]`. Users expect this to control **bus velocity**. Actually:
- It's a **pacing multiplier**: how many SUMO steps per wall-clock second
- At `1x`: 1 simulation second ≈ 1 real second (real-time pacing)
- Bus `maxSpeed = 11.11 m/s ≈ 40 km/h` (defined in `routes.rou.xml` and `edges.edg.xml`)
- Changing multiplier makes simulation run faster/slower, **not buses slower/faster**

User wants "somewhat slow by default" — this needs a **vehicle speed cap** (e.g., `traci.vehicle.setMaxSpeed` or edge `setMaxSpeed`), separate from pacing.

---

## High Severity Issues

### 6. Stop Geometry Authority Never Satisfied
**Files:** `src/components/CasablancaMap.tsx:440-442`, `src/shared/types.ts:72`

Frontend requires `stopsGeometryAuthority === 'SUMO_LANE_GEOMETRY'` to render stops. The current manifest (`TransitManifestService.java`) and TraCI bridge (`make_route_geometry`) **never provide stop geometry authority**. Even if routes become georeferenced, stops remain hidden.

---

### 7. Scenario Name Mismatch Between Frontend and TraCI Bridge
**Files:** `src/App.tsx:31-37`, `sumo/traci_bridge.py:232-238`

| Frontend (`TrafficScenario`) | TraCI Bridge (`apply_scenario_to_edges`) |
|--|--|
| `NORMAL_FLOW` | `NORMAL_FLOW` ✓ |
| `DOWNTOWN_GRIDLOCK` | **missing** |
| `HUB_EVENT_SURGE` | **missing** |
| `RAIN_SLOWDOWN` | `RAIN_JAM` (name diff) |
| `CORRIDOR_INCIDENT` | `ACCIDENT` / `ROAD_CLOSURE` (name diff) |

Commands from frontend for `DOWNTOWN_GRIDLOCK`/`HUB_EVENT_SURGE` will be ignored by SUMO bridge.

---

### 8. TraCI Bridge Passenger Model Is Random, Not Data-Driven
**Files:** `sumo/traci_bridge.py:246-277`

`update_random_passengers()` uses `random.randint()` for boarding/alighting/waiting, loosely scaled by `demand_factor`. It ignores:
- Actual GTFS stop arrival rates (`arrivalRatePaxPerMin` in manifest)
- Stop-level `qFactor` and dwell models from Node simulator
- Per-stop control point logic

SUMO vehicles get synthetic passenger loads uncorrelated with the simulator's stop model.

---

### 9. Local Dev (`npm run dev`) vs Docker Paths Diverge
**Files:** `server.ts`, `src/server/simulatorWorker.ts`, `FRONTEND_ARCHITECTURE.md:45-48`

| | `npm run dev` (Express) | Docker Compose |
|--|--|--|
| Simulator | Embedded in `server.ts` | Separate `simulatorWorker.ts` |
| API/WebSocket | Direct Express | Nginx → Spring (REST/WS) + Node (`/ws/traci`) |
| Snapshot source | Local `BusNetworkSimulator` | Node → MQTT → Spring → WS |
| GTFS import | Local | Via simulator worker HTTP |

Behavior differences make local testing unreliable for production.

---

### 10. MQTT + WebSocket + HTTP Triple Path Is Over-Engineered
**Files:** `docker-compose.yml`, `src/server/simulatorWorker.ts:64-101`, `backend-spring/.../TelemetryIngestionService.java`

Data flow:
```
React → Nginx → Spring (REST/WS) → MQTT → Node → TraCI → SUMO
                      ↓
                   MongoDB (snapshots)
                      ↓
                   React (WS snapshot)
```
AND separately:
```
SUMO → TraCI → Node → MQTT (transit/sumo/frame) → Spring → React (WS sumo_frame)
```

React merges raw `sumo_frame` into snapshot (`useTransitStream.ts:158-186`). Two parallel telemetry paths for the same data. Spring retains snapshots but Node produces them.

---

## Medium Severity Issues

### 11. Inbound Geometry Synthesized by Reversal, Not Real Data
**Files:** `src/server/gtfsData.ts:432-434`

```typescript
const inboundShape = enrichShapeDistances(
  [...shape].reverse().map(...)   // <-- Just reverses outbound!
).shape;
```

Real inbound routes often differ (one-way streets, different lanes). This is marked `PRELOADED_UNVERIFIED` and correctly rejected by the map gate, but if ever accepted, would show wrong geometry.

---

### 12. `bunchedPairsCount` KPI Counts Buses, Not Pairs
**Files:** `src/server/simulator.ts` (search for `bunchedPairsCount`), `FRONTEND_ARCHITECTURE.md:112`

The KPI `bunchedPairsCount` is the **count of buses** with `bunchingStatus === 'BUNCHED'`, not deduplicated pairs. A 3-bus bunch = 3 "pairs" in KPI, but only 2-3 actual pairs.

---

### 13. Holding Policy Applied at Wrong Stops
**Files:** `src/server/simulator.ts:727-759`

Holding triggers only at `stop.isControlPoint && !isTerminus`. The preloaded data marks some stops as control points, but the SUMO pilot stops (`stops.add.xml`) have no `isControlPoint` concept. Holding decisions from ML/CP-SAT may target stops that don't exist in SUMO.

---

### 14. No Integration Test for End-to-End Flow
**Files:** (missing)

No test verifies: Frontend command → Spring → MQTT → Node → TraCI → SUMO → frame → Node → MQTT → Spring → WS → React. Manual-only validation.

---

### 15. `casablanca.osm.xml` Is Corrupted
**Files:** `sumo/casablanca/casablanca.osm.xml`

This file is an **Overpass Turbo HTML error page**, not OSM XML. Any tool reading it will fail.

---

## Low Severity / Code Quality

### 16. Hardcoded Magic Numbers in Simulator
**Files:** `src/server/simulator.ts`

Examples:
- `14` (dwell per stop, line 666, 700, 1347)
- `0.86` (congestion dip, lines 208, 427)
- `0.65, 1.0, 1.5, 1.75` (demand rates, lines 35-40)
- `120` (passing lane trigger, line 1299)
- `340` (bunching threshold in `QuickBunchingChart`)

Should be configurable constants with clear names.

---

### 17. TypeScript `any` Usage in MQTT Handlers
**Files:** `src/server/simulatorWorker.ts:35, 178`

```typescript
const manifest = await response.json() as { ... };  // No validation
mqttClient.on('message', (topic, payload) => { ... const cmd = JSON.parse(payload.toString()) as WsClientMessage; })
```

No runtime validation of manifest structure or MQTT commands.

---

### 18. FastAPI ML Service Retrains on Every Startup If Artifacts Missing
**Files:** `ml_service/app.py:48-70`

```python
if not eta_path.exists() or not bunch_path.exists():
    train_and_export()  # Blocks startup
```

Training uses synthetic data (`train_models.py:sim_trajectories.json`). Should pre-build artifacts in Docker image.

---

### 19. Frontend Map Requires Google Maps API Key (No Fallback)
**Files:** `src/App.tsx:98`, `src/components/CasablancaMap.tsx:339-346`

Without `VITE_GOOGLE_MAPS_API_KEY`, map shows config error. No OSM/Leaflet fallback for offline/dev.

---

### 20. Docker Healthcheck for SUMO Is Fragile
**Files:** `docker-compose.yml:123-129`

```yaml
test: ["CMD", "python3", "-c", "import urllib.request; r=urllib.request.urlopen('http://127.0.0.1:8081/health', timeout=2); raise SystemExit(0 if r.status == 200 else 1)"]
```

Depends on Python `urllib` in SUMO container. Better: use `wget` or `curl` (smaller, standard).

---

## Architectural Recommendations

### 1. Adopt a Single Source of Truth for Network Geometry
- **Option A:** Spring owns canonical GTFS→SUMO mapping. Extend `/api/transit/manifest/sumo` to include validated `outboundShape`/`inboundShape`/`stops` with `geoReliable: true`. Node consumes this; removes `buildPreloadedCasablancaRoutes()`.
- **Option B:** Node owns simulation geometry. Spring becomes pure persistence + manifest API. Node publishes validated geometry to Spring via MQTT/REST.

### 2. Build Georeferenced SUMO Network Into Docker Image
```dockerfile
# docker/sumo.Dockerfile (add build stage)
FROM sumo:latest AS builder
COPY scripts/build_casablanca_sumo.py /app/
COPY sumo/casablanca/morocco-latest.osm.pbf /app/osm.pbf
COPY mdb-GTFS.zip /app/gtfs.zip
RUN python3 /app/build_casablanca_sumo.py --osm /app/osm.pbf --gtfs /app/gtfs.zip --date 20260101 --out /app/sumo/casablanca

FROM sumo:latest
COPY --from=builder /app/sumo/casablanca /app/sumo/casablanca
ENV SUMO_PILOT_DIR=/app/sumo/casablanca
```

### 3. Separate Pacing Multiplier from Vehicle Speed Cap
Add `vehicleSpeedLimitKmh` to `SimConfig` and `traci:speedLimit` command:
```typescript
// Frontend: two controls
// - "Playback Speed" (1x, 2x, 5x, 10x) → pacing multiplier
// - "Max Bus Speed (km/h)" (10, 20, 30, 40, 50) → traci.vehicle.setMaxSpeed / edge.setMaxSpeed
```

### 4. Fix Bunching Per Direction
```typescript
// In simulator.ts recomputeHeadwaysAndPredictions()
for (const route of this.routes) {
  for (const direction of ['OUTBOUND', 'INBOUND'] as const) {
    const fleet = buses.filter(b => b.routeId === route.routeId && b.direction === direction);
    // sort by directed distance, compute headways only within this group
  }
}
```
Update `QuickBunchingChart` similarly.

### 5. Unify Dev and Prod Paths
- Make `server.ts` a thin proxy to Spring/Node in dev mode, OR
- Run full Docker stack for dev (with `docker compose watch` for hot reload)

### 6. Add Contract Tests for Manifest Schema
Use `zod` or `io-ts` to validate:
- Spring manifest response
- MQTT command payloads
- TraCI frame structure

---

## Immediate Action Plan (Priority Order)

| # | Task | Effort | Impact |
|---|------|--------|--------|
| 1 | Clip OSM PBF to Casablanca bbox, run `build_casablanca_sumo.py`, verify `casablanca.net.xml` has `<location>` with `projParameter` | 1-2 days | **Unblocks map rendering** |
| 2 | Update `docker-compose.yml` SUMO service to use built network | 0.5 day | **Unblocks map rendering** |
| 3 | Fix bunching calculation per (route, direction) | 1 day | **Corrects core metrics** |
| 4 | Add vehicle speed cap control (separate from pacing) | 0.5 day | **Addresses user "slow by default" request** |
| 5 | Align scenario names between frontend and TraCI bridge | 0.5 day | **Enables scenario control** |
| 6 | Provide stop geometry authority in manifest/TraCI | 1 day | **Enables stop markers** |
| 7 | Choose single geometry owner (Spring or Node), remove duplication | 1-2 days | **Prevents drift** |
| 8 | Add integration test for command→SUMO→frame→UI loop | 1 day | **Prevents regressions** |

---

## File-by-File Quick Reference

| File | Key Issues |
|------|------------|
| `sumo/pilot/nodes.nod.xml` / `edges.edg.xml` | Non-georeferenced pilot network |
| `sumo/traci_bridge.py` | `network_is_georeferenced()` gate; scenario name mismatch; random passengers |
| `scripts/build_casablanca_sumo.py` | Correct approach, not wired into deployment |
| `src/server/simulator.ts` | Bunching bug; dual geometry sources; magic numbers; holding at wrong stops |
| `src/server/gtfsData.ts` | Inbound = reversed outbound; preloaded unverified |
| `backend-spring/.../L05ManifestSeeder.java` | Duplicates Node's preloaded data |
| `src/App.tsx` | Speed UI mislabels pacing as speed; scenario names |
| `src/components/CasablancaMap.tsx` | Correctly gates on `SUMO_LANE_GEOMETRY`; stops need authority |
| `src/hooks/useTransitStream.ts` | Merges raw frame into snapshot; dual WS/HTTP paths |
| `docker-compose.yml` | SUMO points to pilot; no build step for georeferenced net |
| `ml_service/app.py` | Retrains on startup if artifacts missing |

---

*Review based on codebase state as of 2026-12-16. Focus: critical path to working georeferenced simulation with controllable scenarios.*