package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.FleetBusEntity;
import com.casabus.orchestrator.domain.TransitStopEntity;
import com.casabus.orchestrator.repository.jpa.FleetBusRepository;
import com.casabus.orchestrator.repository.jpa.TransitRouteRepository;
import com.casabus.orchestrator.repository.jpa.TransitStopRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.Resource;

import java.lang.reflect.Field;
import java.util.Map;
import java.util.Optional;
import java.util.function.Function;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class GeoreferencedRouteSeederTest {

    @Test
    void seedsL05TripFleetAndGeoreferencedStops() throws Exception {
        TransitRouteRepository routeRepository = mock(TransitRouteRepository.class);
        TransitStopRepository stopRepository = mock(TransitStopRepository.class);
        FleetBusRepository busRepository = mock(FleetBusRepository.class);
        when(routeRepository.findById(anyString())).thenReturn(Optional.empty());
        when(stopRepository.findById(anyString())).thenReturn(Optional.empty());
        when(busRepository.findById(anyString())).thenReturn(Optional.empty());

        GeoreferencedRouteSeeder seeder = new GeoreferencedRouteSeeder(
                routeRepository, stopRepository, busRepository, new ObjectMapper());
        setResource(seeder, "routeMapResource", "sumo/casablanca/sumo_route_map.json");
        setResource(seeder, "shapeGeometryResource", "sumo/casablanca/shape_geometry.json");
        seeder.run(null);

        ArgumentCaptor<FleetBusEntity> buses = ArgumentCaptor.forClass(FleetBusEntity.class);
        verify(busRepository, times(2)).save(buses.capture());
        Map<String, FleetBusEntity> busesByDirection = buses.getAllValues().stream()
                .collect(Collectors.toMap(FleetBusEntity::getDirection, Function.identity()));

        FleetBusEntity outbound = busesByDirection.get("OUTBOUND");
        assertEquals("L005_1_WEEKDAY_20260507-LJ905-48629-7129", outbound.getTripId());
        assertEquals(28_800, outbound.getDepartureSec());
        assertEquals(outbound.getFleetCode(), outbound.getSumoVehicleId());

        FleetBusEntity inbound = busesByDirection.get("INBOUND");
        assertEquals("L005_0_WEEKDAY_20260507-LJ905-48629-7014", inbound.getTripId());
        assertEquals(25_200, inbound.getDepartureSec());
        assertEquals(inbound.getFleetCode(), inbound.getSumoVehicleId());

        ArgumentCaptor<TransitStopEntity> stops = ArgumentCaptor.forClass(TransitStopEntity.class);
        verify(stopRepository, atLeastOnce()).save(stops.capture());
        TransitStopEntity mappedStop = stops.getAllValues().stream()
                .filter(stop -> "L05_OUTBOUND_02".equals(stop.getStopId()))
                .findFirst()
                .orElseThrow();
        assertEquals(mappedStop.getStopId(), mappedStop.getSumoBusStopId());
        assertNotEquals(mappedStop.getSumoLaneId(), mappedStop.getSumoBusStopId());
        assertNotNull(mappedStop.getLat());
        assertNotNull(mappedStop.getLng());
        assertTrue(mappedStop.getLat() > 33 && mappedStop.getLat() < 34);
        assertTrue(mappedStop.getLng() > -8 && mappedStop.getLng() < -7);
    }

    private void setResource(GeoreferencedRouteSeeder seeder, String fieldName, String path) throws Exception {
        Field field = GeoreferencedRouteSeeder.class.getDeclaredField(fieldName);
        field.setAccessible(true);
        Resource resource = new ClassPathResource(path);
        field.set(seeder, resource);
    }
}
