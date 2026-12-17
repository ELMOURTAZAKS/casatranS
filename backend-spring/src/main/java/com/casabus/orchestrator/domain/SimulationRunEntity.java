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
        name = "simulation_runs",
        indexes = {
                @Index(name = "idx_simulation_runs_created_at", columnList = "created_at"),
                @Index(name = "idx_simulation_runs_scenario", columnList = "scenario")
        }
)
public class SimulationRunEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "sim_clock_base_sec")
    private Long simClockBaseSec;

    @Column(name = "elapsed_sim_sec")
    private Long elapsedSimSec;

    @Column(nullable = false, length = 64)
    private String scenario;

    @Column(name = "demand_regime", length = 64)
    private String demandRegime;

    @Column(name = "traffic_intensity")
    private Double trafficIntensity;

    @Column(name = "total_buses")
    private Integer totalBuses;

    @Column(name = "bunched_count")
    private Integer bunchedCount;

    @Column(name = "headway_cv")
    private Double headwayCv;

    @Column(name = "avg_excess_wait_sec")
    private Long avgExcessWaitSec;

    @Column(name = "on_time_pct")
    private Integer onTimePct;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt = Instant.now();

    public SimulationRunEntity() {}

    public UUID getId() {
        return id;
    }

    public void setId(UUID id) {
        this.id = id;
    }

    public Long getSimClockBaseSec() {
        return simClockBaseSec;
    }

    public void setSimClockBaseSec(Long simClockBaseSec) {
        this.simClockBaseSec = simClockBaseSec;
    }

    public Long getElapsedSimSec() {
        return elapsedSimSec;
    }

    public void setElapsedSimSec(Long elapsedSimSec) {
        this.elapsedSimSec = elapsedSimSec;
    }

    public String getScenario() {
        return scenario;
    }

    public void setScenario(String scenario) {
        this.scenario = scenario;
    }

    public String getDemandRegime() {
        return demandRegime;
    }

    public void setDemandRegime(String demandRegime) {
        this.demandRegime = demandRegime;
    }

    public Double getTrafficIntensity() {
        return trafficIntensity;
    }

    public void setTrafficIntensity(Double trafficIntensity) {
        this.trafficIntensity = trafficIntensity;
    }

    public Integer getTotalBuses() {
        return totalBuses;
    }

    public void setTotalBuses(Integer totalBuses) {
        this.totalBuses = totalBuses;
    }

    public Integer getBunchedCount() {
        return bunchedCount;
    }

    public void setBunchedCount(Integer bunchedCount) {
        this.bunchedCount = bunchedCount;
    }

    public Double getHeadwayCv() {
        return headwayCv;
    }

    public void setHeadwayCv(Double headwayCv) {
        this.headwayCv = headwayCv;
    }

    public Long getAvgExcessWaitSec() {
        return avgExcessWaitSec;
    }

    public void setAvgExcessWaitSec(Long avgExcessWaitSec) {
        this.avgExcessWaitSec = avgExcessWaitSec;
    }

    public Integer getOnTimePct() {
        return onTimePct;
    }

    public void setOnTimePct(Integer onTimePct) {
        this.onTimePct = onTimePct;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public void setCreatedAt(Instant createdAt) {
        this.createdAt = createdAt;
    }
}
