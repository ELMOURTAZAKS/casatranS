ALTER TABLE transit_routes
    ADD COLUMN IF NOT EXISTS source_gtfs_route_id VARCHAR(64),
    ADD COLUMN IF NOT EXISTS outbound_sumo_route_id VARCHAR(64),
    ADD COLUMN IF NOT EXISTS inbound_sumo_route_id VARCHAR(64),
    ADD COLUMN IF NOT EXISTS outbound_sumo_edges TEXT,
    ADD COLUMN IF NOT EXISTS inbound_sumo_edges TEXT,
    ADD COLUMN IF NOT EXISTS service_date VARCHAR(10);
