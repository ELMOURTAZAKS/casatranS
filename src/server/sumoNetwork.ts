import type {
  LatLngPoint,
  SumoSignalState,
  TrafficScenario,
  TransitRoute,
} from '../shared/types.ts';

export const CASABLANCA_UTM29N_PROJ =
  '+proj=utm +zone=29 +ellps=WGS84 +datum=WGS84 +units=m +no_defs';

export function wgs84ToUtm29N(latDeg: number, lngDeg: number): { x: number; y: number } {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const e2 = 2 * f - f * f;
  const ep2 = e2 / (1 - e2);
  const k0 = 0.9996;
  const zoneLon0 = (-9 * Math.PI) / 180; // UTM Zone 29 (-12 to -6 deg, center -9)

  const lat = (latDeg * Math.PI) / 180;
  const lon = (lngDeg * Math.PI) / 180;

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const tanLat = Math.tan(lat);

  const N = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const T = tanLat * tanLat;
  const C = ep2 * cosLat * cosLat;
  const A = cosLat * (lon - zoneLon0);

  const M =
    a *
    ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256) * lat -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 * e2 * e2) / 1024) * Math.sin(2 * lat) +
      ((15 * e2 * e2) / 256 + (45 * e2 * e2 * e2) / 1024) * Math.sin(4 * lat) -
      ((35 * e2 * e2 * e2) / 3072) * Math.sin(6 * lat));

  const easting =
    500000 +
    k0 *
      N *
      (A +
        ((1 - T + C) * Math.pow(A, 3)) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5)) / 120);

  const northing =
    k0 *
    (M +
      N *
        tanLat *
        ((A * A) / 2 +
          ((5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4)) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6)) / 720));

  return {
    x: Number(easting.toFixed(2)),
    y: Number(northing.toFixed(2)),
  };
}

function sliceShapeBetweenDistances(
  shape: LatLngPoint[],
  startDist: number,
  endDist: number
): LatLngPoint[] {
  if (shape.length === 0) return [];
  const pts: LatLngPoint[] = [];
  for (const pt of shape) {
    const d = pt.distFromStartMeters ?? 0;
    if (d > startDist + 1 && d < endDist - 1) {
      pts.push(pt);
    }
  }
  return pts;
}

function computeUtmPolylineLength(coords: { x: number; y: number }[]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += Math.hypot(coords[i].x - coords[i - 1].x, coords[i].y - coords[i - 1].y);
  }
  return total;
}

export interface SumoJunction {
  nodeId: string;
  x: number;
  y: number;
  lat: number;
  lng: number;
  routeCount: number;
  isControlHub: boolean;
  isSignalized: boolean;
  cycleSec: number;
  greenPhaseSec: number;
  phaseOffsetSec: number;
  routeIds: string[];
}

export interface SumoEdge {
  edgeId: string;
  routeId: string;
  cleanRouteId: string;
  fromNodeId: string;
  toNodeId: string;
  fromStopIdx: number;
  toStopIdx: number;
  startDistM: number;
  endDistM: number;
  lengthM: number;
  utmLengthM: number;
  baseSpeedMps: number;
  numLanes: number;
  utmPoints: { x: number; y: number }[];
  busStopId: string;
  busStopName: string;
  stopStartPos: number;
  stopEndPos: number;
  routeProgressMid: number;
  isDowntown: boolean;
  isIncidentZone: boolean;
}

export interface SumoNetworkGraph {
  bounds: {
    minLat: number;
    maxLat: number;
    minLng: number;
    maxLng: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  };
  junctions: SumoJunction[];
  junctionMap: Record<string, SumoJunction>;
  edges: SumoEdge[];
  edgeMap: Record<string, SumoEdge>;
  edgesByRoute: Record<string, SumoEdge[]>;
}

/**
 * Compiles the canonical SUMO road graph (shared UTM Zone 29N junctions,
 * curved road edges, bus-stop bay bounds, and signalized multi-corridor hubs)
 * used simultaneously by both the built-in SUMO-Graph engine and SUMO XML export.
 */
export function compileSumoNetworkGraph(routes: TransitRoute[]): SumoNetworkGraph {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const trackCoord = (lat: number, lng: number) => {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    const utm = wgs84ToUtm29N(lat, lng);
    if (utm.x < minX) minX = utm.x;
    if (utm.x > maxX) maxX = utm.x;
    if (utm.y < minY) minY = utm.y;
    if (utm.y > maxY) maxY = utm.y;
    return utm;
  };

  const junctions: SumoJunction[] = [];
  const junctionMap: Record<string, SumoJunction> = {};

  const resolveJunction = (
    lat: number,
    lng: number,
    routeId: string,
    isControlPoint: boolean
  ): SumoJunction => {
    const utm = trackCoord(lat, lng);
    for (const j of junctions) {
      if (Math.hypot(j.x - utm.x, j.y - utm.y) <= 35) {
        if (!j.routeIds.includes(routeId)) {
          j.routeIds.push(routeId);
          j.routeCount = j.routeIds.length;
        }
        if (isControlPoint) j.isControlHub = true;
        j.isSignalized = j.routeCount >= 2 || j.isControlHub;
        return j;
      }
    }
    const idx = junctions.length;
    const cycleSec = 60 + ((idx * 7) % 24);
    const greenPhaseSec = Math.round(cycleSec * 0.62);
    const created: SumoJunction = {
      nodeId: `J_${idx}`,
      x: utm.x,
      y: utm.y,
      lat,
      lng,
      routeCount: 1,
      isControlHub: isControlPoint,
      isSignalized: isControlPoint,
      cycleSec,
      greenPhaseSec,
      phaseOffsetSec: (idx * 17) % cycleSec,
      routeIds: [routeId],
    };
    junctions.push(created);
    junctionMap[created.nodeId] = created;
    return created;
  };

  const edges: SumoEdge[] = [];
  const edgeMap: Record<string, SumoEdge> = {};
  const edgesByRoute: Record<string, SumoEdge[]> = {};

  for (const route of routes) {
    const cleanRouteId = route.routeId.replace(/[^a-zA-Z0-9_]/g, '_');
    const stopJunctions = route.stops.map((stop) =>
      resolveJunction(stop.lat, stop.lng, route.routeId, stop.isControlPoint)
    );
    const routeEdges: SumoEdge[] = [];

    for (let idx = 1; idx < route.stops.length; idx++) {
      const prevStop = route.stops[idx - 1];
      const stop = route.stops[idx];
      const prevJ = stopJunctions[idx - 1];
      const currJ = stopJunctions[idx];

      if (prevJ.nodeId === currJ.nodeId) continue;

      const edgeId = `E_${cleanRouteId}_${idx - 1}_${idx}`;
      const internalShape = sliceShapeBetweenDistances(
        route.shape,
        prevStop.distanceAlongRouteMeters,
        stop.distanceAlongRouteMeters
      );

      const utmPoints: { x: number; y: number }[] = [{ x: prevJ.x, y: prevJ.y }];
      for (const pt of internalShape) {
        const u = trackCoord(pt.lat, pt.lng);
        const last = utmPoints[utmPoints.length - 1];
        if (Math.hypot(u.x - last.x, u.y - last.y) >= 1.5) {
          utmPoints.push(u);
        }
      }
      const lastPt = utmPoints[utmPoints.length - 1];
      if (Math.hypot(currJ.x - lastPt.x, currJ.y - lastPt.y) >= 1.0) {
        utmPoints.push({ x: currJ.x, y: currJ.y });
      } else {
        utmPoints[utmPoints.length - 1] = { x: currJ.x, y: currJ.y };
      }

      const utmLengthM = Math.max(30, computeUtmPolylineLength(utmPoints));
      const baseSpeedMps = Number(Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600).toFixed(2));
      const endPos = Number(Math.max(16, utmLengthM - 3.5).toFixed(1));
      const startPos = Number(Math.max(2, endPos - 22).toFixed(1));
      const stopEndPos = Number(
        Math.min(utmLengthM - 1.5, Math.max(startPos + 12, endPos)).toFixed(1)
      );

      const startDistM = prevStop.distanceAlongRouteMeters;
      const endDistM = stop.distanceAlongRouteMeters;
      const midDist = (startDistM + endDistM) / 2;
      const routeProgressMid = midDist / Math.max(1, route.totalLengthMeters);
      const midLat = (prevStop.lat + stop.lat) / 2;
      const midLng = (prevStop.lng + stop.lng) / 2;

      // Central Casablanca downtown envelope (Maarif / Mohammed V / Casa Port / Habous)
      const isCentralCasa =
        midLat >= 33.565 && midLat <= 33.605 && midLng >= -7.648 && midLng <= -7.585;
      const isDowntown =
        isCentralCasa || (routeProgressMid >= 0.25 && routeProgressMid <= 0.78);
      const isIncidentZone = routeProgressMid >= 0.38 && routeProgressMid <= 0.58;

      const edge: SumoEdge = {
        edgeId,
        routeId: route.routeId,
        cleanRouteId,
        fromNodeId: prevJ.nodeId,
        toNodeId: currJ.nodeId,
        fromStopIdx: idx - 1,
        toStopIdx: idx,
        startDistM,
        endDistM,
        lengthM: Math.max(30, endDistM - startDistM),
        utmLengthM,
        baseSpeedMps,
        numLanes: 2,
        utmPoints,
        busStopId: `${cleanRouteId}_${stop.stopId}`,
        busStopName: stop.stopName.replace(/"/g, ''),
        stopStartPos: startPos,
        stopEndPos,
        routeProgressMid,
        isDowntown,
        isIncidentZone,
      };

      edges.push(edge);
      edgeMap[edgeId] = edge;
      routeEdges.push(edge);
    }

    edgesByRoute[route.routeId] = routeEdges;
  }

  if (!Number.isFinite(minX)) {
    minX = 620000;
    maxX = 630000;
    minY = 3710000;
    maxY = 3720000;
    minLat = 33.5;
    maxLat = 33.7;
    minLng = -7.7;
    maxLng = -7.4;
  }

  return {
    bounds: { minLat, maxLat, minLng, maxLng, minX, maxX, minY, maxY },
    junctions,
    junctionMap,
    edges,
    edgeMap,
    edgesByRoute,
  };
}

export function resolveEdgeForDistance(
  graph: SumoNetworkGraph,
  routeId: string,
  distanceAlongRouteMeters: number
): SumoEdge | null {
  const routeEdges = graph.edgesByRoute[routeId];
  if (!routeEdges || routeEdges.length === 0) return null;
  for (const edge of routeEdges) {
    if (distanceAlongRouteMeters <= edge.endDistM + 1) {
      return edge;
    }
  }
  return routeEdges[routeEdges.length - 1];
}

export function getJunctionSignalState(
  junction: SumoJunction | undefined,
  simTimeSec: number,
  corridorSeed: number
): SumoSignalState {
  if (!junction || !junction.isSignalized) return 'FREE';
  const phaseShift = (corridorSeed % 2) * Math.round(junction.cycleSec * 0.45);
  const tInCycle =
    (((simTimeSec + junction.phaseOffsetSec + phaseShift) % junction.cycleSec) +
      junction.cycleSec) %
    junction.cycleSec;
  return tInCycle < junction.greenPhaseSec ? 'GREEN' : 'RED_WAIT';
}

export function computeScenarioEdgeSpeedMps(
  edge: SumoEdge,
  scenario: TrafficScenario,
  trafficIntensity: number,
  demandScale: number,
  simTimeSec: number
): { maxSpeedMps: number; congestionIndex: number } {
  const p = edge.routeProgressMid;
  let congestion =
    1 +
    0.3 * demandScale * trafficIntensity * Math.exp(-Math.pow((p - 0.52) / 0.25, 2)) +
    0.09 * trafficIntensity * Math.sin(simTimeSec * 0.014 + p * 6);

  if (scenario === 'DOWNTOWN_GRIDLOCK' && edge.isDowntown) {
    congestion *= 1.5;
  } else if (scenario === 'RAIN_SLOWDOWN') {
    congestion *= 1.28;
  } else if (scenario === 'CORRIDOR_INCIDENT' && edge.isIncidentZone) {
    congestion += 1.45 * trafficIntensity;
  } else if (scenario === 'HUB_EVENT_SURGE' && p >= 0.35 && p <= 0.65) {
    congestion *= 1.18;
  }

  const clampedCongestion = Number(Math.max(0.85, Math.min(3.3, congestion)).toFixed(2));
  const maxSpeedMps = Number(
    Math.max(1.6, edge.baseSpeedMps / clampedCongestion).toFixed(2)
  );
  return { maxSpeedMps, congestionIndex: clampedCongestion };
}
