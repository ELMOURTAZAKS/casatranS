package com.casabus.orchestrator.repository.jpa;

import com.casabus.orchestrator.domain.GtfsRouteAuditEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface GtfsRouteAuditRepository extends JpaRepository<GtfsRouteAuditEntity, String> {
    List<GtfsRouteAuditEntity> findByFeed_FeedIdOrderByShortNameAsc(String feedId);
    Optional<GtfsRouteAuditEntity> findByFeed_FeedIdAndRouteId(String feedId, String routeId);
}
