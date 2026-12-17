package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.FleetBusEntity;
import com.casabus.orchestrator.domain.TransitRouteEntity;
import com.casabus.orchestrator.repository.jpa.FleetBusRepository;
import com.casabus.orchestrator.repository.jpa.TransitRouteRepository;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyIterable;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class FleetPlanServiceTest {

    @Test
    void createsEightActiveBusesWithFifteenMinuteDirectionalHeadways() {
        TransitRouteRepository routeRepository = mock(TransitRouteRepository.class);
        FleetBusRepository busRepository = mock(FleetBusRepository.class);
        SimulationCommandService commandService = mock(SimulationCommandService.class);
        TransitRouteEntity route = route("CAS_L05", "L05");
        FleetBusEntity outbound = bus(route, "BUS_CAS_L05_OUTBOUND", "L05-OUTBOUND", "OUTBOUND",
                "GTFS_OUTBOUND", 28_800);
        FleetBusEntity inbound = bus(route, "BUS_CAS_L05_INBOUND", "L05-INBOUND", "INBOUND",
                "GTFS_INBOUND", 25_200);
        when(routeRepository.findById("CAS_L05")).thenReturn(Optional.of(route));
        when(busRepository.findByRoute_RouteId("CAS_L05")).thenReturn(List.of(outbound, inbound));
        when(commandService.dispatchCommand(any())).thenReturn(true);
        when(busRepository.saveAll(anyIterable())).thenAnswer(invocation -> invocation.getArgument(0));

        FleetPlanService service = new FleetPlanService(routeRepository, busRepository, commandService);
        service.configureFleetPlan("CAS_L05", 4, 900, 85);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Iterable<FleetBusEntity>> savedFleetCaptor =
                (ArgumentCaptor<Iterable<FleetBusEntity>>) (ArgumentCaptor<?>) ArgumentCaptor.forClass(Iterable.class);
        verify(busRepository).saveAll(savedFleetCaptor.capture());
        List<FleetBusEntity> fleet = new ArrayList<>();
        savedFleetCaptor.getValue().forEach(fleet::add);

        for (String direction : List.of("OUTBOUND", "INBOUND")) {
            List<FleetBusEntity> directionalFleet = fleet.stream()
                    .filter(FleetBusEntity::isActive)
                    .filter(bus -> direction.equals(bus.getDirection()))
                    .sorted(java.util.Comparator.comparing(FleetBusEntity::getDepartureSec))
                    .toList();
            assertEquals(4, directionalFleet.size());
            for (int i = 1; i < directionalFleet.size(); i++) {
                assertEquals(900, directionalFleet.get(i).getDepartureSec()
                        - directionalFleet.get(i - 1).getDepartureSec());
            }
            assertTrue(directionalFleet.stream()
                    .allMatch(bus -> bus.getFleetCode().equals(bus.getSumoVehicleId())));
        }
        assertTrue(fleet.stream().anyMatch(bus -> bus.getTripId().equals("SIM_L05-OUT-02")));
        verify(commandService).dispatchCommand(java.util.Map.of("type", "sim:refreshFleet"));
    }

    @Test
    void rejectsHeadwaysOutsideSupportedRange() {
        FleetPlanService service = new FleetPlanService(
                mock(TransitRouteRepository.class),
                mock(FleetBusRepository.class),
                mock(SimulationCommandService.class));

        assertThrows(ResponseStatusException.class,
                () -> service.configureFleetPlan("CAS_L05", 4, 30, 85));
    }

    @Test
    void rejectsInactiveOrUnknownRoute() {
        TransitRouteRepository routeRepository = mock(TransitRouteRepository.class);
        when(routeRepository.findById("CAS_L05")).thenReturn(Optional.empty());
        FleetPlanService service = new FleetPlanService(
                routeRepository, mock(FleetBusRepository.class), mock(SimulationCommandService.class));

        ResponseStatusException error = assertThrows(ResponseStatusException.class,
                () -> service.configureFleetPlan("CAS_L05", 4, 900, 85));

        assertEquals(404, error.getStatusCode().value());
    }

    private TransitRouteEntity route(String routeId, String shortName) {
        TransitRouteEntity route = new TransitRouteEntity();
        route.setRouteId(routeId);
        route.setShortName(shortName);
        route.setActive(true);
        return route;
    }

    private FleetBusEntity bus(
            TransitRouteEntity route,
            String busId,
            String fleetCode,
            String direction,
            String tripId,
            int departureSec) {
        FleetBusEntity bus = new FleetBusEntity();
        bus.setBusId(busId);
        bus.setFleetCode(fleetCode);
        bus.setSumoVehicleId(fleetCode);
        bus.setRoute(route);
        bus.setCapacity(85);
        bus.setActive(true);
        bus.setDirection(direction);
        bus.setTripId(tripId);
        bus.setDepartureSec(departureSec);
        return bus;
    }
}
