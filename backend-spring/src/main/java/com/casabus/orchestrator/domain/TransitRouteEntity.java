package com.casabus.orchestrator.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.OneToMany;
import jakarta.persistence.Table;

import java.util.ArrayList;
import java.util.List;

@Entity
@Table(name = "transit_routes")
public class TransitRouteEntity {

    @Id
    @Column(name = "route_id", nullable = false, length = 64)
    private String routeId;

    @Column(name = "short_name", nullable = false, length = 32)
    private String shortName;

    @Column(name = "long_name", nullable = false, length = 255)
    private String longName;

    @Column(name = "sumo_route_id", nullable = false, length = 64)
    private String sumoRouteId;

    @Column(name = "sumo_edges", nullable = false, columnDefinition = "TEXT")
    private String sumoEdges;

    @Column(name = "source_gtfs_route_id", length = 64)
    private String sourceGtfsRouteId;

    @Column(name = "outbound_sumo_route_id", length = 64)
    private String outboundSumoRouteId;

    @Column(name = "inbound_sumo_route_id", length = 64)
    private String inboundSumoRouteId;

    @Column(name = "outbound_sumo_edges", columnDefinition = "TEXT")
    private String outboundSumoEdges;

    @Column(name = "inbound_sumo_edges", columnDefinition = "TEXT")
    private String inboundSumoEdges;

    @Column(name = "service_date", length = 10)
    private String serviceDate;

    @Column(name = "active", nullable = false)
    private boolean active = true;

    // Georeferenced geometry from SUMO network (authoritative)
    @Column(name = "outbound_shape", columnDefinition = "TEXT")
    private String outboundShape; // JSON array of [{"lat":..., "lng":...}, ...]

    @Column(name = "inbound_shape", columnDefinition = "TEXT")
    private String inboundShape;

    @Column(name = "outbound_geometry_authority", length = 32)
    private String outboundGeometryAuthority; // "SUMO_LANE_GEOMETRY" or "PRELOADED_UNVERIFIED"

    @Column(name = "inbound_geometry_authority", length = 32)
    private String inboundGeometryAuthority;

    @Column(name = "stops_geometry_authority", length = 32)
    private String stopsGeometryAuthority;

    @OneToMany(mappedBy = "route", fetch = FetchType.EAGER)
    private List<TransitStopEntity> stops = new ArrayList<>();

    @OneToMany(mappedBy = "route", fetch = FetchType.EAGER)
    private List<FleetBusEntity> buses = new ArrayList<>();

    public TransitRouteEntity() {}

    public String getRouteId() { return routeId; }
    public void setRouteId(String routeId) { this.routeId = routeId; }
    public String getShortName() { return shortName; }
    public void setShortName(String shortName) { this.shortName = shortName; }
    public String getLongName() { return longName; }
    public void setLongName(String longName) { this.longName = longName; }
    public String getSumoRouteId() { return sumoRouteId; }
    public void setSumoRouteId(String sumoRouteId) { this.sumoRouteId = sumoRouteId; }
    public String getSumoEdges() { return sumoEdges; }
    public void setSumoEdges(String sumoEdges) { this.sumoEdges = sumoEdges; }
    public String getSourceGtfsRouteId() { return sourceGtfsRouteId; }
    public void setSourceGtfsRouteId(String sourceGtfsRouteId) { this.sourceGtfsRouteId = sourceGtfsRouteId; }
    public String getOutboundSumoRouteId() { return outboundSumoRouteId; }
    public void setOutboundSumoRouteId(String outboundSumoRouteId) { this.outboundSumoRouteId = outboundSumoRouteId; }
    public String getInboundSumoRouteId() { return inboundSumoRouteId; }
    public void setInboundSumoRouteId(String inboundSumoRouteId) { this.inboundSumoRouteId = inboundSumoRouteId; }
    public String getOutboundSumoEdges() { return outboundSumoEdges; }
    public void setOutboundSumoEdges(String outboundSumoEdges) { this.outboundSumoEdges = outboundSumoEdges; }
    public String getInboundSumoEdges() { return inboundSumoEdges; }
    public void setInboundSumoEdges(String inboundSumoEdges) { this.inboundSumoEdges = inboundSumoEdges; }
    public String getServiceDate() { return serviceDate; }
    public void setServiceDate(String serviceDate) { this.serviceDate = serviceDate; }
    public boolean isActive() { return active; }
    public void setActive(boolean active) { this.active = active; }
    public String getOutboundShape() { return outboundShape; }
    public void setOutboundShape(String outboundShape) { this.outboundShape = outboundShape; }
    public String getInboundShape() { return inboundShape; }
    public void setInboundShape(String inboundShape) { this.inboundShape = inboundShape; }
    public String getOutboundGeometryAuthority() { return outboundGeometryAuthority; }
    public void setOutboundGeometryAuthority(String outboundGeometryAuthority) { this.outboundGeometryAuthority = outboundGeometryAuthority; }
    public String getInboundGeometryAuthority() { return inboundGeometryAuthority; }
    public void setInboundGeometryAuthority(String inboundGeometryAuthority) { this.inboundGeometryAuthority = inboundGeometryAuthority; }
    public String getStopsGeometryAuthority() { return stopsGeometryAuthority; }
    public void setStopsGeometryAuthority(String stopsGeometryAuthority) { this.stopsGeometryAuthority = stopsGeometryAuthority; }
    public List<TransitStopEntity> getStops() { return stops; }
    public void setStops(List<TransitStopEntity> stops) { this.stops = stops; }
    public List<FleetBusEntity> getBuses() { return buses; }
    public void setBuses(List<FleetBusEntity> buses) { this.buses = buses; }
}
