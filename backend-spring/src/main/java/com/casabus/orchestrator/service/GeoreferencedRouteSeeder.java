package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.FleetBusEntity;
import com.casabus.orchestrator.domain.TransitRouteEntity;
import com.casabus.orchestrator.domain.TransitStopEntity;
import com.casabus.orchestrator.repository.jpa.FleetBusRepository;
import com.casabus.orchestrator.repository.jpa.TransitRouteRepository;
import com.casabus.orchestrator.repository.jpa.TransitStopRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

@Component
public class GeoreferencedRouteSeeder implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(GeoreferencedRouteSeeder.class);

    private final TransitRouteRepository routeRepository;
    private final TransitStopRepository stopRepository;
    private final FleetBusRepository busRepository;
    private final ObjectMapper objectMapper;

    @Value("${casabus.sumo.catalogue-path:classpath:sumo/casablanca/sumo_route_catalogue.json}")
    private Resource catalogueResource;

    @Value("${casabus.sumo.route-map-path:classpath:sumo/casablanca/sumo_route_map.json}")
    private Resource routeMapResource;

    @Value("${casabus.sumo.shape-geometry-path:classpath:sumo/casablanca/shape_geometry.json}")
    private Resource shapeGeometryResource;

    @Value("${casabus.sumo.shape-catalogue-path:classpath:sumo/casablanca/shape_geometry_catalogue.json}")
    private Resource shapeCatalogueResource;

    public GeoreferencedRouteSeeder(
            TransitRouteRepository routeRepository,
            TransitStopRepository stopRepository,
            FleetBusRepository busRepository,
            ObjectMapper objectMapper) {
        this.routeRepository = routeRepository;
        this.stopRepository = stopRepository;
        this.busRepository = busRepository;
        this.objectMapper = objectMapper;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        log.info("Starting georeferenced route seeding...");
        try {
            JsonNode catalogue = loadJson(catalogueResource);
            if (catalogue != null && catalogue.has("routes") && catalogue.get("routes").isArray()) {
                int seeded = 0;
                for (JsonNode route : catalogue.get("routes")) {
                    JsonNode outboundShape = shapeForRoute(route, "outbound");
                    JsonNode inboundShape = shapeForRoute(route, "inbound");
                    seedRoute(route, outboundShape, inboundShape);
                    seeded++;
                }
                log.info("Georeferenced route catalogue seeding completed: {} routes", seeded);
                return;
            }

            JsonNode routeMap = loadJson(routeMapResource);
            if (routeMap == null) {
                log.warn("No SUMO route catalogue or route map found; skipping seeding");
                return;
            }
            JsonNode shapeGeometry = loadJson(shapeGeometryResource);
            seedRoute(
                    routeMap,
                    shapeGeometry == null ? null : shapeGeometry.get("outbound"),
                    shapeGeometry == null ? null : shapeGeometry.get("inbound"));
            log.info("Georeferenced L05 compatibility route seeding completed");
        } catch (Exception e) {
            log.error("Failed to seed georeferenced routes", e);
            throw new RuntimeException("Seeding failed", e);
        }
    }

    private JsonNode shapeForRoute(JsonNode route, String direction) {
        JsonNode shapeResource = loadJson(shapeCatalogueResource);
        if (shapeResource == null) {
            shapeResource = loadJson(shapeGeometryResource);
        }
        if (shapeResource == null) {
            return null;
        }
        JsonNode routes = shapeResource.get("routes");
        if (routes != null) {
            return routes.path(route.get("routeId").asText()).get(direction);
        }
        return shapeResource.get(direction);
    }

    private JsonNode loadJson(Resource resource) {
        if (resource == null || !resource.exists()) {
            return null;
        }
        try (InputStream input = resource.getInputStream()) {
            return objectMapper.readTree(input);
        } catch (IOException e) {
            throw new RuntimeException("Unable to read SUMO JSON resource " + resource, e);
        }
    }

    private void seedRoute(JsonNode routeMap, JsonNode outboundShape, JsonNode inboundShape) {
        JsonNode outbound = routeMap.get("outbound");
        JsonNode inbound = routeMap.get("inbound");
        JsonNode loop = routeMap.get("loop");
        if (outbound == null || inbound == null) {
            throw new IllegalArgumentException("SUMO route data requires outbound and inbound sections");
        }
        if (outboundShape == null || inboundShape == null
                || !outboundShape.isArray() || !inboundShape.isArray()
                || outboundShape.isEmpty() || inboundShape.isEmpty()) {
            throw new IllegalArgumentException("SUMO route data requires non-empty directional shapes");
        }

        String routeId = routeMap.get("routeId").asText();
        String shortName = routeMap.get("shortName").asText();
        String sourceGtfsRouteId = routeMap.path("sourceGtfsRouteId").asText(routeId);
        String mappingAuthority = routeMap.path("mappingAuthority").asText("SUMO_LANE_GEOMETRY");
        if (!"SUMO_LANE_GEOMETRY".equals(mappingAuthority)) {
            throw new IllegalArgumentException("Refusing to seed route without SUMO lane geometry");
        }

        TransitRouteEntity route = routeRepository.findById(routeId).orElseGet(() -> {
            TransitRouteEntity created = new TransitRouteEntity();
            created.setRouteId(routeId);
            return created;
        });
        route.setShortName(shortName);
        route.setLongName(routeMap.path("longName").asText(sourceGtfsRouteId + " - Georeferenced SUMO"));
        route.setSourceGtfsRouteId(sourceGtfsRouteId);
        route.setServiceDate(routeMap.path("serviceDate").asText(null));
        route.setOutboundSumoRouteId(outbound.path("sumoRouteId").asText());
        route.setInboundSumoRouteId(inbound.path("sumoRouteId").asText());
        route.setSumoRouteId(outbound.path("sumoRouteId").asText());
        route.setOutboundSumoEdges(joinEdges(outbound.path("edges")));
        route.setInboundSumoEdges(joinEdges(inbound.path("edges")));

        List<String> allEdges = new ArrayList<>();
        addEdges(allEdges, outbound.path("edges"));
        addEdges(allEdges, inbound.path("edges"));
        if (loop != null) {
            addEdges(allEdges, loop.path("connectorEdges"));
        }
        route.setSumoEdges(String.join(" ", allEdges));
        route.setActive(true);
        route.setOutboundGeometryAuthority(mappingAuthority);
        route.setInboundGeometryAuthority(mappingAuthority);
        route.setStopsGeometryAuthority(mappingAuthority);
        route.setOutboundShape(writeJson(outboundShape));
        route.setInboundShape(writeJson(inboundShape));
        routeRepository.save(route);

        seedStops(route, outbound, "OUTBOUND");
        seedStops(route, inbound, "INBOUND");
        seedFleet(route, outbound, inbound);
    }

    private String writeJson(JsonNode value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception e) {
            throw new IllegalArgumentException("Unable to serialize SUMO shape", e);
        }
    }

    private void addEdges(List<String> target, JsonNode edges) {
        if (edges == null || !edges.isArray()) {
            return;
        }
        Iterator<JsonNode> iterator = edges.elements();
        while (iterator.hasNext()) {
            target.add(iterator.next().asText());
        }
    }

    private String joinEdges(JsonNode edges) {
        List<String> values = new ArrayList<>();
        addEdges(values, edges);
        return String.join(" ", values);
    }

    private void seedStops(TransitRouteEntity route, JsonNode directionData, String direction) {
        JsonNode stops = directionData.path("stops");
        if (!stops.isArray()) {
            return;
        }
        int sequence = 1;
        for (JsonNode stopNode : stops) {
            String stopId = stopNode.path("stopId").asText(
                    route.getShortName() + "_" + direction + "_" + String.format("%02d", sequence));
            TransitStopEntity stop = stopRepository.findById(stopId).orElseGet(TransitStopEntity::new);
            stop.setStopId(stopId);
            stop.setGtfsStopId(stopNode.path("gtfsStopId").asText(null));
            stop.setDirection(direction);
            stop.setRoute(route);
            stop.setName(stopNode.path("name").asText(stopId));
            stop.setSequence(stopNode.path("sequence").asInt(sequence));
            stop.setSumoBusStopId(stopNode.path("sumoBusStopId").asText(stopId));
            stop.setSumoLaneId(stopNode.path("laneId").asText());
            stop.setStartPosM(stopNode.path("startPosM").asDouble());
            stop.setEndPosM(stopNode.path("endPosM").asDouble());
            stop.setLat(stopNode.has("lat") ? stopNode.get("lat").asDouble() : null);
            stop.setLng(stopNode.has("lng") ? stopNode.get("lng").asDouble() : null);
            stop.setGeometryAuthority("SUMO_LANE_GEOMETRY");
            stop.setIsControlPoint(stopNode.path("isControlPoint").asBoolean(false));
            stop.setArrivalRatePaxPerMin(stopNode.path("arrivalRatePaxPerMin").asDouble(1.0));
            stopRepository.save(stop);
            sequence++;
        }
    }

    private void seedFleet(TransitRouteEntity route, JsonNode outbound, JsonNode inbound) {
        seedRepresentativeBus(route, outbound, "OUTBOUND");
        seedRepresentativeBus(route, inbound, "INBOUND");
    }

    private void seedRepresentativeBus(TransitRouteEntity route, JsonNode directionData, String direction) {
        String tripId = directionData.path("tripId").asText();
        if (tripId.isBlank()) {
            return;
        }
        String busId = "BUS_" + route.getRouteId() + "_" + direction;
        String fleetCode = route.getShortName() + "-" + direction;
        FleetBusEntity bus = busRepository.findById(busId).orElseGet(FleetBusEntity::new);
        bus.setBusId(busId);
        bus.setFleetCode(fleetCode);
        bus.setSumoVehicleId(fleetCode);
        bus.setRoute(route);
        bus.setCapacity(85);
        bus.setActive(true);
        bus.setDepartureSec(parseDepartureSec(directionData.path("departureTime").asText()));
        bus.setDirection(direction);
        bus.setTripId(tripId);
        bus.setShapeId(directionData.path("shapeId").asText(null));
        bus.setServiceDate(route.getServiceDate());
        busRepository.save(bus);
    }

    private int parseDepartureSec(String departureTime) {
        if (departureTime == null || departureTime.isBlank()) {
            return 0;
        }
        String[] parts = departureTime.split(":");
        if (parts.length < 2) {
            return 0;
        }
        try {
            return Integer.parseInt(parts[0]) * 3600
                    + Integer.parseInt(parts[1]) * 60
                    + (parts.length > 2 ? Integer.parseInt(parts[2]) : 0);
        } catch (NumberFormatException e) {
            return 0;
        }
    }
}
