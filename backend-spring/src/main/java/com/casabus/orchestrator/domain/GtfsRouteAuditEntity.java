package com.casabus.orchestrator.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;
import com.fasterxml.jackson.annotation.JsonIgnore;

import java.util.UUID;

@Entity
@Table(name = "gtfs_route_audits")
public class GtfsRouteAuditEntity {

    @Id
    @Column(name = "audit_id", nullable = false, length = 36)
    private String auditId;

    @ManyToOne(optional = false)
    @JoinColumn(name = "feed_id", nullable = false)
    @JsonIgnore
    private GtfsFeedEntity feed;

    @Column(name = "route_id", nullable = false, length = 64)
    private String routeId;

    @Column(name = "short_name", nullable = false, length = 32)
    private String shortName;

    @Column(name = "long_name", nullable = false, length = 255)
    private String longName;

    @Column(name = "status", nullable = false, length = 32)
    private String status;

    @Column(name = "trip_count", nullable = false)
    private int tripCount;

    @Column(name = "usable_trip_count", nullable = false)
    private int usableTripCount;

    @Column(name = "max_stop_count", nullable = false)
    private int maxStopCount;

    @Column(name = "shape_point_count", nullable = false)
    private int shapePointCount;

    @Column(name = "max_lateral_error_m")
    private Double maxLateralErrorM;

    @Column(name = "rejection_reasons", length = 4000)
    private String rejectionReasons;

    public GtfsRouteAuditEntity() {
        this.auditId = UUID.randomUUID().toString();
    }

    public String getAuditId() { return auditId; }
    public GtfsFeedEntity getFeed() { return feed; }
    public void setFeed(GtfsFeedEntity feed) { this.feed = feed; }
    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getShortName() { return shortName; }
    public void setShortName(String shortName) { this.shortName = shortName; }
    public String getLongName() { return longName; }
    public void setLongName(String longName) { this.longName = longName; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public int getTripCount() { return tripCount; }
    public void setTripCount(int tripCount) { this.tripCount = tripCount; }
    public int getUsableTripCount() { return usableTripCount; }
    public void setUsableTripCount(int usableTripCount) { this.usableTripCount = usableTripCount; }
    public int getMaxStopCount() { return maxStopCount; }
    public void setMaxStopCount(int maxStopCount) { this.maxStopCount = maxStopCount; }
    public int getShapePointCount() { return shapePointCount; }
    public void setShapePointCount(int shapePointCount) { this.shapePointCount = shapePointCount; }
    public Double getMaxLateralErrorM() { return maxLateralErrorM; }
    public void setMaxLateralErrorM(Double maxLateralErrorM) { this.maxLateralErrorM = maxLateralErrorM; }
    public String getRejectionReasons() { return rejectionReasons; }
    public void setRejectionReasons(String rejectionReasons) { this.rejectionReasons = rejectionReasons; }
}
