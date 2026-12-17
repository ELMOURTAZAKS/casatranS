package com.casabus.orchestrator.domain;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.index.Indexed;
import org.springframework.data.mongodb.core.mapping.Document;

import java.time.Instant;

@Document(collection = "bus_telemetry")
public class BusTelemetryDocument {

    @Id
    private String id;

    @Indexed
    private String runId;

    @Indexed
    private String busId;

    private String fleetCode;

    @Indexed
    private String routeId;

    private String direction;
    private Integer tripCount;
    private Double speedKmh;
    private Long forwardHeadwaySec;
    private Long physicalSpacingMeters;
    private String bunchingStatus;
    private String sumoEdgeId;
    private Integer sumoLaneIndex;
    private Integer passengerLoad;

    @Indexed
    private Instant recordedAt = Instant.now();

    public BusTelemetryDocument() {}

    public String getId() {
        return id;
    }

    public void setId(String id) {
        this.id = id;
    }

    public String getRunId() {
        return runId;
    }

    public void setRunId(String runId) {
        this.runId = runId;
    }

    public String getBusId() {
        return busId;
    }

    public void setBusId(String busId) {
        this.busId = busId;
    }

    public String getFleetCode() {
        return fleetCode;
    }

    public void setFleetCode(String fleetCode) {
        this.fleetCode = fleetCode;
    }

    public String getRouteId() {
        return routeId;
    }

    public void setRouteId(String routeId) {
        this.routeId = routeId;
    }

    public String getDirection() {
        return direction;
    }

    public void setDirection(String direction) {
        this.direction = direction;
    }

    public Integer getTripCount() {
        return tripCount;
    }

    public void setTripCount(Integer tripCount) {
        this.tripCount = tripCount;
    }

    public Double getSpeedKmh() {
        return speedKmh;
    }

    public void setSpeedKmh(Double speedKmh) {
        this.speedKmh = speedKmh;
    }

    public Long getForwardHeadwaySec() {
        return forwardHeadwaySec;
    }

    public void setForwardHeadwaySec(Long forwardHeadwaySec) {
        this.forwardHeadwaySec = forwardHeadwaySec;
    }

    public Long getPhysicalSpacingMeters() {
        return physicalSpacingMeters;
    }

    public void setPhysicalSpacingMeters(Long physicalSpacingMeters) {
        this.physicalSpacingMeters = physicalSpacingMeters;
    }

    public String getBunchingStatus() {
        return bunchingStatus;
    }

    public void setBunchingStatus(String bunchingStatus) {
        this.bunchingStatus = bunchingStatus;
    }

    public String getSumoEdgeId() {
        return sumoEdgeId;
    }

    public void setSumoEdgeId(String sumoEdgeId) {
        this.sumoEdgeId = sumoEdgeId;
    }

    public Integer getSumoLaneIndex() {
        return sumoLaneIndex;
    }

    public void setSumoLaneIndex(Integer sumoLaneIndex) {
        this.sumoLaneIndex = sumoLaneIndex;
    }

    public Integer getPassengerLoad() {
        return passengerLoad;
    }

    public void setPassengerLoad(Integer passengerLoad) {
        this.passengerLoad = passengerLoad;
    }

    public Instant getRecordedAt() {
        return recordedAt;
    }

    public void setRecordedAt(Instant recordedAt) {
        this.recordedAt = recordedAt;
    }
}
