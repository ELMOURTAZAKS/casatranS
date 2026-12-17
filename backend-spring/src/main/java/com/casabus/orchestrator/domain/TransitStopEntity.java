package com.casabus.orchestrator.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;

@Entity
@Table(name = "transit_stops")
public class TransitStopEntity {

    @Id
    @Column(name = "stop_id", nullable = false, length = 64)
    private String stopId;

    @Column(name = "gtfs_stop_id", length = 64)
    private String gtfsStopId;

    @Column(name = "direction", length = 16)
    private String direction;

    @ManyToOne(fetch = FetchType.EAGER, optional = false)
    @JoinColumn(name = "route_id", nullable = false)
    private TransitRouteEntity route;

    @Column(name = "name", nullable = false, length = 255)
    private String name;

    @Column(name = "sequence", nullable = false)
    private Integer sequence;

    @Column(name = "sumo_bus_stop_id", nullable = false, length = 64)
    private String sumoBusStopId;

    @Column(name = "sumo_lane_id", nullable = false, length = 64)
    private String sumoLaneId;

    @Column(name = "start_pos_m", nullable = false)
    private Double startPosM;

    @Column(name = "end_pos_m", nullable = false)
    private Double endPosM;

    // Georeferenced position from SUMO network
    @Column(name = "lat")
    private Double lat;

    @Column(name = "lng")
    private Double lng;

    @Column(name = "geometry_authority", length = 32)
    private String geometryAuthority; // "SUMO_LANE_GEOMETRY" or "PRELOADED_UNVERIFIED"

    @Column(name = "is_control_point")
    private Boolean isControlPoint = false;

    @Column(name = "arrival_rate_pax_per_min")
    private Double arrivalRatePaxPerMin = 1.0;

    public TransitStopEntity() {}

    public String getStopId() { return stopId; }
    public void setStopId(String stopId) { this.stopId = stopId; }
    public String getGtfsStopId() { return gtfsStopId; }
    public void setGtfsStopId(String gtfsStopId) { this.gtfsStopId = gtfsStopId; }
    public String getDirection() { return direction; }
    public void setDirection(String direction) { this.direction = direction; }
    public TransitRouteEntity getRoute() { return route; }
    public void setRoute(TransitRouteEntity route) { this.route = route; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public Integer getSequence() { return sequence; }
    public void setSequence(Integer sequence) { this.sequence = sequence; }
    public String getSumoBusStopId() { return sumoBusStopId; }
    public void setSumoBusStopId(String sumoBusStopId) { this.sumoBusStopId = sumoBusStopId; }
    public String getSumoLaneId() { return sumoLaneId; }
    public void setSumoLaneId(String sumoLaneId) { this.sumoLaneId = sumoLaneId; }
    public Double getStartPosM() { return startPosM; }
    public void setStartPosM(Double startPosM) { this.startPosM = startPosM; }
    public Double getEndPosM() { return endPosM; }
    public void setEndPosM(Double endPosM) { this.endPosM = endPosM; }
    public Double getLat() { return lat; }
    public void setLat(Double lat) { this.lat = lat; }
    public Double getLng() { return lng; }
    public void setLng(Double lng) { this.lng = lng; }
    public String getGeometryAuthority() { return geometryAuthority; }
    public void setGeometryAuthority(String geometryAuthority) { this.geometryAuthority = geometryAuthority; }
    public Boolean getIsControlPoint() { return isControlPoint; }
    public void setIsControlPoint(Boolean isControlPoint) { this.isControlPoint = isControlPoint; }
    public Double getArrivalRatePaxPerMin() { return arrivalRatePaxPerMin; }
    public void setArrivalRatePaxPerMin(Double arrivalRatePaxPerMin) { this.arrivalRatePaxPerMin = arrivalRatePaxPerMin; }
}
