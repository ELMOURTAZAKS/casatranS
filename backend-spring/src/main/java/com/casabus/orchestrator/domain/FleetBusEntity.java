package com.casabus.orchestrator.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;

@Entity
@Table(name = "fleet_buses")
public class FleetBusEntity {

    @Id
    @Column(name = "bus_id", nullable = false, length = 64)
    private String busId;

    @Column(name = "fleet_code", nullable = false, unique = true, length = 32)
    private String fleetCode;

    @Column(name = "sumo_vehicle_id", nullable = false, unique = true, length = 64)
    private String sumoVehicleId;

    @ManyToOne(fetch = FetchType.EAGER, optional = false)
    @JoinColumn(name = "route_id", nullable = false)
    private TransitRouteEntity route;

    @Column(name = "capacity", nullable = false)
    private Integer capacity;

    @Column(name = "active", nullable = false)
    private boolean active = true;

    @Column(name = "departure_sec", nullable = false)
    private Integer departureSec;

    @Column(name = "direction", length = 16)
    private String direction;

    @Column(name = "trip_id", length = 64)
    private String tripId;

    @Column(name = "shape_id", length = 64)
    private String shapeId;

    @Column(name = "service_date", length = 10)
    private String serviceDate;

    public FleetBusEntity() {}

    public String getBusId() { return busId; }
    public void setBusId(String busId) { this.busId = busId; }
    public String getFleetCode() { return fleetCode; }
    public void setFleetCode(String fleetCode) { this.fleetCode = fleetCode; }
    public String getSumoVehicleId() { return sumoVehicleId; }
    public void setSumoVehicleId(String sumoVehicleId) { this.sumoVehicleId = sumoVehicleId; }
    public TransitRouteEntity getRoute() { return route; }
    public void setRoute(TransitRouteEntity route) { this.route = route; }
    public Integer getCapacity() { return capacity; }
    public void setCapacity(Integer capacity) { this.capacity = capacity; }
    public boolean isActive() { return active; }
    public void setActive(boolean active) { this.active = active; }
    public Integer getDepartureSec() { return departureSec; }
    public void setDepartureSec(Integer departureSec) { this.departureSec = departureSec; }
    public String getDirection() { return direction; }
    public void setDirection(String direction) { this.direction = direction; }
    public String getTripId() { return tripId; }
    public void setTripId(String tripId) { this.tripId = tripId; }
    public String getShapeId() { return shapeId; }
    public void setShapeId(String shapeId) { this.shapeId = shapeId; }
    public String getServiceDate() { return serviceDate; }
    public void setServiceDate(String serviceDate) { this.serviceDate = serviceDate; }
}
