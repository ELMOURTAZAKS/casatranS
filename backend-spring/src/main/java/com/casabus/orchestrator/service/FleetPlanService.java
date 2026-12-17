package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.FleetBusEntity;
import com.casabus.orchestrator.domain.TransitRouteEntity;
import com.casabus.orchestrator.repository.jpa.FleetBusRepository;
import com.casabus.orchestrator.repository.jpa.TransitRouteRepository;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

@Service
public class FleetPlanService {

    private final TransitRouteRepository routeRepository;
    private final FleetBusRepository busRepository;
    private final SimulationCommandService commandService;

    public FleetPlanService(
            TransitRouteRepository routeRepository,
            FleetBusRepository busRepository,
            SimulationCommandService commandService) {
        this.routeRepository = routeRepository;
        this.busRepository = busRepository;
        this.commandService = commandService;
    }

    public void configureFleetPlan(String routeId, int busesPerDirection, int headwaySeconds, int capacity) {
        if (routeId == null || routeId.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "routeId is required");
        }
        if (busesPerDirection < 1 || busesPerDirection > 50) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "busesPerDirection must be between 1 and 50");
        }
        if (headwaySeconds < 60 || headwaySeconds > 14_400) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "headwaySeconds must be between 60 and 14400");
        }
        if (capacity < 1 || capacity > 200) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "capacity must be between 1 and 200");
        }

        TransitRouteEntity route = routeRepository.findById(routeId)
                .filter(TransitRouteEntity::isActive)
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.NOT_FOUND, "Active route not found: " + routeId));

        List<FleetBusEntity> existingBuses = busRepository.findByRoute_RouteId(routeId);
        Map<String, FleetBusEntity> busesById = new HashMap<>();
        List<FleetBusEntity> rowsToSave = new ArrayList<>(existingBuses);
        for (FleetBusEntity bus : existingBuses) {
            busesById.put(bus.getBusId(), bus);
            bus.setActive(false);
        }

        configureDirection(route, existingBuses, busesById, rowsToSave, "OUTBOUND", busesPerDirection,
                headwaySeconds, capacity);
        configureDirection(route, existingBuses, busesById, rowsToSave, "INBOUND", busesPerDirection,
                headwaySeconds, capacity);

        busRepository.saveAll(rowsToSave);

        if (!commandService.dispatchCommand(Map.of("type", "sim:refreshFleet"))) {
            throw new ResponseStatusException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "Fleet plan was saved, but the simulation refresh command could not be queued");
        }
    }

    private void configureDirection(
            TransitRouteEntity route,
            List<FleetBusEntity> existingBuses,
            Map<String, FleetBusEntity> busesById,
            List<FleetBusEntity> rowsToSave,
            String direction,
            int busesPerDirection,
            int headwaySeconds,
            int capacity) {
        FleetBusEntity template = existingBuses.stream()
                .filter(bus -> direction.equalsIgnoreCase(bus.getDirection()))
                .filter(bus -> bus.getTripId() != null && !bus.getTripId().startsWith("SIM_"))
                .min(Comparator.comparing(FleetBusEntity::getDepartureSec))
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.CONFLICT, "No GTFS-backed " + direction + " fleet template for route "
                                + route.getRouteId()));

        for (int ordinal = 1; ordinal <= busesPerDirection; ordinal++) {
            FleetBusEntity bus;
            if (ordinal == 1) {
                bus = template;
            } else {
                String busId = "BUS_" + route.getRouteId() + "_" + direction + "_" + ordinal;
                String directionCode = direction.equals("OUTBOUND") ? "OUT" : "IN";
                String fleetCode = route.getShortName() + "-" + directionCode + "-"
                        + String.format("%02d", ordinal);
                if (busId.length() > 64 || fleetCode.length() > 32) {
                    throw new ResponseStatusException(
                            HttpStatus.BAD_REQUEST, "Generated bus identifier exceeds the database limit");
                }
                bus = busesById.get(busId);
                if (bus == null) {
                    bus = new FleetBusEntity();
                    bus.setBusId(busId);
                    rowsToSave.add(bus);
                    busesById.put(busId, bus);
                }
                bus.setFleetCode(fleetCode);
                bus.setSumoVehicleId(fleetCode);
                bus.setTripId("SIM_" + fleetCode);
                bus.setShapeId(template.getShapeId());
                bus.setServiceDate(template.getServiceDate());
            }

            bus.setRoute(route);
            bus.setCapacity(capacity);
            bus.setActive(true);
            bus.setDepartureSec(template.getDepartureSec() + (ordinal - 1) * headwaySeconds);
            bus.setDirection(direction);
        }
    }
}
