package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@RequestMapping("/api/dispatch")
@CrossOrigin(origins = "*")
public class DispatchController {

    private final FastApiOptimizationClient optimizationClient;

    public DispatchController(FastApiOptimizationClient optimizationClient) {
        this.optimizationClient = optimizationClient;
    }

    @PostMapping("/optimize")
    public ResponseEntity<JsonNode> optimizeCorridorHoldings(@RequestBody Map<String, Object> requestPayload) {
        JsonNode result = optimizationClient.requestHoldingOptimization(requestPayload);
        return ResponseEntity.ok(result);
    }

    @GetMapping("/health")
    public Map<String, Object> getMlHealth() {
        boolean healthy = optimizationClient.isServiceHealthy();
        return Map.of(
                "fastapiConnected", healthy,
                "engine", healthy ? "FASTAPI_XGBOOST_CPSAT" : "EMBEDDED_FALLBACK"
        );
    }
}
