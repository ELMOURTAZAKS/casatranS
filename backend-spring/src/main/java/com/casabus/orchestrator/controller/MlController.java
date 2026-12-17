package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.client.FastApiOptimizationClient;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/ml")
@CrossOrigin(origins = "*")
public class MlController {

    private final FastApiOptimizationClient optimizationClient;

    public MlController(FastApiOptimizationClient optimizationClient) {
        this.optimizationClient = optimizationClient;
    }

    @GetMapping("/status")
    public ResponseEntity<JsonNode> getMlStatus() {
        return ResponseEntity.ok(optimizationClient.fetchMlHealth());
    }

    @PostMapping("/retrain")
    public ResponseEntity<JsonNode> retrainModels() {
        return ResponseEntity.ok(optimizationClient.triggerMlRetrain());
    }
}
