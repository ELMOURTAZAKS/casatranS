#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
from pathlib import Path


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--osm", default="sumo/casablanca/morocco-latest.osm.pbf")
    parser.add_argument("--gtfs", default="mdb-GTFS.zip")
    parser.add_argument("--date", default="20260515")
    parser.add_argument("--max-routes", type=int, default=20)
    parser.add_argument("--route-ids", help="Optional comma-separated GTFS route IDs")
    parser.add_argument("--out", default="artifacts/sumo")
    args = parser.parse_args()
    if args.max_routes < 1:
        parser.error("--max-routes must be greater than zero")

    osm = Path(args.osm).resolve()
    gtfs = Path(args.gtfs).resolve()
    script = Path("scripts/build_casablanca_sumo.py").resolve()
    builder = Path("docker/sumo-network-builder.Dockerfile").resolve()
    for path in (osm, gtfs, script, builder):
        if not path.exists():
            raise FileNotFoundError(path)

    inputs = {
        "osm_sha256": sha256(osm),
        "gtfs_sha256": sha256(gtfs),
        "build_script_sha256": sha256(script),
        "builder_sha256": sha256(builder),
        "date": args.date,
        "outbound_direction_id": "1",
        "inbound_direction_id": "0",
        "max_routes": args.max_routes,
        "route_ids": args.route_ids,
    }
    serialized = json.dumps(inputs, sort_keys=True).encode("utf-8")
    key = hashlib.sha256(serialized).hexdigest()
    artifact_dir = (Path(args.out).resolve() / key)
    artifact_dir.mkdir(parents=True, exist_ok=True)
    marker = artifact_dir / "validation-report.json"
    if marker.exists():
        print(f"Reusing SUMO artifacts: {artifact_dir}")
        return 0

    subprocess.run(
        ["docker", "build", "-f", str(builder), "-t", "casatranstudio-sumo-builder:latest", "."],
        check=True,
    )
    build_command = [
        "docker", "run", "--rm",
        "-v", f"{osm}:/input/osm.pbf:ro",
        "-v", f"{gtfs}:/input/gtfs.zip:ro",
        "-v", f"{artifact_dir}:/output",
        "casatranstudio-sumo-builder:latest",
        "--osm", "/input/osm.pbf",
        "--gtfs", "/input/gtfs.zip",
        "--date", args.date,
        "--catalogue",
        "--max-routes", str(args.max_routes),
        "--out", "/output",
    ]
    if args.route_ids:
        build_command.extend(["--route-ids", args.route_ids])
    subprocess.run(build_command, check=True)
    catalogue_path = artifact_dir / "sumo_route_catalogue.json"
    if not catalogue_path.exists():
        raise FileNotFoundError(f"SUMO builder did not produce {catalogue_path}")
    catalogue = json.loads(catalogue_path.read_text(encoding="utf-8"))
    mapped_routes = catalogue.get("routes", [])
    failures = catalogue.get("failures", [])
    if not isinstance(mapped_routes, list) or not mapped_routes:
        raise RuntimeError("SUMO builder produced no mapped routes")
    if len(mapped_routes) > args.max_routes:
        raise RuntimeError(
            f"SUMO builder returned {len(mapped_routes)} routes; limit is {args.max_routes}"
        )
    if len(mapped_routes) < args.max_routes:
        raise RuntimeError(
            f"Only {len(mapped_routes)} of {args.max_routes} requested routes mapped; "
            f"inspect {catalogue_path} ({len(failures)} mapping failures)"
        )
    (artifact_dir / "inputs.json").write_text(json.dumps(inputs, indent=2) + "\n", encoding="utf-8")
    marker.write_text(json.dumps({
        "key": key,
        "status": "VALIDATED",
        "network": "casablanca.net.xml",
        "route_count": len(mapped_routes),
        "mapping_failure_count": len(failures),
    }, indent=2) + "\n", encoding="utf-8")
    print(f"Built SUMO artifacts: {artifact_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
