package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.GtfsFeedEntity;
import org.springframework.data.jpa.repository.JpaRepository;

public interface GtfsFeedRepository extends JpaRepository<GtfsFeedEntity, String> {
	java.util.Optional<GtfsFeedEntity> findFirstBySha256(String sha256);
}
