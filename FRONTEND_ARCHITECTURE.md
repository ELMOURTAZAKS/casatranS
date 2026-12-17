# Frontend and Live Simulation Data Flow

## Executive Summary

The checked-in Casablanca waypoint table is still used to initialize route shapes, but the map now renders only when both directional shapes have SUMO lane-geometry authority and bus positions are explicitly georeliable. The active pilot network is generated from local synthetic node/edge XML without a geographic projection, so it cannot pass that gate; the correct map state is an explicit unavailable message, not the preloaded line. Node may still use the preload shape internally for simulator calculations, but the React map must not treat it as road geometry.

The `1x` control means one SUMO simulation second per wall-clock second. It does not set bus velocity to 1 km/h or cap the SUMO vehicle speed. The pilot bus type and normal-flow road speed allow up to 11.11 m/s (about 40 km/h).

The bunching calculation groups by route but not by direction. It folds inbound and outbound progress into one loop coordinate, so buses moving in opposite directions near a terminus can appear close in that coordinate. The 1-D corridor chart has a second direction-blind proximity check.

This document records the current implementation and the backend contract required before replacing the pilot geometry or metrics. Runtime geometry handling was updated to convert SUMO positions to WGS84 when the network is georeferenced, associate direction-specific SUMO route IDs with the canonical route, and fail closed on unverified map data. The active pilot still lacks a georeferenced OSM/SUMO route, so those capabilities do not make the current synthetic network road-accurate.

## Runtime Topology

### Docker Compose deployment

The production frontend is a static Vite build served by Nginx; it does not run the root Express app. Nginx routes `/api/*` and `/ws` to Spring, `/ws/traci` and `/api/sumo/*` to the Node simulator worker, and serves the React bundle for other paths. See [docker/nginx.conf](docker/nginx.conf), [docker/frontend.Dockerfile](docker/frontend.Dockerfile), and [README.md](README.md).

The relevant live flow is:

```text
React
  | REST snapshot/config/commands and /ws
  v
Nginx -> Spring Boot
            | MQTT snapshot + SUMO frame ingestion/broadcast
            | MQTT commands
            v
         Mosquitto <-> Node simulator worker <-> SUMO TraCI bridge
                           |                         |
                           | derived snapshots       | raw SUMO frames
                           +------ MQTT ------------+
```

More precisely:

1. The browser hydrates with `GET /api/snapshot`, fetches the runtime Maps key from `/api/client-config`, and opens `/ws`. In Compose these endpoints are served by Spring through Nginx.
2. The Node simulator worker loads the Spring SUMO manifest, computes the dashboard snapshot and derived metrics, then publishes `transit/telemetry/snapshot` to MQTT. Spring stores that snapshot and broadcasts a `snapshot` WebSocket envelope.
3. SUMO sends TraCI frames to the Node worker over `/ws/traci` and publishes `transit/sumo/frame` to MQTT. Node ingests frames to update bus state and derived metrics; Spring separately retains and broadcasts the raw frame as a `sumo_frame` envelope.
4. React handles snapshots as the main UI state. On a raw `sumo_frame`, the hook patches matched buses' speed, edge, distance, and bearing. It only replaces latitude/longitude when the frame marks the coordinate as geographically reliable.
5. Browser controls send a typed command through `/ws`; if the socket is unavailable, the hook posts the same message to `/api/command`. Spring forwards commands to `transit/commands/control` over MQTT. Node applies the command and forwards TraCI commands to SUMO when appropriate.

Spring is the HTTP/WebSocket and snapshot-retention boundary, but the current snapshot producer is Node. The raw SUMO frame and the derived Node snapshot are separate messages. React merges selected raw frame fields into a snapshot rather than consuming one normalized Spring-owned model.

### Local development differs

`npm run dev` starts [server.ts](server.ts), a legacy Express server that owns a `BusNetworkSimulator` instance and its own `/ws`, `/api/snapshot`, and `/api/command` implementations. It proxies selected history/dispatch calls to Spring when reachable, with local fallbacks. This is not the same request path as the Docker Nginx frontend. The Compose simulator worker is [src/server/simulatorWorker.ts](src/server/simulatorWorker.ts), started by [docker/simulator.Dockerfile](docker/simulator.Dockerfile).

## Frontend Responsibilities

- [src/main.tsx](src/main.tsx) mounts the React app and global stylesheet.
- [src/App.tsx](src/App.tsx) owns navigation, route/bus selection, the simulation controls, the map workspace, and switching between five views: Live Network, Analytics, Time-Space, ML Engine, and GTFS & SUMO.
- [src/hooks/useTransitStream.ts](src/hooks/useTransitStream.ts) owns snapshot hydration, WebSocket reconnect, one-second HTTP polling fallback, transient notices, local run-history persistence, and command serialization.
- [src/shared/types.ts](src/shared/types.ts) defines the UI snapshot, route, stop, bus, diagnostics, simulation config, and WebSocket message contracts.
- [src/components/CasablancaMap.tsx](src/components/CasablancaMap.tsx) draws route polylines, stop and bus markers, handles selection/follow mode, and interpolates bus marker positions between snapshot coordinates over 650 ms.
- [src/components/BusInspectorDrawer.tsx](src/components/BusInspectorDrawer.tsx) shows fleet status or a selected bus's progress, predictions, edge telemetry, holding, perturbation, and stop-surge actions.
- [src/components/QuickBunchingChart.tsx](src/components/QuickBunchingChart.tsx) and [src/components/charts/TransitCharts.tsx](src/components/charts/TransitCharts.tsx) render trend and 1-D corridor summaries. The corridor chart calculates its own proximity brackets from positions.
- [src/components/AnalyticsView.tsx](src/components/AnalyticsView.tsx) presents network and route KPIs, headways, waits, bunching, and holding policy selection.
- [src/components/TimeSpaceView.tsx](src/components/TimeSpaceView.tsx) plots route distance against time and lists bus spacing and holding history.
- [src/components/MLDiagnosticsView.tsx](src/components/MLDiagnosticsView.tsx) presents model diagnostics and calls `/api/ml/retrain`.
- [src/components/GtfsSumoStudioView.tsx](src/components/GtfsSumoStudioView.tsx) uploads/audits GTFS, displays route inventory and TraCI state, exports GTFS/SUMO bundles, and displays persisted run history.
- [src/components/CpSatOptimizerModal.tsx](src/components/CpSatOptimizerModal.tsx) submits the selected route's bus data to `/api/dispatch/optimize` and can dispatch returned holds.
- [src/components/MapUnavailableState.tsx](src/components/MapUnavailableState.tsx) displays map configuration, provider, or route-data errors.

The React layer mostly renders snapshot values; it does not calculate the live bus speeds or the canonical bunching statuses. Those are supplied by the Node simulator snapshot. The notable exception is the 1-D chart's own proximity-bracket calculation.

## Route Geometry: Why The Map Has Not Changed

The map polylines use direction-specific `outboundShape` and `inboundShape` only when each has `SUMO_LANE_GEOMETRY` authority. Camera fitting uses those same shapes. The map does not synthesize inbound geometry by reversing outbound geometry. Bus markers require `geoReliable`; stop markers require explicit SUMO stop-geometry authority, which the current manifest does not yet provide.

The current chain is:

1. Spring's `/api/transit/manifest/sumo` supplies route IDs, SUMO edges, stops, and fleet assignments; it does not supply the frontend's geographic route shape.
2. `BusNetworkSimulator.loadCanonicalManifest()` in [src/server/simulator.ts](src/server/simulator.ts) looks up each manifest route ID in `buildPreloadedCasablancaRoutes()` rather than using a geometry payload from Spring.
3. [src/server/casablancaRoadRoutes.ts](src/server/casablancaRoadRoutes.ts) contains the checked-in route waypoint and stop-coordinate dataset. [src/server/gtfsData.ts](src/server/gtfsData.ts) turns those waypoints into a route shape and creates inbound geometry by reversing the same shape. These shapes are static source data, not a live SUMO lane match.
4. [sumo/traci_bridge.py](sumo/traci_bridge.py) builds the pilot network using `nodes.nod.xml` and `edges.edg.xml` with `netconvert`, without a geographic projection. Its `network_is_georeferenced()` check rejects it and `make_route_geometry()` publishes empty shapes with `geoReliable: false` and `mappingAuthority: PILOT_UNVERIFIED`. When a network is genuinely georeferenced, the bridge now converts each TraCI vehicle `(x, y)` using `traci.simulation.convertGeo()` and marks the position reliable only when it is in the Casablanca region.
5. [src/server/simulator.ts](src/server/simulator.ts) now associates SUMO route IDs such as `R_L05_OUTBOUND` with canonical `CAS_L05` by normalized short name and explicit direction. The previous suffix comparison could not match the outbound/inbound suffixes. Route shapes are replaced only by reliable SUMO geometry. If vehicle coordinates are absent or untrusted, Node can still derive a fallback position for internal simulation calculations, but it marks the bus position untrusted.
6. [src/App.tsx](src/App.tsx) and [src/components/CasablancaMap.tsx](src/components/CasablancaMap.tsx) require both reliable SUMO direction shapes before showing the map. This prevents the previous preloaded waypoint path from appearing as a live road match.

The observed live frame matches this path: `mappingAuthority` was `PILOT_UNVERIFIED`, there were two route-geometry entries but zero reliable shapes, and vehicle `lat`/`lng` were `null`. That frame is not proof that SUMO follows the Google Maps path. Before the map gate was tightened, the line stayed visually identical after a SUMO rebuild because no reliable SUMO shape reached the route object used by React.

The map currently has two additional geometry hazards:

- The preloaded route shape remains available for internal fallback calculations but is marked `PRELOADED_UNVERIFIED` and is no longer accepted by the map.
- Stop coordinate authority remains absent, so stops are withheld even if route lines later become reliable; route geometry alone does not prove that GTFS stops map to the right lanes.
- The GTFS/SUMO screen says the restored preloaded lines are "snapped to Casablanca roads." That label is not backed by a live match report for the running pilot. The downloadable SUMO bundle is also generated by Node's `sumoExporter.ts` from `sumoNetwork.ts`, which constructs a graph from the route waypoint shapes and stops; it is not the pilot network built by `netconvert` from the pilot node/edge XML.

## Available OSM Sources And GeoJSON Export

The workspace includes `sumo/casablanca/morocco-latest.osm.pbf` (a valid 234 MB OSM PBF) and `mdb-GTFS.zip`. However, `sumo/casablanca/casablanca.osm.xml` is an Overpass error HTML page, not OSM XML. The current Compose SUMO service points to `/app/sumo/pilot`; it does not run [scripts/build_casablanca_sumo.py](scripts/build_casablanca_sumo.py), and that script's output is not connected to the Spring pilot manifest. The valid PBF is present but is not yet clipped/converted, built into the active network, GTFS-mapped, or activated.

The SUMO image contains `net2geojson.py`. Its verified options include `--net-file`, `--output-file`, `--lanes`, and `--internal` (with `-n` and `-o` aliases). This is useful for offline inspection/export of an already-built network. It does not create geographic coordinates for a network without a valid projection, select the active bus-route paths, validate GTFS stop mappings, or stream live bus positions. For the live map, the direct path is to use the exact network used by TraCI: extract route-specific lane shapes, convert vehicle positions via TraCI, validate stop/route mapping, then publish the validated directional shapes and positions through the existing Node snapshot -> Spring -> React flow.

## Speed And Trip Duration

The speed buttons in [src/App.tsx](src/App.tsx) are `[1, 2, 5, 10]`; the default simulator config and Compose SUMO environment select `1`. At narrow breakpoints the left control rail is hidden, so the speed selector is not displayed there.

The setting is a pacing multiplier:

- React sends `sim:setSpeed` with `speedMultiplier`.
- Node clamps it to 1..10 and forwards `traci:speed`.
- The TraCI bridge paces its loop at `1 / speed_multiplier` seconds per step. SUMO uses a 1.0-second step length. At `1x`, the bridge advances one simulated second about once per wall-clock second; at higher settings, it runs faster than real time.
- The setting does not reduce a bus's km/h. The pilot route XML defines `casabus_std` with `maxSpeed="11.11"` m/s (about 40 km/h); `departSpeed="5"` m/s only sets the initial departure speed. Normal-flow edges are also set to 11.11 m/s, subject to scenario and intensity changes.
- The map marker's 650 ms interpolation is visual smoothing, not a physical speed limit.

The pilot config ends at simulation second 86400 (24 hours), and generated pilot route definitions repeat 100 times. There is no short trip-duration timer explaining a rapid finish in the checked-in pilot config. Buses can still cover a route quickly because their speed is around 40 km/h and the `1x` setting preserves real-time simulation pacing. A true “slow buses” control needs a separate vehicle-speed/edge-speed setting with explicit units; changing the pacing multiplier is not equivalent.

## Bunching: Why Opposite Directions Can Trigger It

`BusNetworkSimulator.recomputeHeadwaysAndPredictions()` groups buses by `routeId` only. It sorts that route's buses by `getLoopProgressMeters()` and compares each bus to the next item without partitioning by `direction`. The helper maps outbound progress to `distance` and inbound progress to `2 * routeLength - distance`. Near the outbound terminus, an outbound bus at `L - x` and inbound bus at `L - x` get progress values `L - x` and `L + x`; their calculated gap is only `2x`, despite traveling in opposite directions.

That gap drives `physicalSpacingMeters`, `forwardHeadwaySec`, `isSpacingBunched`, `bunchingStatus`, predictions, holding decisions, and the snapshot KPIs. The network KPI field named `bunchedPairsCount` is currently the count of buses marked `BUNCHED`, not a deduplicated count of distinct pairs.

Separately, `BuskitCorridor1DChart` sorts buses by `distanceAlongRouteMeters` and marks adjacent values less than 340 m apart. It never checks direction, so the UI can draw a false bunch bracket even if upstream statuses are corrected. This is the component rendered in the analytics and time-space views as well as the map's quick analytics context.

## Backend Contract Needed For A Correct Map And Metrics

Before enabling production route rendering, the snapshot contract should carry direction-specific geometry and its validation status from the same SUMO network used by TraCI. At minimum, each active route direction needs:

- A stable route ID and explicit `OUTBOUND` or `INBOUND` direction.
- WGS84 lane/edge geometry derived from the running SUMO network, plus the mapped ordered edge sequence and stop lane/position mapping.
- Explicit mapping authority/status and validation evidence. An absent, local-coordinate, disconnected, wrong-direction, or over-threshold shape must remain unavailable rather than falling back to preloaded waypoints or reversed geometry.
- Vehicle telemetry that identifies the same route direction and carries reliable WGS84 position, edge/lane, speed, and distance along that direction.

Then the map should render only validated directional shapes and the stops mapped to those shapes. Route selection/camera fitting must use the same validated geometry. A separate speed-limit control should update SUMO vehicle/edge limits, while the existing multiplier remains clearly labeled as simulation playback/pacing speed.

Bunching should be computed against the next bus in the same `(routeId, direction)` group using a direction-oriented distance coordinate. The 1-D visualization should either show separate directional rails or use the same direction-specific ordering and omit cross-direction proximity brackets. Distinct-pair KPIs should count a pair once.

## Verification Targets For The Follow-Up Fix

1. For the active route, compare the frontend's outbound and inbound polylines against the exact lane shapes extracted from the running SUMO network; assert the WGS84 projection and mapped stop sequence are valid.
2. When mapping is `PILOT_UNVERIFIED`, assert that no route line, stops, or bus markers are displayed as geographically authoritative.
3. At `1x`, verify SUMO advances one 1.0-second step per approximately one second of wall time; separately verify the configured bus speed cap and reported km/h.
4. Place outbound and inbound vehicles at the same physical position and assert they are not classified as a same-direction bunch. Place two same-direction vehicles within the threshold and assert they are.
5. Verify the bunching KPI counts distinct pairs and that every bunching visualization agrees with the canonical status.
6. Exercise both Compose/Nginx and `npm run dev` paths explicitly; they currently have different API and simulation ownership.
