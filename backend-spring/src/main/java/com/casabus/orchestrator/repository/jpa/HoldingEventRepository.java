package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.HoldingEventEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.UUID;

@Repository
public interface HoldingEventRepository extends JpaRepository<HoldingEventEntity, Long> {
    List<HoldingEventEntity> findByRunIdOrderByAppliedAtDesc(UUID runId);
    List<HoldingEventEntity> findTop50ByOrderByAppliedAtDesc();
    List<HoldingEventEntity> findByBusIdOrderByAppliedAtDesc(String busId);
}
