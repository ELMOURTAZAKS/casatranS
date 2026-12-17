# ML and system reliability review

## Why this note exists

This repository contains a large set of partially integrated changes, AI-generated requirements, and more than one implementation of model inference. This document records the current risks and a conservative engineering approach so future changes are based on observable behavior rather than assumptions. Read this before changing the simulator, ML service, GTFS/SUMO pipeline, or database migrations.

## Executive recommendation

Do not adopt a public pretrained model just because it exists, and do not keep two independent implementations of the same model in production.

Recommended direction:

1. Keep **one inference authority**: the Python ML service owns model loading and prediction. Remove the TypeScript XGBoost tree evaluator once API contract tests and explicit degraded behavior are in place.
2. Do not silently substitute another ML implementation if FastAPI is unavailable. Expose ML health and prediction freshness. Whether the simulator continues with a clearly labelled non-ML ETA or stops prediction-dependent behavior is a product decision; it must never report an ML prediction when it did not receive one.
3. Use a simple, documented baseline (kinematic ETA and transparent bunching rules) as a comparator, not as a hidden XGBoost fallback.
4. Evaluate any external pretrained model using held-out Casablanca bus data and the same benchmark used for local candidates. Prefer adapting/retraining a suitable architecture on local data over directly shipping weights trained on another city or transport mode.
5. Stabilize the route/data/database contracts and reproducible artifact build before broad refactors. Implement in small vertical slices with explicit tests and runtime telemetry.

## Pretrained model research

### What was found

The DeepTTE project is an example of published travel-time research, but it is **not a drop-in, universal bus ETA model**:

- The authors describe DeepTTE as code for their travel-time paper and provide some Chengdu sample data.
- The repository instructs users to supply data in its own trajectory format, replace configuration statistics, and says more than five million trajectories are needed to get performance close to the paper's result.
- Its documented inputs are GPS trajectory points, time/distance gaps, route distance, and calendar/time features. CasaTransit currently predicts segment delay using bus operational features, stop queues, passenger load, headway, and road-link speeds.
- The repository documents training and evaluation with a supplied weights path; this is not evidence that compatible, production-ready pretrained weights for Casablanca buses are available.

Source: [UrbComp/DeepTTE README](https://github.com/UrbComp/DeepTTE) (accessed 2026-12-16).

### Practical conclusion

A research model may be useful as an **experimental candidate**, but model architecture, code, pretrained weights, and a production-ready prediction service are separate things. A model trained on another city's taxis, cars, or road sensors can have a severe domain shift in:

- stop dwell and passenger boarding;
- bus capacity and passenger load;
- scheduled and observed headways;
- bus-lane/traffic rules and road network;
- route geometry, service calendars, and operating patterns;
- the target definition (whole-trip ETA vs next-stop/segment delay vs bunching probability).

No evidence has yet been collected that the repository's candidate research models provide compatible, licensed, verified pretrained weights for the targets above. Treat that as **not established**, not as a claim that none exist anywhere.

### Model adoption gate

Before adopting any external checkpoint, record:

- paper and official source repository;
- exact checkpoint URL/hash, architecture, expected feature schema, and target;
- training dataset, geography, mode, time period, and known limitations;
- license for code, weights, and training data;
- framework/runtime compatibility and conversion requirements;
- independent evaluation on a time-based, route-held-out Casablanca dataset.

Compare against at least:

1. a kinematic/scheduled baseline;
2. the current local model, if its training provenance can be verified;
3. the candidate pretrained model, first zero-shot and then after fine-tuning if licensing/data permit.

For ETA, report MAE, RMSE, and calibration/coverage for prediction intervals by route, direction, time period, and forecast horizon. For bunching, report precision/recall, PR-AUC, Brier score/calibration, and operational lead time. Accuracy alone is inadequate for imbalanced bunching events. Use temporal and route holdouts to limit leakage. Do not choose a model using training metrics or a random split alone.

## Current repository findings

These are source-level findings, not claims that the full runtime has been verified.

### ML inference ownership is explicit; runtime validation remains open

- `ml_service/app.py` serves ETA and bunching XGBoost predictions through `/predict/batch`.
- `src/server/mlPredictor.ts` now prepares features and consumes FastAPI results only. The duplicate `src/server/xgbTreeEvaluator.ts` evaluator and local prediction fallback have been removed.
- FastAPI request failures clear predictions and expose an error instead of returning a TypeScript-generated substitute.
- The service also subscribes to MQTT and publishes predictions. Its MQTT path and its batch API may still be overlapping prediction paths; clarify and retain one ingestion/prediction path.
- TypeScript checking, frontend build, and the focused TraCI bridge tests pass. Live FastAPI/SUMO verification of the new prediction/timeline contract is still outstanding.

**Decision:** FastAPI/Python is the single XGBoost inference authority. Add service contract and outage-mode tests. Keep a physics-based ETA only as an explicitly named baseline/degraded result if the product chooses to operate during an ML outage.

### Model provenance and validation metadata need verification

- The checked-in `ml_service/artifacts/model_meta.json` reports 2.1.2, while `ml_service/requirements.txt` pins `xgboost-cpu==3.2.0`.
- The checked-in `sim_trajectories.json` labels its source as "Casabus Simulator Rollouts (20 Lines · 5 Scenarios)" and contains 3,977 ETA rows and 4,720 bunching rows. `model_meta.json` reports 6,957 total samples, which does not match the combined 8,697 rows.
- The artifacts report validation metrics and "Casabus Simulator Rollouts (20 Lines · 5 Scenarios)". The current `ml_service/train_models.py` training/export path does not calculate those validation metrics; it writes metadata without those values.
- `train_models.py` can synthesize training data if its rollout artifact is absent.
- `load_or_train_models()` in `ml_service/app.py` trains during service startup when files are absent and also catches any load exception to retrain. That broad recovery can replace an intended model with a newly trained one and make a dependency or artifact incompatibility look like a healthy service.
- The artifact JSON includes its feature names and a training summary; verify these against the training code, data split, reported metrics, and pinned runtime before trusting the metadata.

**Decision:** make production startup load a declared, versioned model artifact or fail visibly. Training/retraining must be an explicit, reproducible command or pipeline step. Label synthetic data as synthetic and prohibit it from silently becoming a production model. Generate metrics in the same versioned evaluation pipeline that produces the candidate artifact.

### Route and transit data contracts are not yet general

- The documented SUMO pilot is L05-specific; the bridge currently requires one route and contains L05 route names and XML behavior.
- The previous artifact inspection found 240 outbound and 259 inbound L05 edges, but outbound stop mapping was 22/23 and inbound was 23/23. Partial mappings need an explicit report and a defined accept/reject policy.
- The route-map format did not include GTFS stop coordinates or a separate SUMO bus-stop ID; the seeder was assigning the lane ID to both concepts.
- Stop identity and sequence need route and direction context; otherwise reciprocal directions may collide or become ambiguous.
- Frontend display is gated on verified directional SUMO geometry. A mapped route must provide correct coordinates, directions, stops, and authority before it should appear as verified.

**Near-term scope:** validate a deterministic 20-route pilot. Keep the catalogue contract route-count agnostic so additional routes can be added later without changing the ownership model.

**Decision:** define and validate a route-catalogue contract for every route accepted into the current pilot. Include stable GTFS IDs, direction, sequence, stop coordinates, SUMO bus-stop ID, SUMO lane ID, lane positions, edges, shapes, mapping counts, and explicit failures. Do not silently skip routes or label partial/estimated geometry as verified.

### Latest 20-route SUMO build evidence

The capped build is not yet a working 20-route artifact:

- The default first-20 selection produced a shared network of about 523 MB. SUMO's `gtfs2pt.py` was killed while mapping it; a separate one-route probe against that same network was also killed. No validated catalogue or validation marker was produced.
- A geographically compact 20-route test, including L005, reduced the network to about 296 MiB. The GTFS importer generated intermediate traces, then used SUMO's Python `tracemapper` fallback because the optional mapping library was absent. It remained CPU-bound for over 12 minutes at about 2.17 GiB RSS without producing mapped route output, so the diagnostic process was stopped.
- These are failed diagnostics, not accepted route artifacts. The compact route list was not adopted as the project's final selection.

This shows that a route-count cap alone is insufficient: network extent and the mapping algorithm both affect whether the build completes. Keep one shared network/catalogue for all selected routes; do not work around the problem by building unrelated per-route networks. Before another full build, benchmark or replace the slow mapping step, choose a deterministic pilot selection with an explicit geographic rationale, and validate map completeness and route connectivity. Do not mark the current partial artifact directory as reusable.

### Database migration state is unresolved

The initial Flyway migration and JPA entities have known mismatches, including fields and identifier types in GTFS feeds, route audits, simulation runs, and holding events. The route edge column length/type also needs reconciliation. `baseline-on-migrate` is enabled despite an existing manually modified database whose migration history has not yet been established.

**Decision:** build an entity-to-schema inventory, correct migrations in an append-only manner appropriate to the target database, then test a clean PostgreSQL database before touching the development volume. Decide explicitly whether that volume is disposable or needs a reviewed baseline/reconciliation. Do not make manual SQL patches the permanent schema source.

### Expensive SUMO generation is coupled to image builds

The SUMO Dockerfile currently runs OSM/GTFS network construction during its builder stage, so edits to build inputs or scripts can repeat expensive work. The Dockerfile also contains `pip install ... || pip install --no-deps ...` fallbacks, which may leave a partially installed environment while appearing to recover.

**Decision:** separate deterministic network artifact generation from runtime image construction. Key cached artifacts by OSM and GTFS checksums, conversion settings, build-script checksum, and tool versions. Runtime images copy an existing validated artifact set. Install declared dependencies normally and fail on errors.

## Target architecture boundaries

```text
GTFS + OSM + explicit build configuration
          -> route mapper / validator
          -> versioned route catalogue + SUMO network artifacts
          -> simulator/SUMO reads the matching immutable catalogue
          -> Spring/Flyway owns operational configuration and history
          -> SUMO/TraCI simulation
          -> simulator telemetry
          -> Python ML service (single XGBoost inference authority)
          -> CP-SAT holding decision
          -> frontend visualization and health/degradation state
```

Ownership:

- **Network builder:** produces immutable, validated route/network artifacts; no runtime route discovery.
- **Spring + PostgreSQL/Flyway:** owns mutable operational configuration and durable history, not a second copy of generated network geometry.
- **Route catalogue:** is the canonical generated source for route mapping and SUMO geometry. It is versioned and immutable for a simulation run.
- **SUMO/TraCI:** executes the catalogue/scenario; does not invent route mappings.
- **Simulator:** computes deterministic mechanics and prepares a typed ML request; does not host a shadow XGBoost runtime.
- **ML service:** loads pinned model artifacts, validates requests, predicts ETA residual and bunching probability, exposes model/version/data provenance and readiness.
- **CP-SAT:** converts explicit predictions and constraints into a holding action; remains distinct from prediction.
- **Frontend:** renders verified data and exposes unavailable/degraded states; it does not infer that missing ML results are successful predictions.

## Route data ownership: current behavior and recommended change

### What the current Spring Boot path does

The current implementation uses PostgreSQL as a runtime copy of generated transit data:

1. `GeoreferencedRouteSeeder` reads the generated SUMO route/shape JSON during Spring startup.
2. It inserts or updates route, stop, and fleet records in PostgreSQL.
3. Directional shapes and edge lists are stored on the route entity (shapes as JSON text and edges as text).
4. `TransitManifestService` queries active routes, their stops, and active fleet, then returns them through `/api/transit/manifest/sumo`.
5. The simulator polls that Spring endpoint and loads its result. The SUMO bridge also reads catalogue files to generate SUMO XML.

This means there are two route-data representations: the generated files used by SUMO and the seeded database copy used by the API. Startup seeding and manifest polling are a synchronization mechanism between them. If they differ, the simulation may use routes from one artifact set and geometry or stops from another.

### Recommended source-of-truth rule

For route/network data generated from a specific GTFS + OSM + build configuration, make the **versioned route catalogue and matching SUMO network artifact** the canonical immutable input to a simulation. The database should not duplicate large static geometries just so the simulator can retrieve them again.

The catalogue should include a content/version hash and the build inputs/provenance needed to identify it. Each simulation run should record the selected catalogue version/hash and scenario. The simulator and SUMO must load the same catalogue version; reject a mismatch instead of quietly mixing data.

Spring can still expose a small API for operational configuration and history. If the browser needs route descriptions, use a catalogue endpoint or a static catalogue resource backed by the same generated version. Serving data through Spring is fine; making Spring/PostgreSQL a second owner of the generated geometry is the unnecessary part.

### Keep in PostgreSQL

Keep data that is operational, mutable, relational, user-editable, or useful for durable queries:

- simulation scenarios and selected scenario settings;
- fleet/scenario assignments when operators can change them (otherwise keep a versioned scenario input file);
- user-created configuration and control policies;
- simulation run records, including start/end, status, catalogue hash, scenario/config version, and summary KPIs;
- holding/dispatch decisions and audit history when they need to be reviewed;
- GTFS import metadata, checksums, validation summaries, and route mapping audit outcomes;
- optional operational overrides such as route enable/disable, with explicit versioning and validation.

Do not store every live position or every simulation tick in ordinary relational tables by default. Stream current telemetry to consumers; persist bounded aggregates, events, or sampled history only when a product requirement needs replay, audit, or analytics. If high-volume time-series retention is later required, choose storage and retention based on measured query needs.

### Keep in versioned artifacts/object storage

Keep large, deterministic build outputs outside normal relational rows:

- SUMO network (`.net.xml`) and its source/configuration files;
- route/direction edge lists and SUMO route IDs;
- mapped stop catalogue with GTFS stop ID, direction, sequence, GTFS coordinates, SUMO bus-stop ID, SUMO lane ID, and lane positions;
- route shapes and any precomputed geometry/index data;
- GTFS/OSM source snapshot identifiers/checksums (archive itself only if redistribution/license policy allows);
- build manifest, tool versions, mapping failures, and validation report.

For local development these can live under a content-addressed `artifacts/sumo/<hash>/` directory ignored by Git when large. CI/production can publish the same immutable directory or archive to a container registry, package store, or object storage. The runtime image should consume a known artifact hash and should not run OSM extraction or `netconvert` as part of routine startup.

### What should change in Spring Boot and the API

1. Stop importing generated route geometry into PostgreSQL as the default startup path. Replace `GeoreferencedRouteSeeder` with validation/loading of a declared catalogue version or remove it from runtime seeding once consumers read the artifact directly.
2. Keep Flyway tables/entities for operational data and audit/history. Remove route/stop/fleet tables only if they have no required product behavior; do not drop them as part of an unreviewed cleanup.
3. Decide deliberately whether route metadata belongs in PostgreSQL. If operator editing, route filtering, or relational queries require it, store compact identifiers and operational metadata, but keep the generated network and shape payloads in the catalogue. If no such feature needs it, serve static catalogue data instead.
4. Change the manifest contract so it carries `catalogueVersion`/`catalogueHash`, scenario/fleet assignments, and references to the selected route catalogue. Do not have the API assemble route geometry from one DB version while SUMO consumes another file version.
5. Keep compatibility during migration: support the existing L05 manifest only for a bounded transition, make the source/version explicit, then remove the fallback after all consumers have moved.
6. Correct Flyway migrations to the retained entities and add migrations for catalogue-version/run provenance where needed. Test a clean database first and assess the existing development database separately.

The benefit is less database duplication and fewer startup synchronization failures. The trade-off is that catalogue changes become artifact releases rather than ad-hoc row edits. This is appropriate for network geometry because edits should be reproducible and validated; operational scenario changes can remain in the database.

### Effects on SUMO, simulator, and TraCI

- The artifact builder creates and validates a catalogue once; normal SUMO/runtime image builds only copy or mount that artifact.
- The simulator selects a catalogue hash and scenario at run start and passes the same selection to SUMO/TraCI.
- The bridge reads route definitions from the selected catalogue, not hardcoded L05 assumptions and not independently generated route metadata.
- SUMO route XML, bus-stop XML, and manifest routes must be generated from the same catalogue version.
- TraCI output should include stable route ID, direction, vehicle ID, and catalogue/run ID so downstream consumers can associate telemetry correctly.
- If an artifact is missing or its hash does not match the run configuration, fail startup with an actionable error. Do not quietly fall back to stale L05 files.
- Rebuilding the Spring service, frontend, or ML service must not rebuild the OSM network.

### Effects on frontend and client contracts

The frontend must not assume that Spring's seeded `transit_routes` rows are the only way route geometry can arrive.

- Add a typed catalogue/client contract with route ID, display names, direction-specific shapes/stops, mapping status, catalogue version, and explicit rejected-route reasons where applicable.
- Load route metadata from the versioned catalogue API/static resource. Continue to obtain live simulation state and user commands from the simulator/Spring endpoints that own those responsibilities.
- Keep geometry authority and mapping completeness explicit. Draw only routes marked valid; show an unavailable or partial-mapping state with a useful reason instead of rendering a plausible but unverified line.
- Make route selection, focus, legends, stop layers, and bus filtering work over the full accepted-route list rather than L05 or a single route.
- Associate each bus with route ID and direction, and ensure the drawn shape and stop ordering match that direction.
- Expose the selected catalogue version and runtime status in a diagnostics/details surface so a developer can tell which route data the browser is showing.
- On catalogue-load failure or a hash mismatch, show a clear error/degraded state. Do not silently use stale browser/localStorage route geometry.
- Preserve only small user preferences or bounded run summaries in localStorage. Do not use browser storage as the authoritative catalogue or live telemetry database.

Relevant client areas to update and test include `src/shared/types.ts`, `src/server/simulatorWorker.ts`, `src/server/telemetryAggregator.ts`, `src/hooks/useTransitStream.ts`, `src/App.tsx`, and `src/components/CasablancaMap.tsx`.

### Effects on operational workflows and other consumers

- **GTFS import:** remains an ingest/validation operation. It records feed checksum and mapping report; a new accepted feed/build produces a new catalogue version rather than implicitly changing an in-flight simulation.
- **Route editing/overrides:** if needed, define an explicit override model with validation and versioning. Do not mutate generated catalogue files at runtime.
- **Simulation runs:** persist the catalogue hash and scenario/config version so a run can be reproduced after a newer network is built.
- **Analytics/history:** store run summaries and selected events with catalogue/version identifiers; high-volume raw telemetry belongs in an explicitly designed time-series/event store only if justified.
- **ML service:** receives telemetry features and returns predictions; it should not become an owner of routes, shapes, or GTFS imports.
- **Deployment:** package the catalogue hash with the SUMO network image or mount the matching artifact. The deployment should fail early if the expected pair is not present.

### Migration sequence and compatibility

Do not switch all consumers in one change. Migrate with measurable gates:

1. Define a versioned catalogue schema and validate current L05 artifacts against it.
2. Add catalogue hash/version to run configuration and telemetry without removing the current Spring manifest.
3. Make SUMO/TraCI and simulator read the same catalogue artifact; assert their versions match.
4. Make frontend route display consume the catalogue contract and verify both directions, stops, selection, and telemetry.
5. Keep Spring database records temporarily as a compatibility source and compare their manifest with the catalogue in tests/diagnostics.
6. Move only operational data and required audit/history into PostgreSQL; document any retained route metadata use case.
7. After parity passes on multiple valid routes, disable startup seeding of geometry and remove obsolete DB geometry fields/tables through reviewed Flyway migrations.
8. Test clean database startup, existing development DB migration, old-client compatibility, missing artifacts, mismatched hashes, and rollback to the previous immutable catalogue.

This sequence keeps rollback possible: each run is pinned to one immutable catalogue version, and the previous artifact remains available while consumers are migrated.

## Recommended implementation sequence

1. **Freeze observable contracts.** Define route catalogue, manifest, ML batch request/response, readiness, stale prediction, and degraded-mode behavior. Add schema/version fields where appropriate.
2. **Establish reproducible baselines.** Capture current build, test, API payload, route mapping, and model artifact/provenance status. Identify which existing worktree changes are intentional before replacing files.
3. **Repair the ML boundary first.** Make one Python inference path; explicit startup failure for missing/incompatible artifacts; remove startup retraining and duplicate TypeScript evaluator; add deterministic API and outage tests.
4. **Validate the model honestly.** Verify labels/data provenance and leakage controls, recompute metrics, compare with transparent baselines, and only then decide whether pretrained fine-tuning is worth a trial.
5. **Repair the L05 data contract without rebuilding unchanged SUMO.** Extract the existing image's artifacts, add GTFS stop coordinates and correct stop identity/IDs, and test manifest-to-SUMO behavior.
6. **Reconcile migrations.** Test Flyway and Hibernate validation against a fresh database, then handle the existing development database as a separate reviewed action.
7. **Validate the 20-route pilot.** Build one shared network and route catalogue for a deterministic 20-route selection, define minimum mapping completeness, and report rejected routes with causes. Keep the schema route-count agnostic; expand only after this pilot maps and runs reliably.
8. **Separate network artifact generation.** Add content-hashed artifacts and prove backend/frontend-only changes do not regenerate the network.
9. **Verify the full runtime.** Exercise Spring manifest -> SUMO/TraCI -> simulator telemetry -> ML request/result -> optimizer action -> frontend. Include ML outage, stale response, partial route map, and clean-database startup scenarios.

## Minimum acceptance checks

- A clean PostgreSQL database migrates with Flyway and starts with Hibernate validation.
- The manifest contains all accepted active routes, both directions, valid geometry, distinct stops, and truthful mapping status.
- Every rejected route has an inspectable reason and mapping report.
- SUMO consumes the same catalogue/version exposed by the manifest.
- ML health reports loaded artifact version, feature schema, and training provenance; absent/bad artifacts fail readiness.
- Simulator metrics distinguish ML predictions from baseline/degraded ETA and show prediction age/service availability.
- A FastAPI outage cannot be mistaken for successful XGBoost inference; the chosen degraded behavior is tested.
- XGBoost predictions are reproducible through the one Python implementation; test expectations do not depend on a second evaluator.
- ETA and bunching are evaluated on a time-separated and route-separated holdout, against baselines, with calibration and error slices.
- CP-SAT decisions are tested independently from model prediction.
- Backend/frontend-only builds do not execute OSM/GTFS network generation.
- Frontend build and route rendering pass with multiple accepted routes and moving telemetry.

## Sources and evidence

- Local model/training implementation: `ml_service/train_models.py`, `ml_service/app.py`, and `ml_service/artifacts/`.
- Local prediction preparation and FastAPI client: `src/server/mlPredictor.ts` and `src/server/fastApiPredictionClient.ts`.
- Local orchestration: `docker-compose.yml`, `docker/sumo.Dockerfile`, `scripts/build_casablanca_sumo.py`, and `sumo/traci_bridge.py`.
- Research candidate: [UrbComp/DeepTTE](https://github.com/UrbComp/DeepTTE) README describes the paper code, Chengdu sample data, own-data format, and training needs.
- Model serialization reference: [XGBoost Model IO documentation](https://xgboost.readthedocs.io/en/stable/tutorials/saving_model.html). Pin compatible runtime versions and retain explicit model metadata; do not infer evaluation quality from a model file alone.

## Latest L05 vertical-slice verification

The following checks passed against an isolated PostgreSQL/MongoDB/MQTT stack using the existing L05 network artifacts. The SUMO network was not rebuilt.

- Flyway V1 is applied and Spring starts with Hibernate schema validation enabled.
- The Spring manifest returns one L05 route, directional shapes, 45 georeferenced stops, and two GTFS-backed representative vehicles.
- The L05 builder now emits trip ID, shape ID, departure time, GTFS stop ID/coordinates, and a separate SUMO bus-stop ID field rather than confusing it with the lane ID. The seeder uses the manifest vehicle ID as the SUMO vehicle ID so telemetry and controls can match it.
- The bridge waits up to five minutes for Spring's initial manifest, starts each scenario relative to its earliest GTFS departure, emits converted vehicle coordinates, builds static route geometry once, and only reapplies network edge speeds when the configured speed changes.
- SUMO health returned HTTP 200 with advancing steps. MQTT frames contained valid Casablanca coordinates that changed between samples. The real Node simulator received the TraCI frames, and Spring's `/api/snapshot` reported the moving bus as `EXTERNAL_TRACI`.
- The frontend Maps key was missing from the first isolated image. Rebuilding only the frontend with the local `.env` key fixed the configuration gate; browser verification showed Google map tiles, SUMO-derived route lines, stops, and live bus telemetry. No key value is committed to source.
- Focused Spring tests, Python bridge tests, `npm run build`, and `npm run lint` passed.
- Spring now exposes `PUT /api/transit/fleet/plan` to persist a per-route, per-direction fleet plan. For each direction it keeps the GTFS-backed representative bus as the schedule anchor, creates synthetic simulation assignments at the requested headway, and marks removed assignments inactive rather than deleting them. After the database update it queues `sim:refreshFleet`; the simulator reloads Spring's manifest and resets SUMO, which regenerates only route XML from the existing network.
- The L05 plan was applied through that Spring endpoint and verified in the database-backed manifest: 8 active fleet assignments, 4 per direction, 900-second headways. SUMO regenerated a route file with all 8 scheduled vehicles without rebuilding the OSM network; at simulation time 15m25s, two vehicles had departed and live TraCI telemetry was visible in the frontend.

Example fleet-plan request:

```http
PUT /api/transit/fleet/plan
Content-Type: application/json

{"routeId":"CAS_L05","busesPerDirection":4,"headwaySeconds":900,"capacity":85}
```

Departures preserve the current GTFS representative trip times: inbound starts at simulation time zero, and outbound begins one hour later; subsequent buses in each direction are spaced 15 minutes apart. The route catalogue and SUMO network remain L05-only; the 20-route catalogue, rejected-route reporting, and immutable/content-hashed network artifact workflow remain future work.

The fleet-plan endpoint follows the existing API's trust model and has no authentication of its own. Keep the service on a trusted development network; add operator authentication/authorization before exposing fleet mutation endpoints publicly.
