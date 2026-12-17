package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.service.TransitManifestService;
import com.casabus.orchestrator.service.FleetPlanService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

@RestController
@RequestMapping("/api/transit")
public class TransitManifestController {

    private final TransitManifestService manifestService;
    private final FleetPlanService fleetPlanService;

    public TransitManifestController(
            TransitManifestService manifestService,
            FleetPlanService fleetPlanService) {
        this.manifestService = manifestService;
        this.fleetPlanService = fleetPlanService;
    }

    @GetMapping("/routes")
    public List<Map<String, Object>> getRoutes() {
        return manifestService.getActiveRoutes();
    }

    @GetMapping("/fleet")
    public List<Map<String, Object>> getFleet() {
        return manifestService.getActiveFleet();
    }

    @GetMapping("/manifest/sumo")
    public Map<String, Object> getSumoManifest() {
        return manifestService.getSumoManifest();
    }

    @PutMapping("/fleet/plan")
    public ResponseEntity<Map<String, Object>> configureFleetPlan(@RequestBody FleetPlanRequest request) {
        fleetPlanService.configureFleetPlan(
                request.routeId(), request.busesPerDirection(), request.headwaySeconds(), request.capacity());
        List<Map<String, Object>> routeFleet = manifestService.getActiveFleet().stream()
                .filter(bus -> request.routeId().equals(bus.get("routeId")))
                .collect(Collectors.toList());
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(Map.of(
                "routeId", request.routeId(),
                "busesPerDirection", request.busesPerDirection(),
                "headwaySeconds", request.headwaySeconds(),
                "activeBusCount", routeFleet.size(),
                "fleet", routeFleet,
                "refreshQueued", true));
    }

    public record FleetPlanRequest(String routeId, int busesPerDirection, int headwaySeconds, int capacity) {}
}
