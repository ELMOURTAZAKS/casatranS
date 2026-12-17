import importlib.util
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from xml.etree import ElementTree
from types import SimpleNamespace
from unittest.mock import Mock, patch


sys.modules.setdefault("traci", types.ModuleType("traci"))
sys.modules.setdefault("websockets", types.ModuleType("websockets"))
BRIDGE_PATH = Path(__file__).parents[1] / "traci_bridge.py"
SPEC = importlib.util.spec_from_file_location("traci_bridge_under_test", BRIDGE_PATH)
bridge = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = bridge
SPEC.loader.exec_module(bridge)


class TraciBridgeTests(unittest.TestCase):
    def test_frame_includes_converted_vehicle_coordinates_and_only_initial_geometry(self):
        vehicle = SimpleNamespace(
            getIDList=lambda: ["L05-OUTBOUND"],
            getRoadID=lambda _: "edge-1",
            getLaneIndex=lambda _: 0,
            getRouteID=lambda _: "R_L05_OUTBOUND",
            getSpeed=lambda _: 5.0,
            getAngle=lambda _: 90.0,
            getDistance=lambda _: 100.0,
            isStopped=lambda _: False,
            getLaneID=lambda _: "edge-1_0",
            getLanePosition=lambda _: 20.0,
            getNextStops=lambda _: [],
            getPosition=lambda _: (120.0, 340.0),
            getParameter=lambda *_: "",
            getPersonNumber=lambda _: 0,
        )
        bridge.traci = SimpleNamespace(
            vehicle=vehicle,
            simulation=SimpleNamespace(convertGeo=lambda *_: (-7.61, 33.60)),
        )
        bridge.network_is_georeferenced = lambda: True
        bridge.make_route_geometry = Mock(return_value=[])

        first_frame = bridge.make_frame(1)
        next_frame = bridge.make_frame(2)

        self.assertEqual(first_frame["vehicles"][0]["lat"], 33.6)
        self.assertEqual(first_frame["vehicles"][0]["lng"], -7.61)
        self.assertTrue(first_frame["vehicles"][0]["geoReliable"])
        self.assertEqual(first_frame["mappingAuthority"], "SUMO_LANE_GEOMETRY")
        self.assertEqual(first_frame["routeGeometry"], [])
        self.assertEqual(next_frame["routeGeometry"], [])
        bridge.make_route_geometry.assert_called_once()

    def test_active_stop_requires_stopped_vehicle_inside_mapped_stop(self):
        stop = SimpleNamespace(
            stoppingPlaceID="L05_OUTBOUND_02",
            lane="edge-1_0",
            startPos=10.0,
            endPos=18.0,
        )
        bridge.traci = SimpleNamespace(
            vehicle=SimpleNamespace(
                getLaneID=lambda _: "edge-1_0",
                getLanePosition=lambda _: 14.0,
                getNextStops=lambda _: [stop],
            )
        )

        self.assertEqual(bridge.active_bus_stop_id("bus-1", True), "L05_OUTBOUND_02")
        self.assertIsNone(bridge.active_bus_stop_id("bus-1", False))

    def test_network_edge_speeds_are_not_reapplied_each_step(self):
        edge_ids = Mock(return_value=["edge-1", ":junction_0"])
        set_edge_speed = Mock()
        bridge.traci = SimpleNamespace(
            isLoaded=lambda: True,
            edge=SimpleNamespace(getIDList=edge_ids, setMaxSpeed=set_edge_speed),
            vehicle=SimpleNamespace(getIDList=lambda: [], setMaxSpeed=Mock()),
        )
        bridge.network_edge_ids = None
        bridge.applied_edge_speed = None
        bridge.active_scenario = "NORMAL_FLOW"
        bridge.active_intensity = 1.0
        bridge.vehicle_speed_cap_mps = 11.11

        bridge.apply_scenario_to_edges()
        bridge.apply_scenario_to_edges()

        edge_ids.assert_called_once()
        set_edge_speed.assert_called_once_with("edge-1", 11.11)

    def test_vehicle_departures_are_relative_to_earliest_gtfs_time(self):
        manifest_route = {
            "routeId": "CAS_TEST",
            "shortName": "T1",
            "outboundSumoRouteId": "R_T1_OUTBOUND",
            "inboundSumoRouteId": "R_T1_INBOUND",
        }
        fleet = [
            {
                "sumoVehicleId": "T1-INBOUND",
                "routeId": "CAS_TEST",
                "capacity": 85,
                "departureSec": 25200,
                "direction": "INBOUND",
            },
            {
                "sumoVehicleId": "T1-OUTBOUND",
                "routeId": "CAS_TEST",
                "capacity": 85,
                "departureSec": 28800,
                "direction": "OUTBOUND",
            },
        ]
        route_map = {
            "routeId": "CAS_TEST",
            "shortName": "T1",
            "outbound": {"sumoRouteId": "R_T1_OUTBOUND", "edges": ["e1", "e2"], "stops": []},
            "inbound": {"sumoRouteId": "R_T1_INBOUND", "edges": ["e3", "e4"], "stops": []},
        }

        with tempfile.TemporaryDirectory() as temp_dir:
            pilot_dir = Path(temp_dir)
            (pilot_dir / "sumo_route_map.json").write_text(json.dumps(route_map), encoding="utf-8")
            with patch.object(bridge, "PILOT_DIR", pilot_dir):
                bridge.generate_pilot_xml({"routes": [manifest_route], "fleet": fleet})

            vehicles = ElementTree.parse(pilot_dir / "routes.rou.xml").findall("vehicle")

        self.assertEqual(
            {vehicle.get("id"): vehicle.get("depart") for vehicle in vehicles},
            {"T1-INBOUND": "0", "T1-OUTBOUND": "3600"},
        )

    def test_reset_regenerates_sumo_fleet_from_spring_manifest(self):
        manifest = {"routes": [{"routeId": "CAS_TEST"}], "fleet": [{"sumoVehicleId": "T1-01"}]}
        traci_mock = SimpleNamespace(load=Mock())
        with (
            patch.object(bridge, "fetch_manifest", return_value=manifest) as fetch,
            patch.object(bridge, "generate_pilot_xml") as generate,
            patch.object(bridge, "traci", traci_mock),
            patch.object(bridge, "latest_step", 120, create=True),
            patch.object(bridge, "applied_edge_speed", 10.0, create=True),
        ):
            ack = bridge.apply_command({"type": "traci:reset"})

        fetch.assert_called_once_with(timeout_seconds=15)
        generate.assert_called_once_with(manifest)
        traci_mock.load.assert_called_once()
        self.assertEqual(ack["status"], "APPLIED")
        self.assertIn("1 Spring-managed buses", ack["message"])


if __name__ == "__main__":
    unittest.main()
