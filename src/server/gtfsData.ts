import type { LatLngPoint, TransitRoute, TransitStop } from '../shared/types.ts';

export function haversineDistanceMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function computeBearingDegrees(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function enrichShapeDistances(rawShape: { lat: number; lng: number }[]): {
  shape: LatLngPoint[];
  totalLengthMeters: number;
} {
  if (rawShape.length === 0) {
    return { shape: [], totalLengthMeters: 0 };
  }
  const shape: LatLngPoint[] = [{ ...rawShape[0], distFromStartMeters: 0 }];
  let cumulative = 0;
  for (let i = 1; i < rawShape.length; i++) {
    cumulative += haversineDistanceMeters(rawShape[i - 1], rawShape[i]);
    shape.push({ ...rawShape[i], distFromStartMeters: cumulative });
  }
  return { shape, totalLengthMeters: cumulative };
}

export function positionAlongShape(
  shape: LatLngPoint[],
  distanceMeters: number
): { lat: number; lng: number; bearing: number } {
  if (shape.length === 0) {
    return { lat: 33.5731, lng: -7.5898, bearing: 0 };
  }
  if (shape.length === 1) {
    return { lat: shape[0].lat, lng: shape[0].lng, bearing: 0 };
  }
  const maxDist = shape[shape.length - 1].distFromStartMeters ?? 0;
  const clamped = Math.max(0, Math.min(distanceMeters, maxDist));

  for (let i = 1; i < shape.length; i++) {
    const prev = shape[i - 1];
    const curr = shape[i];
    const prevD = prev.distFromStartMeters ?? 0;
    const currD = curr.distFromStartMeters ?? 0;
    if (clamped <= currD || i === shape.length - 1) {
      const span = Math.max(0.001, currD - prevD);
      const t = Math.max(0, Math.min(1, (clamped - prevD) / span));
      return {
        lat: prev.lat + (curr.lat - prev.lat) * t,
        lng: prev.lng + (curr.lng - prev.lng) * t,
        bearing: computeBearingDegrees(prev, curr),
      };
    }
  }
  const last = shape[shape.length - 1];
  const prev = shape[shape.length - 2];
  return {
    lat: last.lat,
    lng: last.lng,
    bearing: computeBearingDegrees(prev, last),
  };
}

export function projectStopOntoShape(
  shape: LatLngPoint[],
  stop: { lat: number; lng: number }
): number {
  if (shape.length < 2) return 0;
  let bestDistToLine = Infinity;
  let bestRouteDist = 0;

  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1];
    const b = shape[i];
    const abLat = b.lat - a.lat;
    const abLng = b.lng - a.lng;
    const lenSq = abLat * abLat + abLng * abLng;
    const t =
      lenSq > 1e-12
        ? Math.max(
            0,
            Math.min(
              1,
              ((stop.lat - a.lat) * abLat + (stop.lng - a.lng) * abLng) / lenSq
            )
          )
        : 0;
    const proj = { lat: a.lat + t * abLat, lng: a.lng + t * abLng };
    const d = haversineDistanceMeters(stop, proj);
    if (d < bestDistToLine) {
      bestDistToLine = d;
      const aDist = a.distFromStartMeters ?? 0;
      const bDist = b.distFromStartMeters ?? 0;
      bestRouteDist = aDist + t * (bDist - aDist);
    }
  }
  return bestRouteDist;
}

export function projectGeoOntoShape(
  shape: LatLngPoint[],
  pt: { lat: number; lng: number }
): {
  distanceAlongRouteMeters: number;
  lateralErrorMeters: number;
  lat: number;
  lng: number;
  bearing: number;
} {
  if (shape.length < 2) {
    return {
      distanceAlongRouteMeters: 0,
      lateralErrorMeters: 0,
      lat: shape[0]?.lat ?? pt.lat,
      lng: shape[0]?.lng ?? pt.lng,
      bearing: 0,
    };
  }

  let bestDistToLine = Infinity;
  let bestRouteDist = 0;
  let bestLat = shape[0].lat;
  let bestLng = shape[0].lng;
  let bestBearing = computeBearingDegrees(shape[0], shape[1]);

  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1];
    const b = shape[i];
    const abLat = b.lat - a.lat;
    const abLng = b.lng - a.lng;
    const lenSq = abLat * abLat + abLng * abLng;
    const t =
      lenSq > 1e-12
        ? Math.max(
            0,
            Math.min(
              1,
              ((pt.lat - a.lat) * abLat + (pt.lng - a.lng) * abLng) / lenSq
            )
          )
        : 0;
    const proj = { lat: a.lat + t * abLat, lng: a.lng + t * abLng };
    const d = haversineDistanceMeters(pt, proj);
    if (d < bestDistToLine) {
      bestDistToLine = d;
      const aDist = a.distFromStartMeters ?? 0;
      const bDist = b.distFromStartMeters ?? 0;
      bestRouteDist = aDist + t * (bDist - aDist);
      bestLat = proj.lat;
      bestLng = proj.lng;
      bestBearing = computeBearingDegrees(a, b);
    }
  }

  return {
    distanceAlongRouteMeters: bestRouteDist,
    lateralErrorMeters: bestDistToLine,
    lat: bestLat,
    lng: bestLng,
    bearing: bestBearing,
  };
}

export function projectGeoOntoShapeNearDistance(
  shape: LatLngPoint[],
  pt: { lat: number; lng: number },
  hintDistanceMeters: number,
  windowMeters = 1400
): {
  distanceAlongRouteMeters: number;
  lateralErrorMeters: number;
  lat: number;
  lng: number;
  bearing: number;
} {
  if (shape.length < 2) {
    return projectGeoOntoShape(shape, pt);
  }

  let bestDistToLine = Infinity;
  let bestRouteDist = hintDistanceMeters;
  let bestLat = pt.lat;
  let bestLng = pt.lng;
  let bestBearing = 0;

  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1];
    const b = shape[i];
    const aDist = a.distFromStartMeters ?? 0;
    const bDist = b.distFromStartMeters ?? 0;
    if (bDist < hintDistanceMeters - 250 || aDist > hintDistanceMeters + windowMeters) {
      continue;
    }

    const abLat = b.lat - a.lat;
    const abLng = b.lng - a.lng;
    const lenSq = abLat * abLat + abLng * abLng;
    const t =
      lenSq > 1e-12
        ? Math.max(
            0,
            Math.min(
              1,
              ((pt.lat - a.lat) * abLat + (pt.lng - a.lng) * abLng) / lenSq
            )
          )
        : 0;
    const proj = { lat: a.lat + t * abLat, lng: a.lng + t * abLng };
    const d = haversineDistanceMeters(pt, proj);
    if (d < bestDistToLine) {
      bestDistToLine = d;
      bestRouteDist = aDist + t * (bDist - aDist);
      bestLat = proj.lat;
      bestLng = proj.lng;
      bestBearing = computeBearingDegrees(a, b);
    }
  }

  if (!Number.isFinite(bestDistToLine)) {
    return projectGeoOntoShape(shape, pt);
  }

  return {
    distanceAlongRouteMeters: bestRouteDist,
    lateralErrorMeters: bestDistToLine,
    lat: bestLat,
    lng: bestLng,
    bearing: bestBearing,
  };
}

export function projectStopsSequentiallyOntoShape(
  shape: LatLngPoint[],
  stops: { lat: number; lng: number }[]
): number[] {
  if (shape.length < 2) return stops.map(() => 0);
  const results: number[] = [];
  let minAllowedDist = 0;

  for (let sIdx = 0; sIdx < stops.length; sIdx++) {
    const stop = stops[sIdx];
    let bestDistToLine = Infinity;
    let bestRouteDist = minAllowedDist;

    for (let i = 1; i < shape.length; i++) {
      const a = shape[i - 1];
      const b = shape[i];
      const bDist = b.distFromStartMeters ?? 0;
      if (bDist < minAllowedDist - 15) continue;

      const abLat = b.lat - a.lat;
      const abLng = b.lng - a.lng;
      const lenSq = abLat * abLat + abLng * abLng;
      const t =
        lenSq > 1e-12
          ? Math.max(
              0,
              Math.min(
                1,
                ((stop.lat - a.lat) * abLat + (stop.lng - a.lng) * abLng) / lenSq
              )
            )
          : 0;
      const proj = { lat: a.lat + t * abLat, lng: a.lng + t * abLng };
      const aDist = a.distFromStartMeters ?? 0;
      const candDist = aDist + t * (bDist - aDist);
      if (candDist < minAllowedDist - 5) continue;

      const d = haversineDistanceMeters(stop, proj);
      if (d < bestDistToLine) {
        bestDistToLine = d;
        bestRouteDist = Math.max(minAllowedDist, candDist);
      }
    }

    if (!Number.isFinite(bestDistToLine)) {
      bestRouteDist = Math.max(minAllowedDist, projectStopOntoShape(shape, stop));
    }
    results.push(bestRouteDist);
    minAllowedDist = bestRouteDist;
  }

  return results;
}

function simplifyCurvatureMeters(
  pts: { lat: number; lng: number }[],
  epsilonMeters: number
): { lat: number; lng: number }[] {
  if (pts.length <= 2) return pts;
  const refLat = pts[0].lat;
  const kx = 111320 * Math.cos((refLat * Math.PI) / 180);
  const ky = 110540;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const ax = a.lng * kx;
  const ay = a.lat * ky;
  const bx = b.lng * kx;
  const by = b.lat * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;

  let maxDist = 0;
  let maxIdx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const px = pts[i].lng * kx;
    const py = pts[i].lat * ky;
    let d: number;
    if (len2 < 1e-6) {
      d = Math.hypot(px - ax, py - ay);
    } else {
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    }
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }

  if (maxDist > epsilonMeters) {
    const left = simplifyCurvatureMeters(pts.slice(0, maxIdx + 1), epsilonMeters);
    const right = simplifyCurvatureMeters(pts.slice(maxIdx), epsilonMeters);
    return [...left.slice(0, -1), ...right];
  }
  return [a, b];
}

export async function snapStopsToOsrmRoad(
  stops: { lat: number; lng: number }[]
): Promise<{ lat: number; lng: number }[] | null> {
  if (stops.length < 2) return null;
  try {
    // OSRM public endpoint supports up to ~25 waypoints reliably
    const sampled =
      stops.length <= 24
        ? stops
        : stops.filter((_, i) => i === 0 || i === stops.length - 1 || i % Math.ceil(stops.length / 22) === 0);
    const coordStr = sampled.map((s) => `${s.lng},${s.lat}`).join(';');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&continue_straight=true`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      code?: string;
      routes?: { geometry?: { coordinates?: [number, number][] } }[];
    };
    const coords = data.routes?.[0]?.geometry?.coordinates;
    if (data.code !== 'Ok' || !coords || coords.length < 2) return null;
    const rawPts = coords.map(([lng, lat]) => ({ lat, lng }));
    let eps = 3.0;
    let out = simplifyCurvatureMeters(rawPts, eps);
    while (out.length > 420 && eps < 12) {
      eps += 1.5;
      out = simplifyCurvatureMeters(rawPts, eps);
    }
    return out;
  } catch {
    return null;
  }
}

import { CASABLANCA_RAW_ROUTES } from './casablancaRoadRoutes.ts';

export function buildPreloadedCasablancaRoutes(): TransitRoute[] {
  return CASABLANCA_RAW_ROUTES.map((raw) => {
    const { shape, totalLengthMeters } = enrichShapeDistances(raw.waypoints);
    const baseSpeedMps = Number(((raw.baseSpeedKmh * 1000) / 3600).toFixed(2));
    const projectedDists = projectStopsSequentiallyOntoShape(shape, raw.stops);

    const stops: TransitStop[] = raw.stops.map((s, idx) => {
      const qFactor = Number(Math.min(0.18, 0.04 + s.rate * 0.032).toFixed(3));
      const avgDwellSec = Math.round(6 + s.rate * 5.2);
      const dist = projectedDists[idx] ?? 0;
      const snappedPos = positionAlongShape(shape, dist);
      return {
        stopId: s.id,
        stopName: s.name,
        lat: Number(snappedPos.lat.toFixed(6)),
        lng: Number(snappedPos.lng.toFixed(6)),
        sequence: idx + 1,
        distanceAlongRouteMeters: dist,
        isControlPoint: Boolean(s.isControlPoint),
        arrivalRatePaxPerMin: s.rate,
        waitingPassengers: Math.round(s.rate * 2.5),
        lastDepartureSimTimeSec: 0,
        qFactor,
        avgDwellSec,
        expectedWaitSec: Math.round(raw.scheduledHeadwaySec / 2),
        maxWaitSec: raw.scheduledHeadwaySec,
        recentHeadways: [],
      };
    });

    const linkSpeedsMps = stops.slice(0, -1).map((_, idx) => {
      const congestionDip =
        idx >= Math.floor(stops.length * 0.35) && idx <= Math.ceil(stops.length * 0.65)
          ? 0.86
          : 1.0;
      return Number((baseSpeedMps * congestionDip).toFixed(2));
    });

    const inboundShape = enrichShapeDistances(
      [...shape].reverse().map((point) => ({ lat: point.lat, lng: point.lng }))
    ).shape;

    return {
      routeId: raw.routeId,
      shortName: raw.shortName,
      longName: raw.longName,
      color: raw.color,
      textColor: '#FFFFFF',
      scheduledHeadwaySec: raw.scheduledHeadwaySec,
      totalLengthMeters,
      baseSpeedKmh: raw.baseSpeedKmh,
      stops,
      shape,
      outboundShape: shape,
      inboundShape,
      outboundGeometryAuthority: 'PRELOADED_UNVERIFIED',
      inboundGeometryAuthority: 'PRELOADED_UNVERIFIED',
      stopsGeometryAuthority: 'PRELOADED_UNVERIFIED',
      linkSpeedsMps,
    };
  });
}

