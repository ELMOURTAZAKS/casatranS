package com.casabus.orchestrator.repository.mongo;

import com.casabus.orchestrator.domain.BusTelemetryDocument;
import org.springframework.data.mongodb.repository.MongoRepository;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface BusTelemetryRepository extends MongoRepository<BusTelemetryDocument, String> {
    List<BusTelemetryDocument> findByRunId(String runId);
    List<BusTelemetryDocument> findTop50ByBusIdOrderByRecordedAtDesc(String busId);
    List<BusTelemetryDocument> findByRouteIdAndBunchingStatus(String routeId, String bunchingStatus);
}
