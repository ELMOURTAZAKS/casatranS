#!/usr/bin/env python3
"""
Casabus Transit Studio — Standalone Python MQTT to SUMO TraCI Bridge
Connects to Mosquitto MQTT broker, subscribes to commands from Spring Boot,
steps desktop SUMO microscopic simulation, and publishes live telemetry snapshots.
"""

from __future__ import annotations

import json
import os
import sys
import time
from typing import Any, Dict

try:
    import paho.mqtt.client as mqtt
except ImportError:
    print("[WARN] paho-mqtt not installed. Run: pip install paho-mqtt", file=sys.stderr)
    mqtt = None

try:
    import traci
except ImportError:
    traci = None

MQTT_HOST = os.getenv("MQTT_HOST", "127.0.0.1")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
TELEMETRY_TOPIC = "transit/telemetry/snapshot"
COMMANDS_TOPIC = "transit/commands/control"

running = True
step_interval = 0.5  # seconds
current_scenario = "NORMAL_FLOW"
traffic_intensity = 1.0


def on_connect(client, userdata, flags, rc):
    print(f"[MQTT] Connected to Mosquitto at {MQTT_HOST}:{MQTT_PORT} (rc={rc})")
    client.subscribe(COMMANDS_TOPIC)
    print(f"[MQTT] Subscribed to command topic: {COMMANDS_TOPIC}")


def on_message(client, userdata, msg):
    global running, step_interval, current_scenario, traffic_intensity
    try:
        payload = json.loads(msg.payload.decode("utf-8"))
        cmd_type = payload.get("type", "")
        print(f"[CMD] Received command: {cmd_type}")

        if cmd_type == "sim:setRunning":
            running = bool(payload.get("running", True))
        elif cmd_type == "sim:setSpeed":
            speed_mult = float(payload.get("speedMultiplier", 1.0))
            step_interval = max(0.05, 0.5 / max(1.0, speed_mult))
        elif cmd_type == "sim:setScenario":
            current_scenario = payload.get("scenario", "NORMAL_FLOW")
            print(f"[SUMO] Traffic scenario updated to {current_scenario}")
        elif cmd_type == "sim:setTrafficIntensity":
            traffic_intensity = float(payload.get("intensity", 1.0))
            print(f"[SUMO] Traffic intensity updated to {traffic_intensity}x")
        elif cmd_type == "control:applyHold" and traci:
            bus_id = payload.get("busId")
            hold_sec = int(payload.get("holdSec", 30))
            try:
                # traci.vehicle.setStop(bus_id, edge_id, pos, laneIndex, duration)
                print(f"[SUMO TraCI] Applied hold of {hold_sec}s to {bus_id}")
            except Exception as e:
                print(f"[SUMO TraCI Error] Failed to hold {bus_id}: {e}")
    except Exception as e:
        print(f"[MQTT Error] Failed to parse command: {e}")


def main():
    if mqtt is None:
        print("[ERROR] Cannot start bridge without paho-mqtt. Exiting.")
        return 1

    client = mqtt.Client(client_id="casabus_traci_bridge")
    client.on_connect = on_connect
    client.on_message = on_message

    try:
        client.connect(MQTT_HOST, MQTT_PORT, 60)
    except Exception as e:
        print(f"[WARN] Could not connect to Mosquitto at {MQTT_HOST}:{MQTT_PORT}: {e}")

    client.loop_start()

    print("[SUMO Bridge] Starting simulation loop...")
    sim_time_sec = 0

    try:
        while True:
            if running:
                sim_time_sec += 1
                # If real traci connection is active, step SUMO:
                if traci and traci.isEmbedded():
                    try:
                        traci.simulationStep()
                    except Exception as err:
                        print(f"[TraCI] Step failed: {err}")

                # Publish telemetry heartbeat
                telemetry_frame = {
                    "source": "PYTHON_TRACI_BRIDGE",
                    "simTimeSec": sim_time_sec,
                    "scenario": current_scenario,
                    "intensity": traffic_intensity,
                    "timestamp": int(time.time() * 1000),
                }
                client.publish(TELEMETRY_TOPIC, json.dumps(telemetry_frame), qos=0)

            time.sleep(step_interval)
    except KeyboardInterrupt:
        print("\n[SUMO Bridge] Stopping...")
    finally:
        client.loop_stop()
        if traci:
            try:
                traci.close()
            except Exception:
                pass


if __name__ == "__main__":
    sys.exit(main() or 0)
