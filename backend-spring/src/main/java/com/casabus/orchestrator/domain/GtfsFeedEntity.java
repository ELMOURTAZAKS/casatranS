package com.casabus.orchestrator.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "gtfs_feeds")
public class GtfsFeedEntity {

    @Id
    @Column(name = "feed_id", nullable = false, length = 36)
    private String feedId;

    @Column(name = "source_name", nullable = false, length = 255)
    private String sourceName;

    @Column(name = "sha256", nullable = false, length = 64)
    private String sha256;

    @Column(name = "status", nullable = false, length = 32)
    private String status;

    @Column(name = "route_count", nullable = false)
    private int routeCount;

    @Column(name = "trip_count", nullable = false)
    private int tripCount;

    @Column(name = "stop_count", nullable = false)
    private int stopCount;

    @Column(name = "imported_at", nullable = false)
    private Instant importedAt;

    @Column(name = "report_json", columnDefinition = "text")
    private String reportJson;

    public GtfsFeedEntity() {
        this.feedId = UUID.randomUUID().toString();
    }

    public String getFeedId() { return feedId; }
    public void setFeedId(String feedId) { this.feedId = feedId; }
    public String getSourceName() { return sourceName; }
    public void setSourceName(String sourceName) { this.sourceName = sourceName; }
    public String getSha256() { return sha256; }
    public void setSha256(String sha256) { this.sha256 = sha256; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public int getRouteCount() { return routeCount; }
    public void setRouteCount(int routeCount) { this.routeCount = routeCount; }
    public int getTripCount() { return tripCount; }
    public void setTripCount(int tripCount) { this.tripCount = tripCount; }
    public int getStopCount() { return stopCount; }
    public void setStopCount(int stopCount) { this.stopCount = stopCount; }
    public Instant getImportedAt() { return importedAt; }
    public void setImportedAt(Instant importedAt) { this.importedAt = importedAt; }
    public String getReportJson() { return reportJson; }
    public void setReportJson(String reportJson) { this.reportJson = reportJson; }
}
