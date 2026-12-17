package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.FleetBusEntity;
import com.casabus.orchestrator.domain.TransitRouteEntity;
import com.casabus.orchestrator.domain.TransitStopEntity;
import com.casabus.orchestrator.repository.jpa.FleetBusRepository;
import com.casabus.orchestrator.repository.jpa.TransitRouteRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Service
public class TransitManifestService {

    private final TransitRouteRepository routeRepository;
    private final FleetBusRepository busRepository;
    private final ObjectMapper objectMapper;

    @Value("${casabus.sumo.catalogue-path:classpath:sumo/casablanca/sumo_route_catalogue.json}")
    private Resource catalogueResource;

    @Value("${casabus.sumo.route-map-path:classpath:sumo/casablanca/sumo_route_map.json}")
    private Resource routeMapResource;

    public TransitManifestService(
            TransitRouteRepository routeRepository,
            FleetBusRepository busRepository,
            ObjectMapper objectMapper) {
        this.routeRepository = routeRepository;
        this.busRepository = busRepository;
        this.objectMapper = objectMapper;
    }

    public List<Map<String, Object>> getActiveRoutes() {
        return routeRepository.findByActiveTrue().stream()
                .sorted(Comparator.comparing(TransitRouteEntity::getShortName, Comparator.nullsLast(String::compareTo)))
                .map(route -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("routeId", route.getRouteId());
                    item.put("shortName", route.getShortName());
                    item.put("longName", route.getLongName());
                    item.put("sumoRouteId", route.getSumoRouteId());
                    item.put("outboundSumoRouteId", route.getOutboundSumoRouteId());
                    item.put("inboundSumoRouteId", route.getInboundSumoRouteId());
                    item.put("sourceGtfsRouteId", route.getSourceGtfsRouteId());
                    item.put("serviceDate", route.getServiceDate());
                    item.put("sumoEdges", route.getSumoEdges() == null
                            ? new String[0]
                            : route.getSumoEdges().trim().isEmpty()
                                    ? new String[0]
                                    : route.getSumoEdges().trim().split("\\s+"));
                    item.put("active", route.isActive());

                    // Georeferenced geometry from SUMO network
                    item.put("outboundShape", parseShape(route.getOutboundShape(), route.getRouteId(), "outbound"));
                    item.put("inboundShape", parseShape(route.getInboundShape(), route.getRouteId(), "inbound"));
                    item.put("outboundGeometryAuthority", route.getOutboundGeometryAuthority());
                    item.put("inboundGeometryAuthority", route.getInboundGeometryAuthority());
                    item.put("stopsGeometryAuthority", route.getStopsGeometryAuthority());

                    item.put("stops", getStops(route, findCatalogueRoute(route.getRouteId())));
                    return item;
                })
                .toList();
    }

    public List<Map<String, Object>> getActiveFleet() {
        return busRepository.findByActiveTrue().stream()
                .sorted(Comparator.comparing(FleetBusEntity::getFleetCode, Comparator.nullsLast(String::compareTo)))
                .map(bus -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("busId", bus.getBusId());
                    item.put("fleetCode", bus.getFleetCode());
                    item.put("sumoVehicleId", bus.getSumoVehicleId());
                    item.put("routeId", bus.getRoute().getRouteId());
                    item.put("routeShortName", bus.getRoute().getShortName());
                    item.put("sumoRouteId", bus.getRoute().getSumoRouteId());
                    item.put("capacity", bus.getCapacity());
                    item.put("departureSec", bus.getDepartureSec());
                    item.put("direction", bus.getDirection() == null ? "OUTBOUND" : bus.getDirection());
                    item.put("tripId", bus.getTripId());
                    item.put("shapeId", bus.getShapeId());
                    item.put("serviceDate", bus.getServiceDate());
                    item.put("active", bus.isActive());
                    return item;
                })
                .toList();
    }

    public Map<String, Object> getSumoManifest() {
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("source", "SPRING_CANONICAL_MANIFEST");
        manifest.put("routes", getActiveRoutes());
        manifest.put("fleet", getActiveFleet());
        return manifest;
    }

    private List<Map<String, Object>> getStops(TransitRouteEntity route, JsonNode catalogueRoute) {
        return route.getStops().stream()
                .sorted(Comparator
                        .comparing(TransitStopEntity::getDirection, Comparator.nullsLast(String::compareTo))
                        .thenComparing(TransitStopEntity::getSequence, Comparator.nullsLast(Integer::compareTo)))
                .map(stop -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("stopId", stop.getStopId());
                    item.put("gtfsStopId", stop.getGtfsStopId());
                    item.put("direction", stop.getDirection());
                    item.put("name", stop.getName());
                    item.put("sequence", stop.getSequence());
                    item.put("sumoBusStopId", stop.getSumoBusStopId());
                    item.put("sumoLaneId", stop.getSumoLaneId());
                    item.put("startPosM", stop.getStartPosM());
                    item.put("endPosM", stop.getEndPosM());

                    // Georeferenced position
                    item.put("lat", stop.getLat());
                    item.put("lng", stop.getLng());
                    item.put("geometryAuthority", stop.getGeometryAuthority());
                    item.put("isControlPoint", stop.getIsControlPoint());
                    item.put("arrivalRatePaxPerMin", stop.getArrivalRatePaxPerMin());
                    JsonNode scheduledStop = findScheduledStop(catalogueRoute, stop);
                    item.put("scheduledArrivalTimeSec", numberOrNull(scheduledStop, "scheduledArrivalTimeSec"));
                    item.put("scheduledDepartureTimeSec", numberOrNull(scheduledStop, "scheduledDepartureTimeSec"));
                    return item;
                })
                .toList();
    }

    private JsonNode findCatalogueRoute(String routeId) {
        JsonNode catalogue = readOptionalJson(catalogueResource);
        if (catalogue != null && catalogue.path("routes").isArray()) {
            for (JsonNode route : catalogue.path("routes")) {
                if (routeId.equals(route.path("routeId").asText())) {
                    return route;
                }
            }
        }

        JsonNode routeMap = readOptionalJson(routeMapResource);
        if (routeMap != null && routeId.equals(routeMap.path("routeId").asText())) {
            return routeMap;
        }
        return null;
    }

    private JsonNode readOptionalJson(Resource resource) {
        if (resource == null || !resource.exists()) {
            return null;
        }
        try (InputStream input = resource.getInputStream()) {
            return objectMapper.readTree(input);
        } catch (IOException e) {
            throw new IllegalStateException("Unable to read SUMO route schedule resource " + resource, e);
        }
    }

    private JsonNode findScheduledStop(JsonNode route, TransitStopEntity stop) {
        if (route == null || stop.getDirection() == null) {
            return null;
        }
        JsonNode stops = route.path(stop.getDirection().toLowerCase()).path("stops");
        if (!stops.isArray()) {
            return null;
        }
        for (JsonNode candidate : stops) {
            if (stop.getSumoBusStopId().equals(candidate.path("sumoBusStopId").asText())) {
                return candidate;
            }
        }
        return null;
    }

    private Integer numberOrNull(JsonNode node, String field) {
        return node != null && node.path(field).isNumber() ? node.path(field).asInt() : null;
    }

    private List<Map<String, Double>> parseShape(String shapeJson, String routeId, String direction) {
        if (shapeJson == null || shapeJson.isBlank()) {
            return List.of();
        }
        try {
            return objectMapper.readValue(shapeJson, new TypeReference<>() {});
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(
                    "Invalid stored " + direction + " SUMO shape for route " + routeId,
                    e);
        }
    }
}
