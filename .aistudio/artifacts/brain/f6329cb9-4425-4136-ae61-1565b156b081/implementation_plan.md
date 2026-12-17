# Zero-Compromise Distributed Docker Architecture (Hybrid PostgreSQL + MongoDB)

This plan guarantees a pure, production-grade Docker microservice architecture (`docker compose up --build`) using **PostgreSQL + MongoDB**, **Mosquitto MQTT**, **FastAPI ML/CP-SAT**, **Spring Boot**, a dedicated **Simulator Worker**, and a pure **Nginx + React Frontend**—with a crystal-clear data flow from simulation physics through MQTT and Spring Boot to the browser.

## User Review & Critical Decisions

> [!IMPORTANT]
> **Environment Reality & Zero-Compromise Guarantee**:
> - **AI Studio Cloud Preview**: Runs in a sandboxed Node.js container (no Docker/Java/Maven), so preview testing uses the built-in local runner on port 3000.
> - **Local / Production Docker (`docker compose up --build`)**: Runs the unmodified multi-container architecture below with zero AI Studio workarounds.

- **Confirmed Decision 1 — Hybrid Dual-Database Persistence**:
  - **PostgreSQL (JPA)**: Stores structured `simulation_runs` KPIs and `holding_events` audit logs.
  - **MongoDB (NoSQL)**: Stores 10-second throttled `bus_telemetry` vehicle documents (`OUTBOUND`/`INBOUND` direction, speed, headway, spacing, SUMO edge, passenger load).
- **Confirmed Decision 2 — Exact Telemetry & Command Lifecycle**:
  - **Telemetry (Up)**: Simulation Worker (or Desktop SUMO TraCI) → **Mosquitto MQTT** → **Spring Boot** → **WebSocket (`/ws`)** → **React Frontend** (plus **PostgreSQL + MongoDB** persistence).
  - **Commands (Down)**: **React Frontend** → **Spring Boot (`POST /api/command`)** → **Mosquitto MQTT** → **Simulation Worker / SUMO TraCI**.

## 1. Overview: Who Runs What, Where, and When

- **1. Simulation Worker (`simulator` container — starts automatically with Docker Compose)**:
  - *When it runs*: Boots automatically when you run `docker compose up --build` so the system is immediately alive with 96 Casablanca buses.
  - *What it does*: Steps the bidirectional physics engine every 500ms, computes ML ETAs (calling FastAPI), publishes every snapshot to Mosquitto MQTT (`transit/telemetry/snapshot`), and listens to `transit/commands/control`.
- **2. Desktop SUMO + Python TraCI Bridge (optional — started by you when running real SUMO)**:
  - *When it runs*: Whenever you launch `sumo` / `sumo-gui` locally with the exported scenario and run the Python TraCI bridge script.
  - *What it does*: Connects to the Simulator's TraCI bridge or Mosquitto MQTT so real SUMO vehicle positions replace the internal physics loop while still feeding Spring Boot and React seamlessly.
- **3. Mosquitto MQTT Broker (`mosquitto` container — starts automatically)**:
  - *What it does*: Routes `transit/telemetry/#` from the Simulator/SUMO to Spring Boot, and `transit/commands/#` from Spring Boot to the Simulator/SUMO.
- **4. Spring Boot Backend (`backend_spring` container on `:8080` — starts automatically)**:
  - *What it does*: Subscribes to Mosquitto MQTT. On every incoming snapshot, it **immediately** pushes the JSON frame over WebSocket (`/ws`) to React, and every 10 simulated seconds writes run KPIs to **PostgreSQL** and bus telemetry documents to **MongoDB**. It also serves `/api/history/*`, `/api/dispatch/*`, and `/api/command`.
- **5. FastAPI ML & CP-SAT (`ml_service` container on `:8000` — starts automatically)**:
  - *What it does*: Stateless math service for XGBoost arrival/bunching inference and Google OR-Tools CP-SAT hold optimization.
- **6. React Frontend (`frontend` Nginx container on `:3000` — starts automatically)**:
  - *What it does*: Pure static UI served by Nginx. React connects **only** to Spring Boot (`/ws` and `/api/*` via Nginx)—it never connects directly to MQTT, PostgreSQL, MongoDB, or SUMO.

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Launch Stack**: Run `docker compose up --build` once; all 7 services (`postgres`, `mongodb`, `mosquitto`, `ml_service`, `backend_spring`, `simulator`, `frontend`) boot in dependency order.
  2. **Live Dispatching**: Open `http://localhost:3000`. React opens `/ws` to Spring Boot, renders live outbound/inbound buses on Google Maps, and dispatches holds/scenarios via Spring Boot `/api/command`.
  3. **Optional Desktop SUMO Attachment**: Launch `sumo-gui` + Python TraCI script whenever you want live microscopic road simulation; telemetry switches automatically without restarting React or Spring Boot.
- **Visual Identity & Theme**: Unchanged clean light studio workspace; Persistence Audit panel displays `PostgreSQL + MongoDB via Spring Boot`.

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Dedicated Headless `simulator` Container + Nginx `frontend` Container**
  - *Chosen Approach*: Separate the headless simulation worker (no HTTP UI server) from Nginx (which serves the static React app and routes `/api/*` and `/ws` directly to Spring Boot `:8080`).
  - *Why*: Ensures the React frontend consumes 100% of its live data and history directly from Spring Boot—matching your exact target architecture.
  - *Alternatives Considered*: Keeping an Express proxy in front of Spring Boot inside Docker (unnecessary extra hop).
- **Decision 2: Unified Snapshot Stream + Polyglot Spring Data Repositories**
  - *Chosen Approach*: Spring Boot separates JPA repositories (`SimulationRun`, `HoldingEvent` → PostgreSQL) and MongoDB repositories (`BusTelemetry` → MongoDB) into distinct packages while accepting the unified MQTT snapshot stream.
  - *Why*: Prevents Spring Data repository conflicts and avoids double-configuring SUMO TraCI parsing in Java when the simulation/TraCI bridge normalizes vehicle frames into one clean telemetry format.

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                     Browser (http://localhost:3000)                        │
│     React Dashboard · Live Google Map · Time-Space · ML · Run History      │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │ HTTP /api/* & WS /ws
                                   ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                   Frontend Container (Nginx :3000)                         │
│     • Serves static React build                                            │
│     • Routes /api/* and /ws directly to Spring Boot (:8080)                │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │
                                   ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                 Spring Boot Orchestrator (:8080)                           │
│  • Receives MQTT telemetry ──► pushes live frames to React via /ws         │
│  • Saves runs & holdings ──► PostgreSQL | Saves bus telemetry ──► MongoDB  │
│  • Receives React buttons (/api/command) ──► publishes MQTT commands       │
└───┬───────────────────────────┬──────────────────────────┬─────────────────┘
    │ JPA                       │ Mongo                    │ HTTP
    ▼                           ▼                          ▼
┌──────────────┐       ┌────────────────┐         ┌──────────────────────┐
│  PostgreSQL  │       │    MongoDB     │         │  FastAPI (:8000)     │
│   (:5432)    │       │    (:27017)    │         │  • XGBoost ETA       │
│  • runs      │       │  • bus_        │         │  • OR-Tools CP-SAT   │
│  • holdings  │       │    telemetry   │         └──────────────────────┘
└──────────────┘       └────────────────┘
                                   ▲
                                   │ MQTT (telemetry up / commands down)
                                   ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                   Mosquitto MQTT Broker (:1883)                            │
│    • transit/telemetry/snapshot     • transit/commands/control             │
└──────────────────┬───────────────────────────────────────┬─────────────────┘
                   ▲                                       ▲
                   │ (Auto-started in Docker)              │ (Optional Desktop)
┌──────────────────┴─────────────────┐   ┌─────────────────┴─────────────────┐
│   Simulator Worker (Headless)      │   │   Python TraCI Bridge + SUMO      │
│   • Runs 500ms physics loop        │◄──┤   • Runs when you start SUMO GUI  │
│   • Merges TraCI frames if active  │   │   • Executes traci.vehicle.setStop│
└────────────────────────────────────┘   └───────────────────────────────────┘
```

### Data Model & State

- **PostgreSQL (`casabus_db` via JPA)**:
  - `simulation_runs`: `UUID id`, `simClockBaseSec`, `elapsedSimSec`, `scenario`, `demandRegime`, `trafficIntensity`, `totalBuses`, `bunchedCount`, `headwayCv`, `avgExcessWaitSec`, `onTimePct`, `createdAt`.
  - `holding_events`: `Long id`, `UUID runId`, `busId`, `fleetCode`, `routeId`, `stopId`, `stopName`, `holdDurationSec`, `policyMode`, `reason`, `appliedAt`.
- **MongoDB (`casabus_db` via Spring Data MongoDB)**:
  - `bus_telemetry`: `String id`, indexed `String runId` (linked to PostgreSQL run UUID), `busId`, `fleetCode`, `routeId`, `direction` (`OUTBOUND` | `INBOUND`), `tripCount`, `speedKmh`, `forwardHeadwaySec`, `physicalSpacingMeters`, `bunchingStatus`, `sumoEdgeId`, `sumoLaneIndex`, `passengerLoad`, `recordedAt`.

### Interactive Component & State Mapping

- **Live Telemetry Pipeline**: `simulator` worker (500ms tick) → Mosquitto (`transit/telemetry/snapshot`) → Spring Boot `TelemetryIngestionService` → broadcasts immediately to React `/ws` + saves PostgreSQL/MongoDB snapshot every 10s.
- **Control & Holding Loop**: React button click → Spring Boot `POST /api/command` → Mosquitto (`transit/commands/control`) → `simulator` worker (and Python TraCI bridge if desktop SUMO is running) applies the hold/scenario and emits updated telemetry on the next tick.
