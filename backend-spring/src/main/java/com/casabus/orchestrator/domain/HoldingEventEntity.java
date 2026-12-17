package com.casabus.orchestrator.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(
        name = "holding_events",
        indexes = {
                @Index(name = "idx_holding_events_run_id", columnList = "run_id"),
                @Index(name = "idx_holding_events_bus_id", columnList = "bus_id"),
                @Index(name = "idx_holding_events_applied_at", columnList = "applied_at")
        }
)
public class HoldingEventEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "run_id")
    private UUID runId;

    @Column(name = "bus_id", nullable = false, length = 64)
    private String busId;

    @Column(name = "fleet_code", length = 64)
    private String fleetCode;

    @Column(name = "route_id", length = 64)
    private String routeId;

    @Column(name = "stop_id", length = 64)
    private String stopId;

    @Column(name = "stop_name", length = 128)
    private String stopName;

    @Column(name = "hold_duration_sec")
    private Integer holdDurationSec;

    @Column(name = "policy_mode", length = 64)
    private String policyMode;

    @Column(length = 256)
    private String reason;

    @Column(name = "applied_at", nullable = false)
    private Instant appliedAt = Instant.now();

    public HoldingEventEntity() {}

    public Long getId() {
        return id;
    }

    public void setId(Long id) {
        this.id = id;
    }

    public UUID getRunId() {
        return runId;
    }

    public void setRunId(UUID runId) {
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

    public String getStopId() {
        return stopId;
    }

    public void setStopId(String stopId) {
        this.stopId = stopId;
    }

    public String getStopName() {
        return stopName;
    }

    public void setStopName(String stopName) {
        this.stopName = stopName;
    }

    public Integer getHoldDurationSec() {
        return holdDurationSec;
    }

    public void setHoldDurationSec(Integer holdDurationSec) {
        this.holdDurationSec = holdDurationSec;
    }

    public String getPolicyMode() {
        return policyMode;
    }

    public void setPolicyMode(String policyMode) {
        this.policyMode = policyMode;
    }

    public String getReason() {
        return reason;
    }

    public void setReason(String reason) {
        this.reason = reason;
    }

    public Instant getAppliedAt() {
        return appliedAt;
    }

    public void setAppliedAt(Instant appliedAt) {
        this.appliedAt = appliedAt;
    }
}
