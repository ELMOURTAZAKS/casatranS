package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.service.SnapshotAuthorityService;
import com.casabus.orchestrator.service.SumoFrameAuthorityService;
import com.casabus.orchestrator.websocket.TransitDashboardWebSocketHandler;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.CrossOrigin;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.Map;

@RestController
@RequestMapping("/api")
@CrossOrigin(origins = "*")
public class SnapshotAndConfigController {

    private final TransitDashboardWebSocketHandler webSocketHandler;
    private final SnapshotAuthorityService snapshotAuthority;
    private final SumoFrameAuthorityService sumoFrameAuthority;
    private final String googleMapsApiKey;

    public SnapshotAndConfigController(
            TransitDashboardWebSocketHandler webSocketHandler,
            SnapshotAuthorityService snapshotAuthority,
            SumoFrameAuthorityService sumoFrameAuthority,
            @Value("${casabus.google-maps-api-key:}") String googleMapsApiKey) {
        this.webSocketHandler = webSocketHandler;
        this.snapshotAuthority = snapshotAuthority;
        this.sumoFrameAuthority = sumoFrameAuthority;
        this.googleMapsApiKey = googleMapsApiKey;
    }

    @GetMapping("/health")
    public Map<String, Object> getHealth() {
        return Map.of(
                "ok", true,
                "service", "casabus-spring-orchestrator",
                "time", Instant.now().toString(),
                "wsClients", webSocketHandler.getActiveSessionCount()
        );
    }

    @GetMapping("/client-config")
    public Map<String, String> getClientConfig() {
        return Map.of("googleMapsApiKey", googleMapsApiKey != null ? googleMapsApiKey : "");
    }

    @GetMapping(value = "/sumo/frame", produces = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> getLatestSumoFrame() {
        String rawFrame = sumoFrameAuthority.getLatestRawFrameJson();
        if (rawFrame == null || rawFrame.isBlank()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body("{\"error\":\"Waiting for SUMO TraCI frame.\"}");
        }
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(rawFrame);
    }

    @GetMapping(value = "/snapshot", produces = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> getLatestSnapshot() {
        String rawSnapshot = snapshotAuthority.getLatestRawSnapshotJson();
        if (rawSnapshot == null || rawSnapshot.isBlank()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body("{\"error\":\"Waiting for simulator telemetry snapshot.\"}");
        }
        return ResponseEntity.ok()
                .contentType(MediaType.APPLICATION_JSON)
                .body(rawSnapshot);
    }
}
