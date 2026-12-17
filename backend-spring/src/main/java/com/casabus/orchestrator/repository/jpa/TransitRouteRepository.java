package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.TransitRouteEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface TransitRouteRepository extends JpaRepository<TransitRouteEntity, String> {
    List<TransitRouteEntity> findByActiveTrue();
}
