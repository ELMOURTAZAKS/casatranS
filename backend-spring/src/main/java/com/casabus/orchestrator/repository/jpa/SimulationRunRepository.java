package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.SimulationRunEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.UUID;

@Repository
public interface SimulationRunRepository extends JpaRepository<SimulationRunEntity, UUID> {
    List<SimulationRunEntity> findTop20ByOrderByCreatedAtDesc();
    List<SimulationRunEntity> findByScenarioOrderByCreatedAtDesc(String scenario);
}
