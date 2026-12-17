package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.TransitStopEntity;
import org.springframework.data.jpa.repository.JpaRepository;

public interface TransitStopRepository extends JpaRepository<TransitStopEntity, String> {
}
