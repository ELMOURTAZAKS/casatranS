package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.service.SimulationCommandService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@RequestMapping("/api/command")
@CrossOrigin(origins = "*")
public class SimulationCommandController {

    private final SimulationCommandService commandService;

    public SimulationCommandController(SimulationCommandService commandService) {
        this.commandService = commandService;
    }

    @PostMapping
    public ResponseEntity<Map<String, Object>> executeCommand(@RequestBody Map<String, Object> commandPayload) {
        commandService.dispatchCommand(commandPayload);
        return ResponseEntity.ok(Map.of("ok", true, "dispatched", true));
    }
}
