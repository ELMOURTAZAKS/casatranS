#!/usr/bin/env python3
"""Build a route-scoped, georeferenced SUMO network from OSM and GTFS."""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import os
import shutil
import subprocess
import sys
import zipfile
import xml.etree.ElementTree as ET
from heapq import heappop, heappush
from pathlib import Path
from typing import Any


def run(command: list[str]) -> None:
    print("+", " ".join(command), flush=True)
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode:
        if result.stdout:
            print(result.stdout[-6000:], file=sys.stderr)
        if result.stderr:
            print(result.stderr[-6000:], file=sys.stderr)
        raise subprocess.CalledProcessError(result.returncode, command)
    if result.stdout.strip():
        print(result.stdout[-2000:], flush=True)
    if result.stderr.strip():
        print(result.stderr[-4000:], file=sys.stderr, flush=True)


def find_gtfs2pt() -> str:
    candidates = ["gtfs2pt.py", "/usr/share/sumo/tools/import/gtfs/gtfs2pt.py"]
    sumo_home = os.environ.get("SUMO_HOME")
    if sumo_home:
        candidates.insert(1, str(Path(sumo_home) / "tools/import/gtfs/gtfs2pt.py"))
    for candidate in candidates:
        resolved = shutil.which(candidate) if not candidate.startswith("/") else candidate
        if resolved and Path(resolved).exists():
            return resolved
    raise FileNotFoundError("gtfs2pt.py is required; install SUMO tools or set SUMO_HOME.")


def iter_gtfs_rows(archive: zipfile.ZipFile, name: str):
    with archive.open(name) as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig"))


def parse_gtfs_service_time(value: str | None) -> int | None:
    if not value:
        return None
    try:
        hours, minutes, seconds = (int(part) for part in value.split(":"))
    except (TypeError, ValueError):
        return None
    if minutes not in range(60) or seconds not in range(60) or hours < 0:
        return None
    return hours * 3600 + minutes * 60 + seconds


def read_gtfs_rows(archive: zipfile.ZipFile, name: str, required: bool = True) -> list[dict[str, str]]:
    try:
        return list(iter_gtfs_rows(archive, name))
    except KeyError:
        if required:
            raise
        return []


def active_services(
    archive: zipfile.ZipFile,
    service_date: dt.date,
) -> set[str]:
    date_text = service_date.strftime("%Y%m%d")
    weekday = service_date.strftime("%A").lower()
    services = {
        row["service_id"]
        for row in read_gtfs_rows(archive, "calendar.txt")
        if row["start_date"] <= date_text <= row["end_date"] and row[weekday] == "1"
    }
    for row in read_gtfs_rows(archive, "calendar_dates.txt", required=False):
        if row["date"] != date_text:
            continue
        if row["exception_type"] == "1":
            services.add(row["service_id"])
        elif row["exception_type"] == "2":
            services.discard(row["service_id"])
    return services


def write_all_routes_feed(
    source: zipfile.ZipFile,
    output_path: Path,
    service_date: dt.date,
    direction_ids: tuple[str, str],
    max_routes: int | None,
    requested_route_ids: list[str] | None,
) -> tuple[
    dict[str, dict[str, dict[str, str]]],
    tuple[float, float, float, float],
    dict[str, dict[str, int]],
    dict[str, dict[str, list[dict[str, str]]]],
    list[dict[str, str]],
    list[str],
]:
    service_ids = active_services(source, service_date)
    route_rows = read_gtfs_rows(source, "routes.txt")
    trip_rows = read_gtfs_rows(source, "trips.txt")
    stop_rows = read_gtfs_rows(source, "stops.txt")
    stop_time_counts: dict[str, int] = {}
    active_trips = [row for row in trip_rows if row["service_id"] in service_ids]
    active_trip_ids = {row["trip_id"] for row in active_trips}
    for row in iter_gtfs_rows(source, "stop_times.txt"):
        if row["trip_id"] in active_trip_ids:
            stop_time_counts[row["trip_id"]] = stop_time_counts.get(row["trip_id"], 0) + 1

    trips_by_route: dict[str, dict[str, list[dict[str, str]]]] = {}
    for trip in active_trips:
        trips_by_route.setdefault(trip["route_id"], {}).setdefault(
            trip.get("direction_id", ""), []
        ).append(trip)

    route_by_id = {row["route_id"]: row for row in route_rows}
    selected_by_route: dict[str, dict[str, dict[str, str]]] = {}
    selected_times: dict[str, dict[str, list[dict[str, str]]]] = {}
    expected_stop_counts: dict[str, dict[str, int]] = {}
    selected_trip_ids: set[str] = set()
    preflight_failures: list[dict[str, str]] = []

    requested = set(requested_route_ids or [])
    route_order = (
        [route_by_id[route_id] for route_id in requested_route_ids if route_id in route_by_id]
        if requested_route_ids
        else sorted(route_rows, key=lambda row: (row.get("route_short_name", ""), row["route_id"]))
    )
    if requested_route_ids:
        missing_ids = requested - route_by_id.keys()
        for route_id in sorted(missing_ids):
            preflight_failures.append({
                "routeId": route_id,
                "shortName": route_id,
                "reason": "Requested route ID does not exist in routes.txt",
            })

    eligible_routes: list[tuple[dict[str, str], dict[str, dict[str, str]]]] = []
    for route in route_order:
        route_id = route["route_id"]
        directions_for_route = trips_by_route.get(route_id, {})
        if not directions_for_route:
            preflight_failures.append({
                "routeId": route_id,
                "shortName": route.get("route_short_name", route_id),
                "reason": "No trips for this route are active on the selected service date",
            })
            continue
        selected_directions: dict[str, dict[str, str]] = {}
        for direction_id in direction_ids:
            candidates = directions_for_route.get(direction_id, [])
            if not candidates:
                break
            trip = max(candidates, key=lambda row: stop_time_counts.get(row["trip_id"], 0))
            if stop_time_counts.get(trip["trip_id"], 0) < 2:
                break
            selected_directions[direction_id] = trip

        if len(selected_directions) != len(direction_ids):
            missing_directions = [
                direction_id for direction_id in direction_ids
                if direction_id not in selected_directions
            ]
            preflight_failures.append({
                "routeId": route_id,
                "shortName": route.get("route_short_name", route_id),
                "reason": (
                    "No usable representative trip for direction_id(s): "
                    + ", ".join(missing_directions)
                ),
            })
            continue

        eligible_routes.append((route, selected_directions))

    if requested_route_ids:
        missing_eligible = {
            route_id for route_id in requested_route_ids
            if route_id in route_by_id
            and all(route_id != route["route_id"] for route, _ in eligible_routes)
            and not any(item["routeId"] == route_id for item in preflight_failures)
        }
        for route_id in sorted(missing_eligible):
            preflight_failures.append({
                "routeId": route_id,
                "shortName": route_by_id[route_id].get("route_short_name", route_id),
                "reason": "Route did not pass GTFS service/direction preflight",
            })

    selected_route_pairs = eligible_routes[:max_routes] if max_routes else eligible_routes
    not_selected_route_ids = [
        route["route_id"]
        for route, _ in eligible_routes[len(selected_route_pairs):]
    ]

    for route, selected_directions in selected_route_pairs:
        route_id = route["route_id"]
        route_counts: dict[str, int] = {}
        for direction_id, trip in selected_directions.items():
            trip_id = trip["trip_id"]
            selected_trip_ids.add(trip_id)
            route_counts[direction_id] = stop_time_counts[trip_id]
        selected_by_route[route_id] = selected_directions
        expected_stop_counts[route_id] = route_counts

    if not selected_by_route:
        raise ValueError(
            "No routes passed GTFS preflight for the requested direction IDs "
            f"{direction_ids}"
        )

    selected_stop_times: dict[str, list[dict[str, str]]] = {
        trip_id: [] for trip_id in selected_trip_ids
    }
    for row in iter_gtfs_rows(source, "stop_times.txt"):
        trip_id = row["trip_id"]
        if trip_id in selected_stop_times:
            selected_stop_times[trip_id].append(row)
    for rows in selected_stop_times.values():
        rows.sort(key=lambda row: int(row["stop_sequence"]))
    for route_id, selected_directions in selected_by_route.items():
        selected_times[route_id] = {
            direction_id: selected_stop_times[trip["trip_id"]]
            for direction_id, trip in selected_directions.items()
        }

    selected_stops = {
        row["stop_id"]
        for route_id in selected_by_route
        for direction_id in selected_by_route[route_id]
        for row in selected_stop_times[selected_by_route[route_id][direction_id]["trip_id"]]
    }
    selected_shapes = {
        row.get("shape_id")
        for route_id in selected_by_route
        for direction_id in selected_by_route[route_id]
        for row in [selected_by_route[route_id][direction_id]]
        if row.get("shape_id")
    }
    filtered_route_rows = [route_by_id[route_id] for route_id in selected_by_route]
    filtered_trip_rows = [
        row for row in active_trips
        if row["trip_id"] in selected_trip_ids
    ]
    filtered_times = [
        row
        for trip_id in selected_trip_ids
        for row in selected_stop_times[trip_id]
    ]
    filtered_stops = [row for row in stop_rows if row["stop_id"] in selected_stops]
    filtered_shapes = [
        row for row in iter_gtfs_rows(source, "shapes.txt")
        if row["shape_id"] in selected_shapes
    ]
    filtered_shapes.sort(key=lambda row: (row["shape_id"], int(row["shape_pt_sequence"])))
    selected_service_ids = {row["service_id"] for row in filtered_trip_rows}
    filtered_calendar = [
        row for row in read_gtfs_rows(source, "calendar.txt")
        if row["service_id"] in selected_service_ids
    ]
    filtered_exceptions = [
        row for row in read_gtfs_rows(source, "calendar_dates.txt", required=False)
        if row["service_id"] in selected_service_ids
    ]

    files = {
        "routes.txt": filtered_route_rows,
        "trips.txt": filtered_trip_rows,
        "stop_times.txt": filtered_times,
        "stops.txt": filtered_stops,
        "shapes.txt": filtered_shapes,
        "calendar.txt": filtered_calendar,
        "calendar_dates.txt": filtered_exceptions,
    }
    with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as filtered:
        for name, rows in files.items():
            if not rows:
                if name == "calendar_dates.txt":
                    fields = ["service_id", "date", "exception_type"]
                    rows = []
                else:
                    continue
            else:
                fields = list(rows[0])
            buffer = io.StringIO(newline="")
            writer = csv.DictWriter(buffer, fieldnames=fields, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
            filtered.writestr(name, buffer.getvalue())

    coordinates = []
    for row in filtered_stops:
        coordinates.append((float(row["stop_lat"]), float(row["stop_lon"])))
    for row in filtered_shapes:
        coordinates.append((float(row["shape_pt_lat"]), float(row["shape_pt_lon"])))
    if len(coordinates) < 2:
        raise ValueError("Active GTFS routes do not have sufficient stop/shape coordinates")
    south = min(point[0] for point in coordinates) - 0.03
    north = max(point[0] for point in coordinates) + 0.03
    west = min(point[1] for point in coordinates) - 0.03
    east = max(point[1] for point in coordinates) + 0.03
    return (
        selected_by_route,
        (west, south, east, north),
        expected_stop_counts,
        selected_times,
        preflight_failures,
        not_selected_route_ids,
    )


def write_filtered_feed(
    source: zipfile.ZipFile,
    output_path: Path,
    route_id: str,
    service_date: dt.date,
    direction_ids: tuple[str, str],
) -> tuple[dict[str, Any], tuple[float, float, float, float], dict[str, int]]:
    service_ids = active_services(source, service_date)
    route_rows = [row for row in read_gtfs_rows(source, "routes.txt") if row["route_id"] == route_id]
    if len(route_rows) != 1:
        raise ValueError(f"Expected one GTFS route {route_id}; found {len(route_rows)}")

    route_trips = [
        row for row in read_gtfs_rows(source, "trips.txt")
        if row["route_id"] == route_id and row["service_id"] in service_ids
    ]
    trip_ids = {row["trip_id"] for row in route_trips}
    stop_time_counts: dict[str, int] = {}
    for row in iter_gtfs_rows(source, "stop_times.txt"):
        if row["trip_id"] in trip_ids:
            stop_time_counts[row["trip_id"]] = stop_time_counts.get(row["trip_id"], 0) + 1

    selected: dict[str, dict[str, str]] = {}
    for direction_id in direction_ids:
        candidates = [row for row in route_trips if row.get("direction_id", "") == direction_id]
        if not candidates:
            raise ValueError(f"Route {route_id} has no active trip for direction_id={direction_id}")
        selected[direction_id] = max(candidates, key=lambda row: stop_time_counts.get(row["trip_id"], 0))

    selected_trip_ids = {row["trip_id"] for row in selected.values()}
    selected_service_ids = {row["service_id"] for row in selected.values()}
    selected_times = [
        row for row in iter_gtfs_rows(source, "stop_times.txt")
        if row["trip_id"] in selected_trip_ids
    ]
    selected_times.sort(key=lambda row: (row["trip_id"], int(row["stop_sequence"])))
    expected_stop_counts = {
        direction: sum(1 for row in selected_times if row["trip_id"] == trip["trip_id"])
        for direction, trip in selected.items()
    }
    stop_ids = {row["stop_id"] for row in selected_times}
    selected_stops = [row for row in iter_gtfs_rows(source, "stops.txt") if row["stop_id"] in stop_ids]
    shape_ids = {row["shape_id"] for row in selected.values() if row.get("shape_id")}
    selected_shapes = [
        row for row in iter_gtfs_rows(source, "shapes.txt")
        if row["shape_id"] in shape_ids
    ]
    selected_shapes.sort(key=lambda row: (row["shape_id"], int(row["shape_pt_sequence"])))
    selected_calendar = [
        row for row in read_gtfs_rows(source, "calendar.txt")
        if row["service_id"] in selected_service_ids
    ]
    selected_exceptions = [
        row for row in read_gtfs_rows(source, "calendar_dates.txt", required=False)
        if row["service_id"] in selected_service_ids
    ]

    files = {
        "routes.txt": route_rows,
        "trips.txt": list(selected.values()),
        "stop_times.txt": selected_times,
        "stops.txt": selected_stops,
        "shapes.txt": selected_shapes,
        "calendar.txt": selected_calendar,
        "calendar_dates.txt": selected_exceptions,
    }
    with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as filtered:
        for name, rows in files.items():
            if rows:
                fields = list(rows[0])
            elif name == "calendar_dates.txt":
                fields = ["service_id", "date", "exception_type"]
            else:
                continue
            buffer = io.StringIO(newline="")
            writer = csv.DictWriter(buffer, fieldnames=fields, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
            filtered.writestr(name, buffer.getvalue())

    coordinates = [
        (float(row["stop_lat"]), float(row["stop_lon"])) for row in selected_stops
    ]
    coordinates.extend(
        (float(row["shape_pt_lat"]), float(row["shape_pt_lon"])) for row in selected_shapes
    )
    if len(coordinates) < 2:
        raise ValueError(f"Route {route_id} does not have sufficient stop/shape coordinates")
    south = min(point[0] for point in coordinates) - 0.02
    north = max(point[0] for point in coordinates) + 0.02
    west = min(point[1] for point in coordinates) - 0.02
    east = max(point[1] for point in coordinates) + 0.02
    return selected, (west, south, east, north), expected_stop_counts


def normalize_gtfs2pt_id(value: str) -> str:
    if value.startswith("('") and "',)" in value:
        prefix, suffix = value[2:].split("',)", 1)
        return prefix + suffix
    return value


def shortest_bus_connector(network: Any, start_node: Any, target_node: Any) -> list[str]:
    start_id = start_node.getID()
    target_id = target_node.getID()
    if start_id == target_id:
        return []

    distances = {start_id: 0.0}
    previous: dict[str, tuple[str, Any]] = {}
    queue: list[tuple[float, str]] = [(0.0, start_id)]
    nodes = {start_id: start_node, target_id: target_node}
    while queue:
        distance, node_id = heappop(queue)
        if distance != distances.get(node_id):
            continue
        if node_id == target_id:
            break
        node = nodes.get(node_id)
        if node is None:
            continue
        for edge in node.getOutgoing():
            if not edge.allows("bus"):
                continue
            next_node = edge.getToNode()
            next_id = next_node.getID()
            next_distance = distance + edge.getLength()
            if next_distance >= distances.get(next_id, float("inf")):
                continue
            distances[next_id] = next_distance
            previous[next_id] = (node_id, edge)
            nodes[next_id] = next_node
            heappush(queue, (next_distance, next_id))

    if target_id not in previous:
        raise ValueError("Mapped directions do not have a bus-legal road connector at the terminus")
    path: list[str] = []
    current = target_id
    while current != start_id:
        prior, edge = previous[current]
        path.append(edge.getID())
        current = prior
    return list(reversed(path))


def ensure_connected(network: Any, edges: list[str], label: str) -> None:
    for source, target in zip(edges, edges[1:]):
        if network.getEdge(source).getToNode().getID() != network.getEdge(target).getFromNode().getID():
            raise ValueError(f"{label} contains disconnected SUMO edges: {source} -> {target}")


def extract_shape_geometry(network: Any, edges: list[str]) -> list[dict[str, float]]:
    """Extract lat/lng coordinates from SUMO edge geometry."""
    shape = []
    for edge_id in edges:
        edge = network.getEdge(edge_id)
        if edge is None:
            continue
        # Get edge geometry (list of (x, y) in UTM)
        geometry = edge.getShape()
        if not geometry:
            continue
        # Convert each point to lat/lng - convertXY2LonLat returns (lon, lat)
        for x, y in geometry:
            lon, lat = network.convertXY2LonLat(x, y)
            shape.append({"lat": lat, "lng": lon})
    return shape


def build_all_route_catalogue(
    archive: zipfile.ZipFile,
    out: Path,
    network: Any,
    raw_route_root: ET.Element,
    raw_additional_root: ET.Element,
    selected_by_route: dict[str, dict[str, dict[str, str]]],
    selected_times: dict[str, dict[str, list[dict[str, str]]]],
    expected_stop_counts: dict[str, dict[str, int]],
    outbound_direction_id: str,
    inbound_direction_id: str,
    service_date: str,
) -> dict[str, Any]:
    stop_rows = read_gtfs_rows(archive, "stops.txt")
    stop_by_id = {row["stop_id"]: row for row in stop_rows}
    route_rows = read_gtfs_rows(archive, "routes.txt")
    route_by_id = {row["route_id"]: row for row in route_rows}

    trip_direction: dict[str, str] = {}
    trip_route: dict[str, str] = {}
    for route_id, directions in selected_by_route.items():
        for direction_id, trip in directions.items():
            trip_direction[trip["trip_id"]] = direction_id
            trip_route[trip["trip_id"]] = route_id

    edges_by_trip_direction: dict[str, list[str]] = {}
    for route in raw_route_root.findall("route"):
        generated_id = normalize_gtfs2pt_id(route.get("id", ""))
        if generated_id in trip_direction:
            edges_by_trip_direction[generated_id] = route.get("edges", "").split()

    mapped_stops_by_trip: dict[str, list[dict[str, Any]]] = {}
    for stop in raw_additional_root.findall("busStop"):
        generated_id = normalize_gtfs2pt_id(stop.get("id", ""))
        trip_id, _, generated_sequence = generated_id.rpartition(".")
        if trip_id not in trip_direction:
            continue
        mapped_stops_by_trip.setdefault(trip_id, []).append({
            "laneId": stop.get("lane"),
            "startPosM": float(stop.get("startPos", "0")),
            "endPosM": float(stop.get("endPos", "0")),
            "sumoSequence": int(generated_sequence) + 1,
        })

    catalogue: dict[str, Any] = {
        "source": "CASABLANCASumoRouteCatalogue",
        "serviceDate": service_date,
        "mappingAuthority": "SUMO_LANE_GEOMETRY",
        "routes": [],
        "failures": [],
    }
    shape_catalogue: dict[str, Any] = {
        "source": "CASABLANCASumoShapeCatalogue",
        "serviceDate": service_date,
        "routes": {},
    }

    for gtfs_route_id, directions in selected_by_route.items():
        route_row = route_by_id[gtfs_route_id]
        short_name = route_row.get("route_short_name", gtfs_route_id).strip()
        route_id = f"CAS_{gtfs_route_id}"
        route_entry: dict[str, Any] = {
            "routeId": route_id,
            "sourceGtfsRouteId": gtfs_route_id,
            "shortName": short_name,
            "longName": route_row.get("route_long_name", short_name),
            "mappingAuthority": "SUMO_LANE_GEOMETRY",
            "outbound": None,
            "inbound": None,
            "loop": None,
        }
        shape_entry: dict[str, Any] = {"outbound": [], "inbound": []}
        mapping_failures: list[str] = []

        for direction_name, direction_id in (
            ("OUTBOUND", outbound_direction_id),
            ("INBOUND", inbound_direction_id),
        ):
            trip = directions.get(direction_id)
            if trip is None:
                mapping_failures.append(f"{direction_name}: GTFS trip not selected")
                continue
            trip_id = trip["trip_id"]
            edges = edges_by_trip_direction.get(trip_id, [])
            if len(edges) < 2:
                mapping_failures.append(f"{direction_name}: SUMO edge path not mapped")
                continue
            try:
                ensure_connected(network, edges, f"{short_name} {direction_name}")
                shape = extract_shape_geometry(network, edges)
                if len(shape) < 2:
                    raise ValueError("shape has fewer than two points")
            except Exception as exc:
                mapping_failures.append(f"{direction_name}: {exc}")
                continue

            stop_entries: list[dict[str, Any]] = []
            trip_stops = selected_times[gtfs_route_id].get(direction_id, [])
            for mapped_stop in sorted(mapped_stops_by_trip.get(trip_id, []), key=lambda item: item["sumoSequence"]):
                sequence = mapped_stop["sumoSequence"]
                if sequence > len(trip_stops):
                    continue
                gtfs_stop = trip_stops[sequence - 1]
                stop_row = stop_by_id.get(gtfs_stop["stop_id"])
                if not stop_row:
                    continue
                stop_entries.append({
                    "stopId": f"{short_name}_{direction_name}_{sequence:02d}",
                    "gtfsStopId": gtfs_stop["stop_id"],
                    "sequence": sequence,
                    "direction": direction_name,
                    "name": stop_row.get("stop_name", ""),
                    "lat": float(stop_row["stop_lat"]),
                    "lng": float(stop_row["stop_lon"]),
                    "scheduledArrivalTimeSec": parse_gtfs_service_time(gtfs_stop.get("arrival_time")),
                    "scheduledDepartureTimeSec": parse_gtfs_service_time(gtfs_stop.get("departure_time")),
                    "sumoBusStopId": f"{short_name}_{direction_name}_{sequence:02d}",
                    "laneId": mapped_stop["laneId"],
                    "startPosM": mapped_stop["startPosM"],
                    "endPosM": mapped_stop["endPosM"],
                })

            route_entry[direction_name.lower()] = {
                "sumoRouteId": f"R_{short_name}_{direction_name}",
                "edges": edges,
                "stops": stop_entries,
                "expectedStopCount": expected_stop_counts[gtfs_route_id].get(direction_id, len(trip_stops)),
                "mappedStopCount": len(stop_entries),
                "tripId": trip_id,
                "shapeId": trip.get("shape_id", ""),
                "departureTime": trip_stops[0].get("arrival_time", "") if trip_stops else "",
            }
            shape_entry[direction_name.lower()] = shape

        if route_entry["outbound"] is not None and route_entry["inbound"] is not None:
            outbound_edges = route_entry["outbound"]["edges"]
            inbound_edges = route_entry["inbound"]["edges"]
            try:
                connector = shortest_bus_connector(
                    network,
                    network.getEdge(inbound_edges[-1]).getToNode(),
                    network.getEdge(outbound_edges[0]).getFromNode(),
                )
            except Exception as exc:
                connector = []
                mapping_failures.append(f"LOOP: {exc}")
            route_entry["loop"] = {
                "outboundRouteId": f"R_{short_name}_LOOP_OUTBOUND",
                "inboundRouteId": f"R_{short_name}_LOOP_INBOUND",
                "edges": outbound_edges + inbound_edges + connector,
                "connectorEdges": connector,
            }
            catalogue["routes"].append(route_entry)
            shape_catalogue["routes"][route_id] = shape_entry
            if short_name == "L05":
                (out / "sumo_route_map.json").write_text(json.dumps(route_entry, indent=2) + "\n", encoding="utf-8")
                (out / "shape_geometry.json").write_text(json.dumps(shape_entry, indent=2) + "\n", encoding="utf-8")
        else:
            catalogue["failures"].append({
                "routeId": gtfs_route_id,
                "shortName": short_name,
                "reason": "; ".join(mapping_failures),
            })

    (out / "sumo_route_catalogue.json").write_text(json.dumps(catalogue, indent=2) + "\n", encoding="utf-8")
    (out / "shape_geometry_catalogue.json").write_text(json.dumps(shape_catalogue, indent=2) + "\n", encoding="utf-8")
    return catalogue


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--osm", required=True, help="OSM PBF or XML source")
    parser.add_argument("--gtfs", required=True, help="GTFS zip archive")
    parser.add_argument("--date", required=True, help="Active service date, YYYYMMDD")
    parser.add_argument("--route-id", default="L005", help="GTFS route_id to map")
    parser.add_argument("--short-name", default="L05", help="Canonical route name")
    parser.add_argument("--outbound-direction-id", default="1", help="GTFS direction_id treated as outbound")
    parser.add_argument("--inbound-direction-id", default="0", help="GTFS direction_id treated as inbound")
    parser.add_argument("--catalogue", action="store_true", help="Build a route catalogue instead of a single route")
    parser.add_argument("--max-routes", type=int, default=20, help="Maximum eligible routes in catalogue mode")
    parser.add_argument("--route-ids", help="Optional comma-separated GTFS route IDs to include")
    parser.add_argument("--all-routes", action="store_true", help="Deprecated alias for --catalogue without a route limit")
    parser.add_argument("--out", default="sumo/casablanca-built", help="Output directory")
    args = parser.parse_args()

    catalogue_mode = args.catalogue or args.all_routes or bool(args.route_ids)
    if args.max_routes < 1:
        parser.error("--max-routes must be greater than zero")
    if args.outbound_direction_id == args.inbound_direction_id:
        parser.error("Outbound and inbound direction IDs must be different")

    osm = Path(args.osm).resolve()
    gtfs = Path(args.gtfs).resolve()
    out = Path(args.out).resolve()
    if not osm.exists() or not gtfs.exists():
        raise FileNotFoundError(osm if not osm.exists() else gtfs)
    for tool in ("osmium", "netconvert", "sumo"):
        if not shutil.which(tool):
            raise FileNotFoundError(f"{tool} is required; run this inside the SUMO image")
    out.mkdir(parents=True, exist_ok=True)
    service_date = dt.datetime.strptime(args.date, "%Y%m%d").date()
    direction_ids = (args.outbound_direction_id, args.inbound_direction_id)
    selected_all: dict[str, dict[str, dict[str, str]]] = {}
    selected_times: dict[str, dict[str, list[dict[str, str]]]] = {}
    expected_all: dict[str, dict[str, int]] = {}
    preflight_failures: list[dict[str, str]] = []
    not_selected_route_ids: list[str] = []
    route_ids = (
        [route_id.strip() for route_id in args.route_ids.split(",") if route_id.strip()]
        if args.route_ids else None
    )
    filtered_gtfs = out / ("route-catalogue-samples.zip" if catalogue_mode else "l005-direction-samples.zip")
    with zipfile.ZipFile(gtfs) as archive:
        if catalogue_mode:
            (
                selected_all,
                bounds,
                expected_all,
                selected_times,
                preflight_failures,
                not_selected_route_ids,
            ) = write_all_routes_feed(
                archive,
                filtered_gtfs,
                service_date,
                direction_ids,
                None if args.all_routes else args.max_routes,
                route_ids,
            )
        else:
            selected, bounds, expected_stop_counts = write_filtered_feed(
                archive,
                filtered_gtfs,
                args.route_id,
                service_date,
                direction_ids,
            )

    west, south, east, north = bounds
    bbox = f"{west:.6f},{south:.6f},{east:.6f},{north:.6f}"
    clipped_pbf = out / "casablanca-route.osm.pbf"
    clipped_osm = out / "casablanca-route.osm.xml"
    network_file = out / "casablanca.net.xml"
    raw_routes = out / "gtfs-mapped.rou.xml"
    raw_stops = out / "gtfs-mapped.add.xml"
    fcd_dir = out / "fcd"
    fcd_dir.mkdir(exist_ok=True)

    run(["osmium", "extract", "--bbox", bbox, "--strategy=simple", "--overwrite", "--output", str(clipped_pbf), str(osm)])
    run(["osmium", "cat", str(clipped_pbf), "--output-format=osm", "--overwrite", "--output", str(clipped_osm)])
    run([
        "netconvert", "--osm-files", str(clipped_osm), "--output-file", str(network_file),
        "--proj.utm", "--junctions.join", "--tls.guess-signals", "--tls.join", "--geometry.remove",
    ])

    gtfs2pt = find_gtfs2pt()
    run([
        sys.executable, gtfs2pt, "--network", str(network_file), "--gtfs", str(filtered_gtfs),
        "--date", args.date, "--modes", "bus", "--bbox=" + bbox,
        "--route-output", str(raw_routes), "--additional-output", str(raw_stops),
        "--warning-output", str(out / "gtfs-unmapped.xml"), "--fcd", str(fcd_dir),
        "--min-stops", "2", "--warn-unmapped", "--verbose",
    ])

    tools_path = Path(os.environ.get("SUMO_HOME", "/usr/share/sumo")) / "tools"
    sys.path.insert(0, str(tools_path))
    import sumolib

    network = sumolib.net.readNet(str(network_file))
    raw_route_root = ET.parse(raw_routes).getroot()
    raw_additional_root = ET.parse(raw_stops).getroot()
    if catalogue_mode:
        with zipfile.ZipFile(gtfs) as archive:
            catalogue = build_all_route_catalogue(
                archive,
                out,
                network,
                raw_route_root,
                raw_additional_root,
                selected_all,
                selected_times,
                expected_all,
                args.outbound_direction_id,
                args.inbound_direction_id,
                args.date,
            )
        catalogue["failures"] = preflight_failures + catalogue["failures"]
        catalogue["requestedRouteLimit"] = None if args.all_routes else args.max_routes
        catalogue["notSelectedRouteIds"] = not_selected_route_ids
        catalogue["selectedGtfsRouteIds"] = list(selected_all)
        catalogue["configuredDirectionIds"] = {
            "outbound": args.outbound_direction_id,
            "inbound": args.inbound_direction_id,
        }
        if route_ids:
            catalogue["requestedRouteIds"] = route_ids
        (out / "sumo_route_catalogue.json").write_text(
            json.dumps(catalogue, indent=2) + "\n",
            encoding="utf-8",
        )
        print(
            "Mapped routes:", len(catalogue["routes"]),
            "mapping failures:", len(catalogue["failures"]),
            "not selected due to route limit:", len(not_selected_route_ids),
            flush=True,
        )
        if len(catalogue["routes"]) < len(selected_all):
            raise RuntimeError(
                f"Only {len(catalogue['routes'])} of {len(selected_all)} selected GTFS routes "
                "mapped successfully; inspect sumo_route_catalogue.json failures"
            )
        return 0

    trip_direction = {
        row["trip_id"]: direction for direction, row in selected.items()
    }
    route_by_direction: dict[str, list[str]] = {}
    for route in raw_route_root.findall("route"):
        generated_id = normalize_gtfs2pt_id(route.get("id", ""))
        direction = trip_direction.get(generated_id)
        if direction is not None:
            route_by_direction[direction] = route.get("edges", "").split()

    direction_edges = {
        "OUTBOUND": route_by_direction.get(args.outbound_direction_id, []),
        "INBOUND": route_by_direction.get(args.inbound_direction_id, []),
    }
    selected_trip_ids = {trip["trip_id"] for trip in selected.values()}
    stop_times_by_trip: dict[str, list[dict[str, str]]] = {
        trip_id: [] for trip_id in selected_trip_ids
    }
    with zipfile.ZipFile(filtered_gtfs) as sample_archive:
        for stop_time in read_gtfs_rows(sample_archive, "stop_times.txt"):
            trip_id = stop_time.get("trip_id", "")
            if trip_id in stop_times_by_trip:
                stop_times_by_trip[trip_id].append(stop_time)
        stop_by_id = {
            row["stop_id"]: row for row in read_gtfs_rows(sample_archive, "stops.txt")
        }
    for stop_times in stop_times_by_trip.values():
        stop_times.sort(key=lambda row: int(row.get("stop_sequence", "0")))

    def selected_trip_metadata(direction_id: str) -> dict[str, str]:
        trip = selected.get(direction_id)
        if trip is None:
            return {}
        stop_times = stop_times_by_trip.get(trip["trip_id"], [])
        first_stop_time = stop_times[0] if stop_times else {}
        return {
            "tripId": trip["trip_id"],
            "shapeId": trip.get("shape_id", ""),
            "departureTime": first_stop_time.get("departure_time")
            or first_stop_time.get("arrival_time", ""),
        }

    for direction, edges in direction_edges.items():
        if len(edges) < 2:
            raise ValueError(f"GTFS route {args.route_id} produced no usable {direction} edge path")
        ensure_connected(network, edges, direction)

    outbound = direction_edges["OUTBOUND"]
    inbound = direction_edges["INBOUND"]
    connector = shortest_bus_connector(
        network,
        network.getEdge(inbound[-1]).getToNode(),
        network.getEdge(outbound[0]).getFromNode(),
    )
    loop_edges = outbound + inbound + connector
    ensure_connected(network, loop_edges + loop_edges[:1], "bidirectional loop")

    mapped_stops: dict[str, list[dict[str, Any]]] = {"OUTBOUND": [], "INBOUND": []}
    for stop in raw_additional_root.findall("busStop"):
        generated_id = normalize_gtfs2pt_id(stop.get("id", ""))
        trip_id, _, generated_sequence = generated_id.rpartition(".")
        direction_id = trip_direction.get(trip_id)
        if direction_id not in (args.outbound_direction_id, args.inbound_direction_id):
            continue
        direction = "OUTBOUND" if direction_id == args.outbound_direction_id else "INBOUND"
        sequence = int(generated_sequence) + 1
        trip = selected[direction_id]
        trip_stops = stop_times_by_trip.get(trip["trip_id"], [])
        if sequence > len(trip_stops):
            raise ValueError(f"SUMO stop sequence {sequence} exceeds GTFS trip {trip['trip_id']}")
        gtfs_stop = trip_stops[sequence - 1]
        gtfs_stop_id = gtfs_stop["stop_id"]
        stop_row = stop_by_id.get(gtfs_stop_id)
        if stop_row is None:
            raise ValueError(f"GTFS stop {gtfs_stop_id} is missing from stops.txt")
        stop_id = f"{args.short_name}_{direction}_{sequence:02d}"
        mapped_stops[direction].append({
            "stopId": stop_id,
            "gtfsStopId": gtfs_stop_id,
            "sequence": sequence,
            "direction": direction,
            "name": stop_row.get("stop_name", stop.get("name", "")),
            "lat": float(stop_row["stop_lat"]),
            "lng": float(stop_row["stop_lon"]),
            "scheduledArrivalTimeSec": parse_gtfs_service_time(gtfs_stop.get("arrival_time")),
            "scheduledDepartureTimeSec": parse_gtfs_service_time(gtfs_stop.get("departure_time")),
            "sumoBusStopId": stop_id,
            "laneId": stop.get("lane"),
            "startPosM": float(stop.get("startPos", "0")),
            "endPosM": float(stop.get("endPos", "0")),
        })
    for stops in mapped_stops.values():
        stops.sort(key=lambda stop: stop["sequence"])

    expected_counts = {
        "OUTBOUND": expected_stop_counts[args.outbound_direction_id],
        "INBOUND": expected_stop_counts[args.inbound_direction_id],
    }
    route_map = {
        "routeId": "CAS_L05",
        "shortName": args.short_name,
        "sourceGtfsRouteId": args.route_id,
        "serviceDate": args.date,
        "mappingAuthority": "SUMO_LANE_GEOMETRY",
        "outbound": {
            "sumoRouteId": f"R_{args.short_name}_OUTBOUND",
            "edges": outbound,
            "stops": mapped_stops["OUTBOUND"],
            "expectedStopCount": expected_counts["OUTBOUND"],
            "mappedStopCount": len(mapped_stops["OUTBOUND"]),
            **selected_trip_metadata(args.outbound_direction_id),
        },
        "inbound": {
            "sumoRouteId": f"R_{args.short_name}_INBOUND",
            "edges": inbound,
            "stops": mapped_stops["INBOUND"],
            "expectedStopCount": expected_counts["INBOUND"],
            "mappedStopCount": len(mapped_stops["INBOUND"]),
            **selected_trip_metadata(args.inbound_direction_id),
        },
        "loop": {
            "outboundRouteId": f"R_{args.short_name}_LOOP_OUTBOUND",
            "inboundRouteId": f"R_{args.short_name}_LOOP_INBOUND",
            "edges": loop_edges,
            "connectorEdges": connector,
        },
    }
    (out / "sumo_route_map.json").write_text(json.dumps(route_map, indent=2) + "\n", encoding="utf-8")

    # Extract and save shape geometry (lat/lng arrays for map rendering)
    shape_geometry = {
        "outbound": extract_shape_geometry(network, outbound),
        "inbound": extract_shape_geometry(network, inbound),
    }
    (out / "shape_geometry.json").write_text(json.dumps(shape_geometry, indent=2) + "\n", encoding="utf-8")

    config = f'''<?xml version="1.0" encoding="UTF-8"?>
<configuration>
  <input>
    <net-file value="{network_file.name}"/>
    <route-files value="routes.rou.xml"/>
    <additional-files value="stops.add.xml"/>
  </input>
  <time>
    <begin value="0"/>
    <end value="86400"/>
    <step-length value="1.0"/>
  </time>
</configuration>
'''
    (out / "casablanca.sumocfg").write_text(config, encoding="utf-8")
    print(
        "Mapped route:", args.route_id,
        "outbound edges/stops:", len(outbound), f"{len(mapped_stops['OUTBOUND'])}/{expected_counts['OUTBOUND']}",
        "inbound edges/stops:", len(inbound), f"{len(mapped_stops['INBOUND'])}/{expected_counts['INBOUND']}",
        "loop connector edges:", len(connector),
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
