#!/usr/bin/env python3
"""Dockerized SUMO/TraCI bridge for the Casabus live stack."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import threading
import time
import random
import urllib.request
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import traci
import websockets

try:
    import paho.mqtt.client as mqtt
except ImportError:
    mqtt = None

PILOT_DIR = Path(os.getenv("SUMO_PILOT_DIR", "/app/sumo/casablanca"))
# Support both old pilot.net.xml and new casablanca.net.xml naming
NET_FILE = PILOT_DIR / "casablanca.net.xml"
CONFIG_FILE = PILOT_DIR / "casablanca.sumocfg"
if not NET_FILE.exists():
    NET_FILE = PILOT_DIR / "pilot.net.xml"
if not CONFIG_FILE.exists():
    CONFIG_FILE = PILOT_DIR / "pilot.sumocfg"
NODE_TRACI_URL = os.getenv("NODE_TRACI_URL", "ws://simulator:3001/ws/traci")
HEALTH_PORT = int(os.getenv("SUMO_BRIDGE_HEALTH_PORT", "8081"))
MQTT_HOST = os.getenv("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
SUMO_FRAME_TOPIC = "transit/sumo/frame"
SPRING_MANIFEST_URL = os.getenv("SPRING_MANIFEST_URL", "http://backend-spring:8080/api/transit/manifest/sumo")

running = True
speed_multiplier = max(1.0, min(10.0, float(os.getenv("SUMO_SPEED_MULTIPLIER", "1"))))
active_scenario = os.getenv("SUMO_TRAFFIC_SCENARIO", "NORMAL_FLOW")
active_intensity = max(0.6, min(1.8, float(os.getenv("SUMO_TRAFFIC_INTENSITY", "1.0"))))
active_demand_regime = os.getenv("SUMO_DEMAND_REGIME", "MORNING_PEAK")
vehicle_speed_cap_mps = 11.11  # default 40 km/h
random.seed(2026)
passenger_seed_step = 0
latest_step = 0
latest_heartbeat = 0.0
bridge_error: str | None = None
network_edge_ids: tuple[str, ...] | None = None
applied_edge_speed: float | None = None


def fetch_manifest(timeout_seconds: float = 300) -> dict[str, Any]:
    deadline = time.time() + timeout_seconds
    last_error: Exception | None = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(SPRING_MANIFEST_URL, timeout=5) as response:
                if response.status != 200:
                    raise RuntimeError(f"Manifest endpoint returned HTTP {response.status}")
                manifest = json.loads(response.read().decode("utf-8"))
            if not isinstance(manifest, dict) or not manifest.get("routes") or not manifest.get("fleet"):
                raise RuntimeError("Manifest is missing routes or fleet")
            return manifest
        except Exception as exc:
            last_error = exc
            time.sleep(2)
    raise RuntimeError(f"Unable to load canonical Spring transit manifest: {last_error}")


def escape_xml(value: Any) -> str:
    return (
        str(value)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def generate_pilot_xml(manifest: dict[str, Any]) -> None:
    routes = manifest.get("routes", [])
    fleet = manifest.get("fleet", [])
    if not routes:
        raise RuntimeError("Canonical manifest has no routes")

    catalogue_file = PILOT_DIR / "sumo_route_catalogue.json"
    route_map_file = PILOT_DIR / "sumo_route_map.json"
    if catalogue_file.exists():
        with open(catalogue_file) as f:
            catalogue = json.load(f)
        catalogue_routes = catalogue.get("routes", [])
    elif route_map_file.exists():
        with open(route_map_file) as f:
            route_map = json.load(f)
        catalogue_routes = [route_map]
    else:
        raise RuntimeError("SUMO route catalogue or route map not found")

    capacity_by_route = {}
    for route in routes:
        route_fleet = [bus for bus in fleet if bus.get("routeId") == route.get("routeId")]
        if route_fleet:
            capacities = {int(bus["capacity"]) for bus in route_fleet}
            if len(capacities) == 1:
                capacity_by_route[route["routeId"]] = capacities.pop()

    all_stops: list[dict[str, Any]] = []
    route_xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<routes>",
    ]
    for route in catalogue_routes:
        short_name = str(route.get("shortName", route.get("routeId")))
        outbound = route.get("outbound", {})
        inbound = route.get("inbound", {})
        outbound_edges = outbound.get("edges", [])
        inbound_edges = inbound.get("edges", [])
        if not outbound_edges or not inbound_edges:
            continue
        outbound_route_id = outbound.get("sumoRouteId", f"R_{short_name}_OUTBOUND")
        inbound_route_id = inbound.get("sumoRouteId", f"R_{short_name}_INBOUND")
        route_xml.append(f'  <vType id="casabus_{escape_xml(short_name)}" vClass="bus" guiShape="bus" length="12" minGap="2.5" maxSpeed="11.11" accel="1.2" decel="2.2" sigma="0.4" personCapacity="{capacity_by_route.get(route.get("routeId"), 85)}"/>')
        route_xml.append(f'  <route id="{escape_xml(outbound_route_id)}" edges="{" ".join(outbound_edges)}"/>')
        route_xml.append(f'  <route id="{escape_xml(inbound_route_id)}" edges="{" ".join(inbound_edges)}"/>')
        all_stops.extend({**stop, "direction": "OUTBOUND", "routeShortName": short_name} for stop in outbound.get("stops", []))
        all_stops.extend({**stop, "direction": "INBOUND", "routeShortName": short_name} for stop in inbound.get("stops", []))

    service_start_sec = min(
        (int(bus["departureSec"]) for bus in fleet),
        default=0,
    )
    for bus in sorted(fleet, key=lambda item: item["departureSec"]):
        vehicle_id = escape_xml(bus["sumoVehicleId"])
        begin = max(0, int(bus["departureSec"]) - service_start_sec)
        direction = str(bus.get("direction", "OUTBOUND")).upper()
        manifest_route = next((r for r in routes if r.get("routeId") == bus.get("routeId")), None)
        if manifest_route is None:
            continue
        short_name = str(manifest_route.get("shortName", manifest_route.get("routeId")))
        route_id = manifest_route.get("inboundSumoRouteId") if direction == "INBOUND" else manifest_route.get("outboundSumoRouteId")
        if not route_id:
            route_id = f"R_{short_name}_{direction}"
        depart_pos = ' departPos="10"' if direction == "INBOUND" else ''
        route_xml.append(
            f'  <vehicle id="{vehicle_id}" type="casabus_{escape_xml(short_name)}" route="{escape_xml(route_id)}" depart="{begin}" departLane="0" departSpeed="5"{depart_pos}>'
        )
        stops_for_direction = [
            s for s in all_stops
            if s["direction"] == direction and s["routeShortName"] == short_name
        ]
        for stop in stops_for_direction:
            route_xml.append(f'    <stop busStop="{escape_xml(stop["stopId"])}" duration="12"/>')
        route_xml.append("  </vehicle>")

    route_xml.append("</routes>")
    (PILOT_DIR / "routes.rou.xml").write_text("\n".join(route_xml) + "\n", encoding="utf-8")

    stop_xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<additional>",
    ]
    for stop in all_stops:
        stop_xml.append(
            f'  <busStop id="{escape_xml(stop["stopId"])}" lane="{escape_xml(stop["laneId"])}" '
            f'startPos="{float(stop["startPosM"]):g}" endPos="{float(stop["endPosM"]):g}" '
            f'friendlyPos="true" name="{escape_xml(stop["name"])}"/>'
        )
    stop_xml.append("</additional>")
    (PILOT_DIR / "stops.add.xml").write_text("\n".join(stop_xml) + "\n", encoding="utf-8")


def build_network() -> None:
    subprocess.run(
        [
            "netconvert",
            "--node-files",
            str(PILOT_DIR / "nodes.nod.xml"),
            "--edge-files",
            str(PILOT_DIR / "edges.edg.xml"),
            "--output-file",
            str(NET_FILE),
            "--junctions.join",
            "true",
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )


class HealthHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path not in ("/", "/health"):
            self.send_response(404)
            self.end_headers()
            return

        try:
            sumo_loaded = traci.isLoaded()
            vehicle_count = len(traci.vehicle.getIDList())
        except Exception:
            sumo_loaded = latest_step >= 0
            vehicle_count = 0
        healthy = bridge_error is None and sumo_loaded and time.time() - latest_heartbeat < 5
        payload = json.dumps(
            {
                "ok": healthy,
                "source": "EXTERNAL_TRACI",
                "sumoLoaded": sumo_loaded,
                "vehicleCount": vehicle_count,
                "sumoStep": latest_step,
                "bridgeError": bridge_error,
            }
        ).encode("utf-8")
        self.send_response(200 if healthy else 503)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format: str, *args: Any) -> None:
        return


mqtt_client: Any = None


def start_mqtt_publisher() -> None:
    global mqtt_client
    if mqtt is None:
        print("[WARN] paho-mqtt unavailable; SUMO frames will not be published directly to MQTT", flush=True)
        return

    mqtt_client = mqtt.Client(client_id="casabus-sumo-traci", protocol=mqtt.MQTTv311)
    mqtt_client.connect(MQTT_HOST, MQTT_PORT, 60)
    mqtt_client.loop_start()


def publish_sumo_frame(frame: dict[str, Any]) -> None:
    if mqtt_client is not None:
        mqtt_client.publish(SUMO_FRAME_TOPIC, json.dumps(frame), qos=1)


def start_health_server() -> None:
    server = HTTPServer(("0.0.0.0", HEALTH_PORT), HealthHandler)
    server.serve_forever(poll_interval=0.5)


def safe_vehicle_parameter(vehicle_id: str, key: str, fallback: int) -> int:
    try:
        value = traci.vehicle.getParameter(vehicle_id, key)
        return int(value) if value else fallback
    except Exception:
        return fallback


def active_bus_stop_id(vehicle_id: str, stopped: bool) -> str | None:
    if not stopped:
        return None
    lane_id = traci.vehicle.getLaneID(vehicle_id)
    lane_position = traci.vehicle.getLanePosition(vehicle_id)
    for stop in traci.vehicle.getNextStops(vehicle_id):
        stop_id = getattr(stop, "stoppingPlaceID", "")
        if (
            stop_id
            and getattr(stop, "lane", "") == lane_id
            and float(getattr(stop, "startPos", -1)) <= lane_position
            <= float(getattr(stop, "endPos", -1))
        ):
            return str(stop_id)
    return None


def apply_scenario_to_edges() -> None:
    global network_edge_ids, applied_edge_speed

    if not traci.isLoaded():
        return

    scenario_limit = {
        "NORMAL_FLOW": 11.11,
        "RAIN_JAM": 7.20,
        "ACCIDENT": 4.80,
        "ROAD_CLOSURE": 3.20,
        "SPECIAL_EVENT": 8.00,
        "DOWNTOWN_GRIDLOCK": 4.17,  # 15 km/h
        "HUB_EVENT_SURGE": 8.33,    # 30 km/h
        "RAIN_SLOWDOWN": 6.94,      # 25 km/h
        "CORRIDOR_INCIDENT": 2.78,  # 10 km/h
    }.get(active_scenario, 11.11)

    # Edge speed is the minimum of scenario limit / intensity and vehicle speed cap
    edge_speed = max(2.5, min(scenario_limit / active_intensity, vehicle_speed_cap_mps))
    if network_edge_ids is None:
        network_edge_ids = tuple(
            edge_id for edge_id in traci.edge.getIDList()
            if not edge_id.startswith(":")
        )
    if edge_speed != applied_edge_speed:
        for edge_id in network_edge_ids:
            traci.edge.setMaxSpeed(edge_id, edge_speed)
        applied_edge_speed = edge_speed

    # Also apply vehicle speed cap to all vehicles
    for veh_id in traci.vehicle.getIDList():
        traci.vehicle.setMaxSpeed(veh_id, vehicle_speed_cap_mps)


def update_random_passengers(step: int) -> None:
    global passenger_seed_step
    if step < passenger_seed_step:
        return

    passenger_seed_step = step + random.randint(8, 18)
    demand_factor = {
        "OFF_PEAK": 0.65,
        "MIDDAY": 1.0,
        "MORNING_PEAK": 1.45,
        "EVENING_SURGE": 1.70,
    }.get(active_demand_regime, 1.0)

    for vehicle_id in traci.vehicle.getIDList():
        try:
            current_load = int(traci.vehicle.getParameter(vehicle_id, "casabus.passengerLoad") or 0)
        except Exception:
            current_load = traci.vehicle.getPersonNumber(vehicle_id)
        if current_load == 0:
            current_load = random.randint(8, 24)

        is_stopped = traci.vehicle.isStopped(vehicle_id)
        if is_stopped:
            boarding = random.randint(0, max(1, round(6 * demand_factor)))
            alighting = random.randint(0, min(current_load, round(4 * demand_factor)))
            traci.vehicle.setParameter(vehicle_id, "casabus.boarding", str(boarding))
            traci.vehicle.setParameter(vehicle_id, "casabus.alighting", str(alighting))
            traci.vehicle.setParameter(vehicle_id, "casabus.waiting", str(random.randint(2, round(18 * demand_factor))))
            current_load = max(0, min(85, current_load - alighting + boarding))

        traci.vehicle.setParameter(vehicle_id, "casabus.passengerLoad", str(current_load))


@lru_cache(maxsize=1)
def network_is_georeferenced() -> bool:
    try:
        with NET_FILE.open(encoding="utf-8") as net_file:
            net_xml = net_file.read(65536)
        location = net_xml.find("<location ")
        if location < 0:
            return False
        location_end = net_xml.find(">", location)
        location_tag = net_xml[location:location_end]
        if 'projParameter="!"' in location_tag:
            return False
        return 'projParameter="' in location_tag and 'origBoundary="' in location_tag
    except Exception:
        return False


def make_route_geometry() -> list[dict[str, Any]]:
    if not network_is_georeferenced():
        route_ids = traci.route.getIDList()
        return [{"routeId": route_id, "shape": [], "geoReliable": False} for route_id in route_ids]

    lane_by_edge: dict[str, str] = {}
    for lane_id in sorted(traci.lane.getIDList()):
        edge_id, separator, lane_index = lane_id.rpartition("_")
        if separator and lane_index.isdigit():
            lane_by_edge.setdefault(edge_id, lane_id)

    geometry: list[dict[str, Any]] = []
    for route_id in traci.route.getIDList():
        route_shape: list[dict[str, float]] = []
        try:
            edge_ids = traci.route.getEdges(route_id)
        except Exception:
            edge_ids = []
        for edge_id in edge_ids:
            try:
                lane_id = lane_by_edge.get(edge_id)
                if lane_id is None:
                    continue
                for x, y in traci.lane.getShape(lane_id):
                    lon, lat = traci.simulation.convertGeo(x, y, False)
                    point = {"lat": round(float(lat), 7), "lng": round(float(lon), 7)}
                    if route_shape and abs(route_shape[-1]["lat"] - point["lat"]) < 1e-9 and abs(route_shape[-1]["lng"] - point["lng"]) < 1e-9:
                        continue
                    route_shape.append(point)
            except Exception:
                route_shape = []
                break
        if len(route_shape) >= 2:
            geometry.append({"routeId": route_id, "shape": route_shape, "geoReliable": True})
        else:
            geometry.append({"routeId": route_id, "shape": [], "geoReliable": False})
    return geometry


def make_frame(step: int) -> dict[str, Any]:
    vehicles: list[dict[str, Any]] = []
    georeferenced = network_is_georeferenced()

    for vehicle_id in traci.vehicle.getIDList():
        road_id = traci.vehicle.getRoadID(vehicle_id)
        lane_index = traci.vehicle.getLaneIndex(vehicle_id)
        route_id = traci.vehicle.getRouteID(vehicle_id)
        speed_kmh = traci.vehicle.getSpeed(vehicle_id) * 3.6
        bearing = traci.vehicle.getAngle(vehicle_id)
        distance_m = traci.vehicle.getDistance(vehicle_id)
        stopped = traci.vehicle.isStopped(vehicle_id)
        active_stop_id = active_bus_stop_id(vehicle_id, stopped)

        geo_reliable = False
        lat = None
        lng = None
        if georeferenced:
            try:
                x, y = traci.vehicle.getPosition(vehicle_id)
                longitude, latitude = traci.simulation.convertGeo(x, y, False)
                if 20 <= latitude <= 40 and -12 <= longitude <= -3:
                    lat = round(float(latitude), 7)
                    lng = round(float(longitude), 7)
                    geo_reliable = True
            except Exception:
                pass

        vehicles.append(
            {
                "id": vehicle_id,
                "routeId": route_id[2:] if route_id.startswith("R_") else route_id,
                "lat": lat,
                "lng": lng,
                "geoReliable": geo_reliable,
                "speedKmh": round(speed_kmh, 1),
                "bearing": round(bearing, 1),
                "distanceMeters": round(distance_m, 1),
                "roadId": road_id,
                "laneIndex": int(lane_index),
                "passengerLoad": int(safe_vehicle_parameter(vehicle_id, "casabus.passengerLoad", traci.vehicle.getPersonNumber(vehicle_id))),
                "boardingPax": int(safe_vehicle_parameter(vehicle_id, "casabus.boarding", 0)),
                "alightingPax": int(safe_vehicle_parameter(vehicle_id, "casabus.alighting", 0)),
                "waitingPax": int(safe_vehicle_parameter(vehicle_id, "casabus.waiting", 0)),
                "isStopped": bool(stopped),
                "activeStopId": active_stop_id,
            }
        )

    route_geometry = make_route_geometry() if step == 1 else []
    return {
        "type": "traci:frame",
        "step": step,
        "scenario": active_scenario,
        "intensity": active_intensity,
        "source": "EXTERNAL_TRACI",
        "mappingAuthority": "SUMO_LANE_GEOMETRY" if georeferenced else "PILOT_UNVERIFIED",
        "routeGeometry": route_geometry,
        "vehicles": vehicles,
    }


def apply_command(command: dict[str, Any]) -> dict[str, Any]:
    global running, speed_multiplier, active_scenario, active_intensity, active_demand_regime
    global applied_edge_speed, latest_step

    command_type = command.get("type", "")
    command_id = command.get("commandId")
    status = "APPLIED"
    message = "Command applied by SUMO TraCI"

    try:
        if command_type == "sim:setRunning":
            running = bool(command.get("running", True))
            message = "SUMO simulation running" if running else "SUMO simulation paused"
        elif command_type == "sim:setSpeed":
            speed_multiplier = max(1.0, min(10.0, float(command.get("speedMultiplier", 1.0))))
            message = f"SUMO presentation speed set to {speed_multiplier:g}x"
        elif command_type == "sim:setScenario":
            active_scenario = str(command.get("scenario", "NORMAL_FLOW"))
            apply_scenario_to_edges()
        elif command_type == "sim:setDemand":
            active_demand_regime = str(command.get("demandRegime", active_demand_regime))
            message = f"SUMO passenger demand set to {active_demand_regime}"
        elif command_type == "sim:setTrafficIntensity":
            active_intensity = max(0.6, min(1.8, float(command.get("intensity", 1.0))))
            apply_scenario_to_edges()
        elif command_type == "traci:demand":
            active_demand_regime = str(command.get("demandRegime", active_demand_regime))
            message = f"SUMO passenger demand set to {active_demand_regime}"
        elif command_type == "control:applyHold":
            bus_id = str(command.get("fleetCode") or command.get("busId") or "")
            if bus_id not in traci.vehicle.getIDList():
                status = "REJECTED"
                message = f"SUMO vehicle not found: {bus_id}"
            else:
                hold_sec = max(10.0, min(75.0, float(command.get("holdSec", 30))))
                road_id = traci.vehicle.getRoadID(bus_id)
                if road_id and not road_id.startswith(":"):
                    lane_pos = traci.vehicle.getLanePosition(bus_id)
                    lane_id = f"{road_id}_0"
                    lane_len = traci.lane.getLength(lane_id)
                    stop_pos = max(5.0, min(lane_len - 2.0, lane_pos + 16.0))
                    traci.vehicle.setStop(bus_id, road_id, pos=stop_pos, laneIndex=0, duration=hold_sec)
                else:
                    traci.vehicle.slowDown(bus_id, 0.0, hold_sec)
        elif command_type == "control:releaseHold":
            bus_id = str(command.get("fleetCode") or command.get("busId") or "")
            if bus_id not in traci.vehicle.getIDList():
                status = "REJECTED"
                message = f"SUMO vehicle not found: {bus_id}"
            else:
                traci.vehicle.resume(bus_id)
        elif command_type in ("sim:reset", "traci:reset"):
            manifest = fetch_manifest(timeout_seconds=15)
            generate_pilot_xml(manifest)
            traci.load(["-c", str(CONFIG_FILE), "--no-step-log", "true", "--no-warnings", "true"])
            applied_edge_speed = None
            latest_step = 0
            message = f"SUMO reloaded {len(manifest.get('fleet', []))} Spring-managed buses"
        elif command_type == "traci:syncConfig":
            active_scenario = str(command.get("trafficScenario", active_scenario))
            active_demand_regime = str(command.get("demandRegime", active_demand_regime))
            active_intensity = float(command.get("trafficIntensity", active_intensity))
            speed_multiplier = float(command.get("speedMultiplier", speed_multiplier))
            if "vehicleSpeedCapKmh" in command:
                vehicle_speed_cap_mps = max(5.0, min(60.0, float(command.get("vehicleSpeedCapKmh")))) / 3.6
            apply_scenario_to_edges()
        elif command_type == "traci:scenario":
            active_scenario = str(command.get("scenario", active_scenario))
            apply_scenario_to_edges()
            message = f"SUMO traffic scenario set to {active_scenario}"
        elif command_type == "traci:intensity":
            active_intensity = max(0.6, min(1.8, float(command.get("intensity", active_intensity))))
            apply_scenario_to_edges()
            message = f"SUMO traffic intensity set to {active_intensity:g}x"
        elif command_type == "traci:speed":
            speed_multiplier = max(1.0, min(10.0, float(command.get("speedMultiplier", speed_multiplier))))
            message = f"SUMO presentation speed set to {speed_multiplier:g}x"
        elif command_type == "traci:vehicleSpeedCap":
            speed_cap_kmh = max(5.0, min(60.0, float(command.get("speedCapKmh", 40.0))))
            vehicle_speed_cap_mps = speed_cap_kmh / 3.6
            for veh_id in traci.vehicle.getIDList():
                traci.vehicle.setMaxSpeed(veh_id, vehicle_speed_cap_mps)
            # Also update edge speeds
            apply_scenario_to_edges()
            message = f"Vehicle speed cap set to {speed_cap_kmh:g} km/h"
        elif command_type in ("traci:hold", "traci:releaseHold"):
            pass
        else:
            status = "REJECTED"
            message = f"Unsupported SUMO command: {command_type}"
    except Exception as exc:
        status = "FAILED"
        message = f"SUMO TraCI command failed: {exc}"

    return {
        "type": "traci:ack",
        "commandId": command_id,
        "commandType": command_type,
        "status": status,
        "message": message,
        "sumoStep": latest_step,
        "timestamp": int(time.time() * 1000),
    }


async def run_bridge() -> None:
    global latest_step, latest_heartbeat, bridge_error

    manifest = fetch_manifest()
    print("SUMO manifest loaded", flush=True)
    generate_pilot_xml(manifest)
    print("SUMO pilot XML generated (routes.rou.xml, stops.add.xml)", flush=True)
    # Network is pre-built by Docker build stage (casablanca.net.xml)
    # No need to run build_network() - the georeferenced network already exists

    start_mqtt_publisher()

    traci.start(
        [
            "sumo",
            "-c",
            str(CONFIG_FILE),
            "--step-length",
            "1.0",
            "--no-step-log",
            "true",
            "--no-warnings",
            "true",
        ],
        label="casabus-pilot",
    )
    print("SUMO TraCI started with georeferenced network", flush=True)

    websocket = None
    reconnect_delay = 1.0
    logged_loop_iteration = False

    while True:
        loop_started = time.monotonic()
        if not logged_loop_iteration:
            print("SUMO bridge loop iteration", flush=True)
            logged_loop_iteration = True
        try:
            if websocket is None:
                websocket = await websockets.connect(NODE_TRACI_URL, ping_interval=20, ping_timeout=20)
                bridge_error = None
                latest_heartbeat = time.time()
                await websocket.send(json.dumps({"type": "traci:bridgeHello", "source": "EXTERNAL_TRACI"}))
                await websocket.send(json.dumps({"type": "traci:syncConfig", "trafficScenario": active_scenario, "trafficIntensity": active_intensity, "speedMultiplier": speed_multiplier, "demandRegime": "MORNING_PEAK"}))
                reconnect_delay = 1.0

            if running:
                traci.simulationStep()
                latest_step += 1
                apply_scenario_to_edges()
                update_random_passengers(latest_step)
                latest_heartbeat = time.time()
                if latest_step % 10 == 0:
                    print(f"SUMO step={latest_step} vehicles={len(traci.vehicle.getIDList())}", flush=True)

            frame = make_frame(latest_step)
            publish_sumo_frame(frame)
            bridge_error = None
            latest_heartbeat = time.time()
            await websocket.send(json.dumps(frame))

            try:
                raw = await asyncio.wait_for(websocket.recv(), timeout=0.05)
                command = json.loads(raw)
                ack = apply_command(command)
                await websocket.send(json.dumps(ack))
            except asyncio.TimeoutError:
                pass

            target_interval = 1.0 / max(1.0, speed_multiplier)
            elapsed = time.monotonic() - loop_started
            await asyncio.sleep(max(0.0, target_interval - elapsed))
        except (OSError, ConnectionError, websockets.exceptions.ConnectionClosed) as exc:
            print(f"TraCI WebSocket reconnect: {exc}", flush=True)
            websocket = None
            bridge_error = "Waiting for Node TraCI WebSocket"
            await asyncio.sleep(reconnect_delay)
            reconnect_delay = min(10.0, reconnect_delay * 1.5)
        except Exception as exc:
            print(f"TraCI bridge exception: {exc}", flush=True)
            websocket = None
            bridge_error = str(exc)
            await asyncio.sleep(reconnect_delay)


if __name__ == "__main__":
    threading.Thread(target=start_health_server, daemon=True).start()
    try:
        asyncio.run(run_bridge())
    finally:
        try:
            traci.close()
        except Exception:
            pass
