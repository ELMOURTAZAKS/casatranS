package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.BusTelemetryDocument;
import com.casabus.orchestrator.domain.HoldingEventEntity;
import com.casabus.orchestrator.domain.SimulationRunEntity;
import com.casabus.orchestrator.repository.jpa.HoldingEventRepository;
import com.casabus.orchestrator.repository.jpa.SimulationRunRepository;
import com.casabus.orchestrator.repository.mongo.BusTelemetryRepository;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/history")
@CrossOrigin(origins = "*")
public class RunHistoryController {

    private final SimulationRunRepository runRepository;
    private final BusTelemetryRepository telemetryRepository;
    private final HoldingEventRepository holdingRepository;

    public RunHistoryController(
            SimulationRunRepository runRepository,
            BusTelemetryRepository telemetryRepository,
            HoldingEventRepository holdingRepository) {
        this.runRepository = runRepository;
        this.telemetryRepository = telemetryRepository;
        this.holdingRepository = holdingRepository;
    }

    @GetMapping("/runs")
    public List<SimulationRunEntity> getLatestRuns() {
        return runRepository.findTop20ByOrderByCreatedAtDesc();
    }

    @GetMapping("/runs/{runId}")
    public ResponseEntity<SimulationRunEntity> getRunById(@PathVariable UUID runId) {
        return runRepository.findById(runId)
                .map(ResponseEntity::ok)
                .orElse(ResponseEntity.notFound().build());
    }

    @GetMapping("/runs/{runId}/telemetry")
    public List<BusTelemetryDocument> getTelemetryForRun(@PathVariable UUID runId) {
        return telemetryRepository.findByRunId(runId.toString());
    }

    @GetMapping("/holdings")
    public List<HoldingEventEntity> getRecentHoldings() {
        return holdingRepository.findTop50ByOrderByAppliedAtDesc();
    }

    @DeleteMapping("/runs")
    public ResponseEntity<Map<String, Object>> clearRuns() {
        telemetryRepository.deleteAll();
        holdingRepository.deleteAll();
        runRepository.deleteAll();
        return ResponseEntity.ok(Map.of("ok", true, "cleared", true));
    }

    @GetMapping("/status")
    public Map<String, Object> getDatabaseStatus() {
        return Map.of(
                "status", "UP",
                "database", "PostgreSQL + MongoDB",
                "springConnected", true,
                "totalRunsStored", runRepository.count(),
                "totalTelemetryStored", telemetryRepository.count(),
                "totalHoldingEventsStored", holdingRepository.count()
        );
    }
}
