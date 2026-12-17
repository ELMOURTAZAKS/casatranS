import 'dotenv/config';
import http from 'http';
import express from 'express';
import JSZip from 'jszip';
import { WebSocketServer, WebSocket } from 'ws';
import mqtt from 'mqtt';
import { TelemetryAggregator } from './telemetryAggregator.ts';
import { exportRoutesToGtfsTextBundle, parseGtfsFiles } from './gtfsParser.ts';
import { generateSumoBundle } from './sumoExporter.ts';
import type { WsClientMessage, WsServerMessage } from '../shared/types.ts';

const SIMULATOR_PORT = Number(process.env.SIMULATOR_PORT || 3001);
const MQTT_BROKER_URL = process.env.MQTT_BROKER_URL || 'mqtt://127.0.0.1:1883';
const SPRING_MANIFEST_URL =
  process.env.SPRING_MANIFEST_URL || 'http://backend-spring:8080/api/transit/manifest/sumo';

async function startSimulatorWorker() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  const aggregator = new TelemetryAggregator();
  const server = http.createServer(app);
  const traciWss = new WebSocketServer({ noServer: true });

  const publishedHoldingIds = new Set<string>();
  let mqttClient: mqtt.MqttClient | null = null;
  let mqttConnected = false;

  const syncCanonicalManifest = async (publish = true): Promise<boolean> => {
    try {
      const response = await fetch(SPRING_MANIFEST_URL);
      if (!response.ok) {
        throw new Error(`Spring manifest returned HTTP ${response.status}`);
      }
      const manifest = await response.json() as {
        routes: Array<{
          routeId: string;
          shortName: string;
          longName: string;
          sumoRouteId: string;
          sumoEdges: string[];
          active: boolean;
          outboundShape?: Array<{ lat: number; lng: number }>;
          inboundShape?: Array<{ lat: number; lng: number }>;
          outboundGeometryAuthority?: string;
          inboundGeometryAuthority?: string;
          stopsGeometryAuthority?: string;
          stops?: Array<{
            stopId: string;
            name: string;
            sequence: number;
            sumoBusStopId: string;
            sumoLaneId: string;
            startPosM: number;
            endPosM: number;
            lat?: number;
            lng?: number;
            geometryAuthority?: string;
            isControlPoint?: boolean;
            arrivalRatePaxPerMin?: number;
          }>;
        }>;
        fleet: Array<{
          busId: string;
          fleetCode: string;
          sumoVehicleId: string;
          routeId: string;
          routeShortName: string;
          capacity: number;
          departureSec: number;
          direction?: 'OUTBOUND' | 'INBOUND';
          tripId?: string;
          shapeId?: string;
          serviceDate?: string;
        }>;
      };
      if (!Array.isArray(manifest.routes) || !Array.isArray(manifest.fleet)) {
        throw new Error('Spring manifest is missing routes or fleet arrays');
      }
      aggregator.loadCanonicalManifest(manifest);
      if (publish) publishTelemetry();
      console.log(
        `[SimulatorWorker] Loaded canonical manifest: ${manifest.routes.length} route(s), ${manifest.fleet.length} bus(es)`
      );
      return true;
    } catch (error) {
      console.warn(
        `[SimulatorWorker] Canonical manifest unavailable: ${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
  };

  const publishTelemetry = () => {
    if (!mqttConnected || !mqttClient) return;
    const snap = aggregator.getSnapshot();

    const msg: WsServerMessage = {
      type: 'snapshot',
      payload: snap,
    };
    mqttClient.publish('transit/telemetry/snapshot', JSON.stringify(msg), { qos: 0 });

    // Publish any newly recorded holding events (manual or auto-equalize) to MQTT
    for (const evt of snap.holdingEvents) {
      if (!publishedHoldingIds.has(evt.id)) {
        publishedHoldingIds.add(evt.id);
        mqttClient.publish(
          'transit/telemetry/holding',
          JSON.stringify({
            id: evt.id,
            busId: evt.busId,
            fleetCode: evt.fleetCode,
            routeId: evt.routeShortName,
            routeShortName: evt.routeShortName,
            stopName: evt.stopName,
            holdDurationSec: evt.holdDurationSec,
            mode: evt.mode,
            reason: evt.reason,
          }),
          { qos: 1 }
        );
      }
    }
    if (publishedHoldingIds.size > 400) {
      const keep = new Set(snap.holdingEvents.map((e) => e.id));
      for (const id of publishedHoldingIds) {
        if (!keep.has(id)) publishedHoldingIds.delete(id);
      }
    }
  };

  const flushPendingTraciCommands = () => {
    const pending = aggregator.getPendingTraciCommands();
    if (pending.length === 0 || traciWss.clients.size === 0) return;
    for (const cmd of pending) {
      const serialized = JSON.stringify(cmd);
      for (const tc of traciWss.clients) {
        if (tc.readyState === WebSocket.OPEN) {
          tc.send(serialized);
        }
      }
    }
  };

  const applyCommand = (msg: WsClientMessage) => {
    switch (msg.type) {
      case 'sim:setRunning':
        aggregator.setRunning(msg.running);
        break;
      case 'sim:setSpeed':
        aggregator.setSpeed(msg.speedMultiplier);
        break;
      case 'sim:setDemand':
        aggregator.setDemandRegime(msg.demandRegime);
        break;
      case 'sim:setScenario':
        aggregator.setTrafficScenario(msg.scenario);
        break;
      case 'sim:setTrafficIntensity':
        aggregator.setTrafficIntensity(msg.intensity);
        break;
      case 'sim:reset':
        aggregator.reset();
        break;
      case 'sim:refreshFleet':
        void syncCanonicalManifest(false).then((loaded) => {
          if (!loaded) return;
          aggregator.reset();
          flushPendingTraciCommands();
          publishTelemetry();
        });
        return;
      case 'sim:perturb':
        aggregator.injectBusDelay(msg.busId, msg.delaySec);
        break;
      case 'sim:surgeStop':
        aggregator.surgeStopDemand(msg.routeId, msg.stopId, msg.extraPax);
        break;
      case 'control:setAutoEqualize':
        aggregator.setAutoEqualize(msg.enabled);
        break;
      case 'control:setHoldingPolicy':
        aggregator.setHoldingPolicy(msg.policy);
        break;
      case 'control:applyHold':
        aggregator.applyHold(msg.busId, msg.holdSec, 'MANUAL', 'Dispatcher manual hold');
        break;
      case 'control:releaseHold':
        aggregator.releaseHold(msg.busId);
        break;
      case 'sim:setSourceMode':
        aggregator.setSourceMode(msg.sourceMode);
        break;
    }
    flushPendingTraciCommands();
    publishTelemetry();
  };

  mqttClient = mqtt.connect(MQTT_BROKER_URL, {
    reconnectPeriod: 3000,
    connectTimeout: 5000,
    clientId: 'casabus_headless_simulator_worker',
  });

  mqttClient.on('connect', () => {
    mqttConnected = true;
    console.log(`[SimulatorWorker] Connected to Mosquitto MQTT at ${MQTT_BROKER_URL}`);
    mqttClient?.subscribe('transit/commands/control', { qos: 1 });
    publishTelemetry();
  });

  mqttClient.on('message', (topic, payload) => {
    if (topic === 'transit/commands/control') {
      try {
        const cmd = JSON.parse(payload.toString()) as WsClientMessage;
        if (cmd && typeof cmd.type === 'string') {
          applyCommand(cmd);
        }
      } catch {
        // Ignore malformed MQTT command JSON
      }
    }
  });

  mqttClient.on('error', (err) => {
    mqttConnected = false;
    console.warn(`[SimulatorWorker] MQTT connection error: ${err.message}`);
  });

  mqttClient.on('close', () => {
    mqttConnected = false;
  });

  // External SUMO TraCI Bridge WebSocket handlers
  traciWss.on('connection', (ws, req) => {
    const addr = req.socket.remoteAddress ?? 'traci-client';
    aggregator.onTraciConnected(addr);
    ws.send(JSON.stringify(aggregator.getTraciSyncConfigPacket()));
    console.log(`[SimulatorWorker] SUMO TraCI bridge connected (${addr})`);
    publishTelemetry();

    ws.on('message', (raw) => {
      try {
        const frame = JSON.parse(raw.toString());
        if (frame.type === 'traci:frame') {
          aggregator.ingestTraciFrame(frame);
          flushPendingTraciCommands();
          publishTelemetry();
        } else if (frame.type === 'traci:ack') {
          const resetStatus = frame.commandType === 'traci:reset' || frame.commandType === 'sim:reset'
            ? frame.status === 'APPLIED' ? 'READY' as const : 'ERROR' as const
            : undefined;
          aggregator.updateTraciStatus({
            lastCommandAck: `${frame.status}: ${frame.message ?? 'SUMO acknowledged command'}`,
            sumoStep: typeof frame.sumoStep === 'number' ? frame.sumoStep : aggregator.getSnapshot().traciStatus.sumoStep,
            ...(resetStatus ? { resetStatus } : {}),
          });
          publishTelemetry();
        }
      } catch {
        // Ignore malformed external frames
      }
    });

    ws.on('close', () => {
      if (traciWss.clients.size === 0) {
        aggregator.onTraciDisconnected();
        publishTelemetry();
      }
    });
  });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = request.url?.split('?')[0];
    if (urlPath === '/ws/traci') {
      traciWss.handleUpgrade(request, socket, head, (ws) => {
        traciWss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  // Lightweight HTTP endpoints strictly for GTFS, SUMO export, and health checks
  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      worker: 'casabus-headless-simulator',
      mqttConnected,
      simTimeSec: aggregator.getSnapshot().config.simTimeSec,
    });
  });

  app.post('/api/gtfs/import', async (req, res) => {
    try {
      const { files, sourceName } = req.body as {
        files: Record<string, string>;
        sourceName?: string;
      };
      if (!files || Object.keys(files).length === 0) {
        res.status(400).json({ error: 'No GTFS files provided.' });
        return;
      }

      const normalized: Record<string, Buffer | string> = {};
      for (const [name, content] of Object.entries(files)) {
        if (name.toLowerCase().endsWith('.zip')) {
          const base64Part = content.includes(',') ? content.split(',')[1] : content;
          normalized[name] = Buffer.from(base64Part, 'base64');
        } else {
          normalized[name] = content;
        }
      }

      const parsed = await parseGtfsFiles(normalized, 20);
      // Note: TelemetryAggregator doesn't have loadRoutes - it only accepts canonical manifest from Spring
      // For custom GTFS, we'd need to import via Spring
      res.status(501).json({ error: 'Custom GTFS import must go through Spring Boot orchestrator' });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to parse GTFS feed.',
      });
    }
  });

  app.post('/api/gtfs/reset-casablanca', async (_req, res) => {
    const synchronized = await syncCanonicalManifest(true);
    res.json({
      ok: synchronized,
      routesLoaded: aggregator.getRoutes().length,
    });
  });

  app.get('/api/gtfs/export', async (_req, res) => {
    const bundle = exportRoutesToGtfsTextBundle(aggregator.getRoutes());
    const zip = new JSZip();
    for (const [filename, content] of Object.entries(bundle)) {
      zip.file(filename, content);
    }
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="casablanca-gtfs.zip"');
    res.send(buf);
  });

  app.get('/api/sumo/export', async (_req, res) => {
    const snap = aggregator.getSnapshot();
    const bundle = generateSumoBundle(aggregator.getRoutes(), snap.buses);
    const zip = new JSZip();
    for (const [filename, content] of Object.entries(bundle)) {
      zip.file(filename, content);
    }
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="casabus-sumo-scenario.zip"');
    res.send(buf);
  });

  // 500ms headless telemetry publishing loop (no local physics step)
  let tickBusy = false;
  setInterval(() => {
    if (tickBusy) return;
    tickBusy = true;
    try {
      // No local simulation step - SUMO is authoritative
      flushPendingTraciCommands();
      void aggregator.syncFastApiMl();
      publishTelemetry();
    } finally {
      tickBusy = false;
    }
  }, 500);

  server.listen(SIMULATOR_PORT, '0.0.0.0', () => {
    console.log(
      `[SimulatorWorker] Headless Telemetry Aggregator + TraCI worker listening on :${SIMULATOR_PORT}`
    );
  });

  void syncCanonicalManifest(true);
  const manifestRetry = setInterval(() => {
    if (aggregator.getRoutes().length === 0) {
      void syncCanonicalManifest(true);
    } else {
      clearInterval(manifestRetry);
    }
  }, 5000);
}

startSimulatorWorker().catch((err) => {
  console.error('[SimulatorWorker] Failed to start:', err);
  process.exit(1);
});
