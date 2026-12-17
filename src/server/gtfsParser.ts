import JSZip from 'jszip';
import type { TransitRoute, TransitStop } from '../shared/types.ts';
import {
  enrichShapeDistances,
  projectStopsSequentiallyOntoShape,
  snapStopsToOsrmRoad,
} from './gtfsData.ts';

function parseCsvRows(csvText: string): Record<string, string>[] {
  const cleaned = csvText.replace(/^\uFEFF/, '');
  const lines: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === '"') {
      if (inQuotes && cleaned[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && cleaned[i + 1] === '\n') i++;
      if (current.trim().length > 0) lines.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) lines.push(current);
  if (lines.length < 2) return [];

  const splitRow = (row: string): string[] => {
    const cols: string[] = [];
    let field = '';
    let q = false;
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch === '"') {
        if (q && row[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          q = !q;
        }
      } else if (ch === ',' && !q) {
        cols.push(field.trim());
        field = '';
      } else {
        field += ch;
      }
    }
    cols.push(field.trim());
    return cols;
  };

  const headers = splitRow(lines[0]).map((h) => h.trim());
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const values = splitRow(lines[i]);
    const record: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      record[headers[c]] = values[c] ?? '';
    }
    rows.push(record);
  }
  return rows;
}

const ROUTE_PALETTE = [
  '#1A73E8',
  '#0D9488',
  '#D97706',
  '#7C3AED',
  '#0284C7',
  '#DC2626',
  '#16A34A',
  '#9333EA',
];

function parseTimeSec(hhmmss: string): number | null {
  const parts = hhmmss.split(':').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

export async function parseGtfsFiles(
  files: Record<string, Buffer | string>,
  maxRoutes = 20
): Promise<{ routes: TransitRoute[]; warnings: string[]; totalRoutesInFeed: number }> {
  const textFiles: Record<string, string> = {};

  for (const [rawName, content] of Object.entries(files)) {
    const lower = rawName.toLowerCase();
    if (lower.endsWith('.zip')) {
      const buf = typeof content === 'string' ? Buffer.from(content, 'base64') : content;
      const zip = await JSZip.loadAsync(buf);
      for (const entryName of Object.keys(zip.files)) {
        const entry = zip.files[entryName];
        if (!entry.dir && entryName.toLowerCase().endsWith('.txt')) {
          const base = entryName.split('/').pop()!.toLowerCase();
          textFiles[base] = await entry.async('string');
        }
      }
    } else {
      const base = rawName.split('/').pop()!.toLowerCase();
      textFiles[base] = typeof content === 'string' ? content : content.toString('utf-8');
    }
  }

  const warnings: string[] = [];
  if (!textFiles['routes.txt'] || !textFiles['stops.txt']) {
    throw new Error('GTFS feed must contain at least routes.txt and stops.txt.');
  }

  const routeRows = parseCsvRows(textFiles['routes.txt']);
  const stopRows = parseCsvRows(textFiles['stops.txt']);
  const tripRows = textFiles['trips.txt'] ? parseCsvRows(textFiles['trips.txt']) : [];
  const stopTimeRows = textFiles['stop_times.txt'] ? parseCsvRows(textFiles['stop_times.txt']) : [];
  const shapeRows = textFiles['shapes.txt'] ? parseCsvRows(textFiles['shapes.txt']) : [];

  const stopLookup: Record<string, { stopId: string; stopName: string; lat: number; lng: number }> = {};
  for (const row of stopRows) {
    const lat = Number(row.stop_lat);
    const lng = Number(row.stop_lon);
    if (!row.stop_id || Number.isNaN(lat) || Number.isNaN(lng)) continue;
    stopLookup[row.stop_id] = {
      stopId: row.stop_id,
      stopName: row.stop_name || row.stop_id,
      lat,
      lng,
    };
  }

  // Group shapes by shape_id
  const shapePointsById: Record<string, { seq: number; lat: number; lng: number }[]> = {};
  for (const row of shapeRows) {
    const lat = Number(row.shape_pt_lat);
    const lng = Number(row.shape_pt_lon);
    const seq = Number(row.shape_pt_sequence || 0);
    if (!row.shape_id || Number.isNaN(lat) || Number.isNaN(lng)) continue;
    if (!shapePointsById[row.shape_id]) shapePointsById[row.shape_id] = [];
    shapePointsById[row.shape_id].push({ seq, lat, lng });
  }
  for (const id of Object.keys(shapePointsById)) {
    shapePointsById[id].sort((a, b) => a.seq - b.seq);
  }

  // Group trips by route_id
  const tripsByRoute: Record<string, Record<string, string>[]> = {};
  for (const row of tripRows) {
    if (!row.route_id || !row.trip_id) continue;
    if (!tripsByRoute[row.route_id]) tripsByRoute[row.route_id] = [];
    tripsByRoute[row.route_id].push(row);
  }

  // Group stop_times by trip_id
  const stopTimesByTrip: Record<
    string,
    {
      stopId: string;
      seq: number;
      arrivalSec: number | null;
      departureSec: number | null;
      depSec: number | null;
    }[]
  > = {};
  for (const row of stopTimeRows) {
    if (!row.trip_id || !row.stop_id) continue;
    if (!stopTimesByTrip[row.trip_id]) stopTimesByTrip[row.trip_id] = [];
    const arrivalSec = parseTimeSec(row.arrival_time || row.departure_time || '');
    const departureSec = parseTimeSec(row.departure_time || row.arrival_time || '');
    stopTimesByTrip[row.trip_id].push({
      stopId: row.stop_id,
      seq: Number(row.stop_sequence || 0),
      arrivalSec,
      departureSec,
      depSec: departureSec,
    });
  }
  for (const id of Object.keys(stopTimesByTrip)) {
    stopTimesByTrip[id].sort((a, b) => a.seq - b.seq);
  }

  const parsedRoutes: TransitRoute[] = [];
  const totalRoutesInFeed = routeRows.length;

  for (let rIdx = 0; rIdx < routeRows.length && parsedRoutes.length < maxRoutes; rIdx++) {
    const r = routeRows[rIdx];
    const routeTrips = tripsByRoute[r.route_id] ?? [];
    // Pick representative trip with most stops
    let bestTrip = routeTrips[0];
    let bestStopList: {
      stopId: string;
      seq: number;
      arrivalSec: number | null;
      departureSec: number | null;
      depSec: number | null;
    }[] = [];

    for (const t of routeTrips.slice(0, 40)) {
      const list = stopTimesByTrip[t.trip_id] ?? [];
      if (list.length > bestStopList.length) {
        bestStopList = list;
        bestTrip = t;
      }
    }

    const validStopEntries = bestStopList
      .map((stopTime) => ({ stop: stopLookup[stopTime.stopId], stopTime }))
      .filter(
        (entry): entry is typeof entry & { stop: NonNullable<typeof entry.stop> } =>
          Boolean(entry.stop)
      );
    const validStops = validStopEntries.map((entry) => entry.stop);

    if (validStops.length < 2) {
      continue;
    }

    // Estimate scheduled headway from trip start times
    const startTimes = routeTrips
      .map((t) => stopTimesByTrip[t.trip_id]?.[0]?.depSec)
      .filter((sec): sec is number => sec !== null && sec !== undefined)
      .sort((a, b) => a - b);

    let scheduledHeadwaySec = 480;
    if (startTimes.length >= 2) {
      const diffs: number[] = [];
      for (let i = 1; i < startTimes.length; i++) {
        const d = startTimes[i] - startTimes[i - 1];
        if (d >= 120 && d <= 2400) diffs.push(d);
      }
      if (diffs.length > 0) {
        scheduledHeadwaySec = Math.round(diffs.reduce((s, v) => s + v, 0) / diffs.length);
      }
    }

    let rawShapePoints: { lat: number; lng: number }[];
    if (bestTrip?.shape_id && shapePointsById[bestTrip.shape_id]?.length >= 2) {
      rawShapePoints = shapePointsById[bestTrip.shape_id].map((p) => ({
        lat: p.lat,
        lng: p.lng,
      }));
    } else {
      const snappedRoad = await snapStopsToOsrmRoad(validStops);
      rawShapePoints =
        snappedRoad && snappedRoad.length >= 2
          ? snappedRoad
          : validStops.map((s) => ({ lat: s.lat, lng: s.lng }));
    }

    const { shape, totalLengthMeters } = enrichShapeDistances(rawShapePoints);
    if (totalLengthMeters < 200) continue;

    const baseSpeedKmh = totalLengthMeters > 15000 ? 28 : 21;
    const baseSpeedMps = Number(((baseSpeedKmh * 1000) / 3600).toFixed(2));
    const projectedDists = projectStopsSequentiallyOntoShape(shape, validStops);

    const stops: TransitStop[] = validStopEntries.map(({ stop: s, stopTime }, idx) => {
      const rate = Number((1.1 + ((idx * 7) % 10) * 0.12).toFixed(2));
      return {
        stopId: s.stopId,
        stopName: s.stopName,
        lat: s.lat,
        lng: s.lng,
        sequence: idx + 1,
        distanceAlongRouteMeters: projectedDists[idx] ?? 0,
        scheduledArrivalTimeSec: stopTime.arrivalSec,
        scheduledDepartureTimeSec: stopTime.departureSec,
        isControlPoint:
          idx === 0 ||
          idx === validStops.length - 1 ||
          idx % Math.max(2, Math.floor(validStops.length / 4)) === 0,
        arrivalRatePaxPerMin: rate,
        waitingPassengers: 3 + (idx % 5),
        lastDepartureSimTimeSec: 0,
        qFactor: Number(Math.min(0.18, 0.04 + rate * 0.032).toFixed(3)),
        avgDwellSec: Math.round(6 + rate * 5.2),
        expectedWaitSec: Math.round(scheduledHeadwaySec / 2),
        maxWaitSec: scheduledHeadwaySec,
        recentHeadways: [],
      };
    });

    const routeColor =
      r.route_color && /^[0-9A-Fa-f]{6}$/.test(r.route_color)
        ? `#${r.route_color}`
        : ROUTE_PALETTE[parsedRoutes.length % ROUTE_PALETTE.length];

    parsedRoutes.push({
      routeId: r.route_id,
      shortName: r.route_short_name || r.route_id,
      longName: r.route_long_name || `Route ${r.route_short_name || r.route_id}`,
      color: routeColor,
      textColor: '#FFFFFF',
      scheduledHeadwaySec,
      totalLengthMeters,
      baseSpeedKmh,
      stops,
      shape,
      linkSpeedsMps: stops.slice(0, -1).map(() => baseSpeedMps),
    });
  }

  if (parsedRoutes.length === 0) {
    throw new Error(
      'No complete routes (with trips, stop_times, and valid stop coordinates) could be built from this GTFS feed.'
    );
  }

  if (totalRoutesInFeed > maxRoutes) {
    warnings.push(
      `Loaded top ${parsedRoutes.length} routes out of ${totalRoutesInFeed} in GTFS feed to keep real-time simulation crisp.`
    );
  }

  return { routes: parsedRoutes, warnings, totalRoutesInFeed };
}

export function exportRoutesToGtfsTextBundle(routes: TransitRoute[]): Record<string, string> {
  const routesLines = [
    'route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color',
  ];
  const stopsMap: Record<string, TransitStop> = {};
  const tripsLines = ['route_id,service_id,trip_id,direction_id,shape_id'];
  const stopTimesLines = ['trip_id,arrival_time,departure_time,stop_id,stop_sequence'];
  const shapesLines = ['shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence'];

  const formatTime = (sec: number) => {
    const h = Math.floor(sec / 3600)
      .toString()
      .padStart(2, '0');
    const m = Math.floor((sec % 3600) / 60)
      .toString()
      .padStart(2, '0');
    const s = Math.floor(sec % 60)
      .toString()
      .padStart(2, '0');
    return `${h}:${m}:${s}`;
  };

  for (const r of routes) {
    const hex = r.color.replace('#', '');
    routesLines.push(
      `${r.routeId},CASABUS,"${r.shortName}","${r.longName}",3,${hex},FFFFFF`
    );
    const shapeId = `SHP_${r.routeId}`;
    r.shape.forEach((pt, idx) => {
      shapesLines.push(`${shapeId},${pt.lat.toFixed(6)},${pt.lng.toFixed(6)},${idx + 1}`);
    });
    for (const stop of r.stops) {
      stopsMap[stop.stopId] = stop;
    }
    const tripId = `TRIP_${r.routeId}_01`;
    tripsLines.push(`${r.routeId},WEEKDAY,${tripId},0,${shapeId}`);
    const baseStart = 7 * 3600;
    const speedMps = (r.baseSpeedKmh * 1000) / 3600;
    r.stops.forEach((stop, idx) => {
      const t = formatTime(baseStart + stop.distanceAlongRouteMeters / speedMps + idx * 18);
      stopTimesLines.push(`${tripId},${t},${t},${stop.stopId},${stop.sequence}`);
    });
  }

  const stopsLines = ['stop_id,stop_name,stop_lat,stop_lon'];
  for (const s of Object.values(stopsMap)) {
    stopsLines.push(`${s.stopId},"${s.stopName}",${s.lat.toFixed(6)},${s.lng.toFixed(6)}`);
  }

  return {
    'routes.txt': routesLines.join('\n'),
    'stops.txt': stopsLines.join('\n'),
    'trips.txt': tripsLines.join('\n'),
    'stop_times.txt': stopTimesLines.join('\n'),
    'shapes.txt': shapesLines.join('\n'),
  };
}
