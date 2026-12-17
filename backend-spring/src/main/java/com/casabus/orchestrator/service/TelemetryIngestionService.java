package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.BusTelemetryDocument;
import com.casabus.orchestrator.domain.HoldingEventEntity;
import com.casabus.orchestrator.domain.SimulationRunEntity;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@Service
public class TelemetryIngestionService {

    private static final Logger log = LoggerFactory.getLogger(TelemetryIngestionService.class);
    private static final long PERSIST_INTERVAL_SIM_SEC = 10L;

    private final ObjectMapper objectMapper = new ObjectMapper();
    private final SimulationRunRepository runRepository;
    private final BusTelemetryRepository telemetryRepository;
    private final HoldingEventRepository holdingRepository;
    private final TransitDashboardWebSocketHandler webSocketHandler;
    private final SnapshotAuthorityService snapshotAuthority;
    private final SumoFrameAuthorityService sumoFrameAuthority;

    private volatile long lastPersistedSimSec = -PERSIST_INTERVAL_SIM_SEC;
    private volatile UUID activeRunId = null;

    public TelemetryIngestionService(
            SimulationRunRepository runRepository,
            BusTelemetryRepository telemetryRepository,
            HoldingEventRepository holdingRepository,
            TransitDashboardWebSocketHandler webSocketHandler,
            SnapshotAuthorityService snapshotAuthority,
            SumoFrameAuthorityService sumoFrameAuthority) {
        this.runRepository = runRepository;
        this.telemetryRepository = telemetryRepository;
        this.holdingRepository = holdingRepository;
        this.webSocketHandler = webSocketHandler;
        this.snapshotAuthority = snapshotAuthority;
        this.sumoFrameAuthority = sumoFrameAuthority;
    }

    public void processTelemetryMessage(String topic, String payload) {
        try {
            JsonNode root = objectMapper.readTree(payload);
            boolean hasEnvelope = root.has("type") && root.has("payload");
            JsonNode snapshotNode = hasEnvelope ? root.path("payload") : root;

            if (topic.contains("snapshot") || snapshotNode.has("kpis")) {
                String rawSnapshotJson = hasEnvelope ? objectMapper.writeValueAsString(snapshotNode) : payload;
                String envelopeJson = payload;
                if (!hasEnvelope) {
                    ObjectNode envelope = objectMapper.createObjectNode();
                    envelope.put("type", "snapshot");
                    envelope.set("payload", snapshotNode);
                    envelopeJson = objectMapper.writeValueAsString(envelope);
                }

                // Update the Spring snapshot authority first, then stream the validated frame.
                snapshotAuthority.updateSnapshot(envelopeJson, rawSnapshotJson, snapshotNode);
                webSocketHandler.broadcastSnapshot(envelopeJson);

                // Throttle PostgreSQL + MongoDB persistence to every 10 simulated seconds (or after reset)
                long simTimeSec = snapshotNode.path("config").path("simTimeSec").asLong(0L);
                if (simTimeSec < lastPersistedSimSec || simTimeSec - lastPersistedSimSec >= PERSIST_INTERVAL_SIM_SEC) {
                    lastPersistedSimSec = simTimeSec;
                    ingestSnapshot(snapshotNode);
                }
            } else if (topic.contains("sumo/frame")) {
                String frameEnvelope = sumoFrameAuthority.updateFrame(payload);
                if (frameEnvelope != null) {
                    webSocketHandler.broadcastSnapshot(frameEnvelope);
                }
            } else if (topic.contains("holding")) {
                ingestHoldingEvent(root);
            } else if (topic.contains("ml/predictions") || topic.contains("ml/holding-decisions")) {
                ObjectNode mlEnvelope = objectMapper.createObjectNode();
                mlEnvelope.put("type", topic.contains("predictions") ? "ml_predictions" : "holding_decisions");
                mlEnvelope.set("payload", root);
                webSocketHandler.broadcastSnapshot(objectMapper.writeValueAsString(mlEnvelope));
            }
        } catch (Exception ex) {
            log.error("Failed to process MQTT telemetry payload on topic {}: {}", topic, ex.getMessage());
        }
    }

    private void ingestSnapshot(JsonNode root) {
        JsonNode configNode = root.path("config");
        JsonNode kpiNode = root.path("kpis");

        SimulationRunEntity run = new SimulationRunEntity();
        run.setSimClockBaseSec(configNode.path("simClockBaseSec").asLong(0L));
        run.setElapsedSimSec(configNode.path("simTimeSec").asLong(0L));
        run.setScenario(configNode.path("trafficScenario").asText("NORMAL_FLOW"));
        run.setDemandRegime(configNode.path("demandRegime").asText("MIDDAY"));
        run.setTrafficIntensity(configNode.path("trafficIntensity").asDouble(1.0));

        run.setTotalBuses(kpiNode.path("totalBuses").asInt(0));
        run.setBunchedCount(kpiNode.path("bunchedPairsCount").asInt(0));
        run.setHeadwayCv(kpiNode.path("headwayCV").asDouble(0.0));
        run.setAvgExcessWaitSec(kpiNode.path("avgExcessWaitSec").asLong(0L));
        run.setOnTimePct(kpiNode.path("onTimePct").asInt(85));
        run.setCreatedAt(Instant.now());

        SimulationRunEntity savedRun = runRepository.save(run);
        UUID runId = savedRun.getId();
        this.activeRunId = runId;

        JsonNode busesNode = root.path("buses");
        if (busesNode.isArray()) {
            List<BusTelemetryDocument> telemetryBatch = new ArrayList<>();
            Instant now = Instant.now();
            String runIdStr = runId.toString();
            for (JsonNode busNode : busesNode) {
                BusTelemetryDocument tele = new BusTelemetryDocument();
                tele.setRunId(runIdStr);
                tele.setBusId(busNode.path("busId").asText(""));
                tele.setFleetCode(busNode.path("fleetCode").asText(""));
                tele.setRouteId(busNode.path("routeId").asText(""));
                tele.setDirection(busNode.path("direction").asText("OUTBOUND"));
                tele.setTripCount(busNode.path("tripCount").asInt(1));
                tele.setSpeedKmh(busNode.path("speedKmh").asDouble(0.0));
                tele.setForwardHeadwaySec(busNode.path("forwardHeadwaySec").asLong(0L));
                tele.setPhysicalSpacingMeters(busNode.path("physicalSpacingMeters").asLong(0L));
                tele.setBunchingStatus(busNode.path("bunchingStatus").asText("NOMINAL"));
                tele.setSumoEdgeId(busNode.path("sumoEdgeId").asText(""));
                tele.setSumoLaneIndex(busNode.path("sumoLaneIndex").asInt(0));
                tele.setPassengerLoad(busNode.path("passengerLoad").asInt(0));
                tele.setRecordedAt(now);
                telemetryBatch.add(tele);
            }
            if (!telemetryBatch.isEmpty()) {
                telemetryRepository.saveAll(telemetryBatch);
            }
        }
    }

    private void ingestHoldingEvent(JsonNode node) {
        HoldingEventEntity event = new HoldingEventEntity();
        event.setRunId(activeRunId);
        event.setBusId(node.path("busId").asText(""));
        event.setFleetCode(node.path("fleetCode").asText(""));
        String routeId = node.path("routeId").asText("");
        if (routeId.isEmpty()) {
            routeId = node.path("routeShortName").asText("");
        }
        event.setRouteId(routeId);
        event.setStopId(node.path("stopId").asText(""));
        event.setStopName(node.path("stopName").asText(""));
        event.setHoldDurationSec(node.path("holdDurationSec").asInt(0));
        event.setPolicyMode(node.path("mode").asText(node.path("policyMode").asText("MANUAL")));
        event.setReason(node.path("reason").asText(""));
        event.setAppliedAt(Instant.now());
        holdingRepository.save(event);
    }
}
