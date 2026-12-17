package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.FleetBusEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface FleetBusRepository extends JpaRepository<FleetBusEntity, String> {
    List<FleetBusEntity> findByActiveTrue();
    List<FleetBusEntity> findByRoute_RouteId(String routeId);
}
