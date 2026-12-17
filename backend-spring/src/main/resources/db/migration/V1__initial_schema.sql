CREATE TABLE gtfs_feeds (
    feed_id VARCHAR(36) PRIMARY KEY,
    source_name VARCHAR(255) NOT NULL,
    sha256 VARCHAR(64) NOT NULL,
    status VARCHAR(32) NOT NULL,
    route_count INTEGER NOT NULL,
    trip_count INTEGER NOT NULL,
    stop_count INTEGER NOT NULL,
    imported_at TIMESTAMP WITH TIME ZONE NOT NULL,
    report_json TEXT
);

CREATE TABLE transit_routes (
    route_id VARCHAR(64) PRIMARY KEY,
    short_name VARCHAR(32) NOT NULL,
    long_name VARCHAR(255) NOT NULL,
    sumo_route_id VARCHAR(64) NOT NULL,
    sumo_edges TEXT NOT NULL DEFAULT '',
    source_gtfs_route_id VARCHAR(64),
    outbound_sumo_route_id VARCHAR(64),
    inbound_sumo_route_id VARCHAR(64),
    outbound_sumo_edges TEXT,
    inbound_sumo_edges TEXT,
    service_date VARCHAR(10),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    outbound_shape TEXT,
    inbound_shape TEXT,
    outbound_geometry_authority VARCHAR(32),
    inbound_geometry_authority VARCHAR(32),
    stops_geometry_authority VARCHAR(32)
);

CREATE TABLE transit_stops (
    stop_id VARCHAR(64) PRIMARY KEY,
    gtfs_stop_id VARCHAR(64),
    direction VARCHAR(16),
    route_id VARCHAR(64) NOT NULL REFERENCES transit_routes(route_id),
    name VARCHAR(255) NOT NULL,
    sequence INTEGER NOT NULL,
    sumo_bus_stop_id VARCHAR(64) NOT NULL,
    sumo_lane_id VARCHAR(64) NOT NULL,
    start_pos_m DOUBLE PRECISION NOT NULL,
    end_pos_m DOUBLE PRECISION NOT NULL,
    lat DOUBLE PRECISION,
    lng DOUBLE PRECISION,
    geometry_authority VARCHAR(32),
    is_control_point BOOLEAN DEFAULT FALSE,
    arrival_rate_pax_per_min DOUBLE PRECISION DEFAULT 1.0
);

CREATE INDEX idx_transit_stops_route ON transit_stops(route_id);
CREATE INDEX idx_transit_stops_sequence ON transit_stops(route_id, sequence);

CREATE TABLE fleet_buses (
    bus_id VARCHAR(64) PRIMARY KEY,
    fleet_code VARCHAR(32) NOT NULL UNIQUE,
    sumo_vehicle_id VARCHAR(64) NOT NULL UNIQUE,
    route_id VARCHAR(64) NOT NULL REFERENCES transit_routes(route_id),
    capacity INTEGER NOT NULL DEFAULT 85,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    departure_sec INTEGER NOT NULL DEFAULT 0,
    direction VARCHAR(16),
    trip_id VARCHAR(64),
    shape_id VARCHAR(64),
    service_date VARCHAR(10)
);

CREATE INDEX idx_fleet_buses_route ON fleet_buses(route_id);
CREATE INDEX idx_fleet_buses_active ON fleet_buses(active);

CREATE TABLE gtfs_route_audits (
    audit_id VARCHAR(36) PRIMARY KEY,
    feed_id VARCHAR(36) NOT NULL REFERENCES gtfs_feeds(feed_id),
    route_id VARCHAR(64) NOT NULL,
    short_name VARCHAR(32) NOT NULL,
    long_name VARCHAR(255) NOT NULL,
    status VARCHAR(32) NOT NULL,
    trip_count INTEGER NOT NULL,
    usable_trip_count INTEGER NOT NULL,
    max_stop_count INTEGER NOT NULL,
    shape_point_count INTEGER NOT NULL,
    max_lateral_error_m DOUBLE PRECISION,
    rejection_reasons VARCHAR(4000)
);

CREATE INDEX idx_gtfs_route_audits_feed ON gtfs_route_audits(feed_id);

CREATE TABLE simulation_runs (
    id UUID PRIMARY KEY,
    sim_clock_base_sec BIGINT,
    elapsed_sim_sec BIGINT,
    scenario VARCHAR(64) NOT NULL,
    demand_regime VARCHAR(64),
    traffic_intensity DOUBLE PRECISION,
    total_buses INTEGER,
    bunched_count INTEGER,
    headway_cv DOUBLE PRECISION,
    avg_excess_wait_sec BIGINT,
    on_time_pct INTEGER,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE INDEX idx_simulation_runs_created_at ON simulation_runs(created_at);
CREATE INDEX idx_simulation_runs_scenario ON simulation_runs(scenario);

CREATE TABLE holding_events (
    id BIGSERIAL PRIMARY KEY,
    run_id UUID,
    bus_id VARCHAR(64) NOT NULL,
    fleet_code VARCHAR(64),
    route_id VARCHAR(64),
    stop_id VARCHAR(64),
    stop_name VARCHAR(128),
    hold_duration_sec INTEGER,
    policy_mode VARCHAR(64),
    reason VARCHAR(256),
    applied_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE INDEX idx_holding_events_run_id ON holding_events(run_id);
CREATE INDEX idx_holding_events_bus_id ON holding_events(bus_id);
CREATE INDEX idx_holding_events_applied_at ON holding_events(applied_at);
