import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  AdvancedMarkerAnchorPoint,
  APILoadingStatus,
  CollisionBehavior,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { Crosshair } from 'lucide-react';
import { MapUnavailableState } from './MapUnavailableState';
import type { SimulatedBus, TransitRoute, TransitStop } from '../shared/types';

interface CasablancaMapProps {
  routes: TransitRoute[];
  buses: SimulatedBus[];
  selectedRouteId: string | 'ALL';
  selectedBusId: string | null;
  selectedStopId: string | null;
  showStops: boolean;
  followBus: boolean;
  onDisableFollow: () => void;
  onSelectBus: (busId: string | null) => void;
  onSelectStop: (stop: TransitStop, route: TransitRoute) => void;
}

const CASABLANCA_CENTER = { lat: 33.5865, lng: -7.6038 };

function RoutePolylinesLayer({
  routes,
  selectedRouteId,
  selectedBusRouteId,
}: {
  routes: TransitRoute[];
  selectedRouteId: string | 'ALL';
  selectedBusRouteId: string | null;
}) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);

  useEffect(() => {
    if (!map || !mapsLib) return;

    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];

    const activeRouteFocus = selectedBusRouteId ?? (selectedRouteId === 'ALL' ? null : selectedRouteId);

    const created: google.maps.Polyline[] = [];
    routes.forEach((route) => {
      const isFocused = activeRouteFocus === null || activeRouteFocus === route.routeId;
      const outbound = route.outboundShape ?? [];
      const inbound = route.inboundShape ?? [];

      const outboundLine = new mapsLib.Polyline({
        path: outbound.map((pt) => ({ lat: pt.lat, lng: pt.lng })),
        strokeColor: route.color,
        strokeOpacity: isFocused ? 0.95 : 0.18,
        strokeWeight: isFocused ? 5 : 2,
        zIndex: isFocused ? 12 : 2,
        map,
      });
      created.push(outboundLine);

      if (inbound.length >= 2) {
        const inboundLine = new mapsLib.Polyline({
          path: inbound.map((pt) => ({ lat: pt.lat, lng: pt.lng })),
          strokeColor: route.textColor === '#FFFFFF' ? '#0369A1' : route.textColor,
          strokeOpacity: isFocused ? 0.78 : 0.12,
          strokeWeight: isFocused ? 4 : 2,
          icons: [{
            icon: { path: google.maps.SymbolPath.BACKWARD_CLOSED_ARROW, scale: 2.2 },
            offset: '35px',
            repeat: '220px',
          }],
          zIndex: isFocused ? 11 : 2,
          map,
        });
        created.push(inboundLine);
      }
    });

    polylinesRef.current = created;

    return () => {
      created.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, [map, mapsLib, routes, selectedRouteId, selectedBusRouteId]);

  return null;
}

function RouteCameraFitter({
  routes,
  selectedRouteId,
  selectedBus,
  followBus,
}: {
  routes: TransitRoute[];
  selectedRouteId: string | 'ALL';
  selectedBus: SimulatedBus | null;
  followBus: boolean;
}) {
  const map = useMap();
  const coreLib = useMapsLibrary('core');
  const lastFittedRouteRef = useRef<string | null>(null);
  const lastFollowBusIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!map || !coreLib || followBus) return;
    if (lastFittedRouteRef.current === selectedRouteId) return;
    lastFittedRouteRef.current = selectedRouteId;

    const targetRoutes =
      selectedRouteId === 'ALL'
        ? routes
        : routes.filter((r) => r.routeId === selectedRouteId);

    if (targetRoutes.length === 0) return;
    const bounds = new coreLib.LatLngBounds();
    targetRoutes.forEach((r) => {
      [...(r.outboundShape ?? []), ...(r.inboundShape ?? [])].forEach((pt) =>
        bounds.extend({ lat: pt.lat, lng: pt.lng })
      );
    });
    map.fitBounds(bounds, { top: 44, right: 44, bottom: 44, left: 44 });
  }, [map, coreLib, routes, selectedRouteId, followBus]);

  // Continuous smooth camera follow when Follow Bus is locked
  useEffect(() => {
    if (!map || !selectedBus) {
      lastFollowBusIdRef.current = null;
      return;
    }

    if (followBus) {
      if (lastFollowBusIdRef.current !== selectedBus.busId) {
        lastFollowBusIdRef.current = selectedBus.busId;
        const currentZoom = map.getZoom() ?? 12;
        if (currentZoom < 14) {
          map.setZoom(14);
        }
      }
      map.panTo({ lat: selectedBus.lat, lng: selectedBus.lng });
    } else {
      lastFollowBusIdRef.current = null;
    }
  }, [map, followBus, selectedBus?.busId, selectedBus?.lat, selectedBus?.lng]);

  // One-time pan when selecting a bus (even when follow is off)
  const lastSelectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!map || !selectedBus) {
      lastSelectedIdRef.current = null;
      return;
    }
    if (lastSelectedIdRef.current !== selectedBus.busId) {
      lastSelectedIdRef.current = selectedBus.busId;
      map.panTo({ lat: selectedBus.lat, lng: selectedBus.lng });
    }
  }, [map, selectedBus]);

  return null;
}

function BusMarker({
  bus,
  isSelected,
  onSelect,
}: {
  bus: SimulatedBus;
  isSelected: boolean;
  onSelect: (busId: string, marker: google.maps.marker.AdvancedMarkerElement | null) => void;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [displayPosition, setDisplayPosition] = useState({ lat: bus.lat, lng: bus.lng });
  const [displayBearing, setDisplayBearing] = useState(bus.bearing);

  useEffect(() => {
    const start = displayPosition;
    const target = { lat: bus.lat, lng: bus.lng };
    const latLngChanged =
      Math.abs(start.lat - target.lat) > 0.000001 ||
      Math.abs(start.lng - target.lng) > 0.000001;

    if (!latLngChanged) return;

    const startedAt = performance.now();
    const durationMs = 650;
    let frame = 0;
    const animate = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayPosition({
        lat: start.lat + (target.lat - start.lat) * eased,
        lng: start.lng + (target.lng - start.lng) * eased,
      });
      if (progress < 1) frame = requestAnimationFrame(animate);
    };

    frame = requestAnimationFrame(animate);
    const delta = ((bus.bearing - displayBearing + 540) % 360) - 180;
    setDisplayBearing((displayBearing + delta) % 360);
    return () => cancelAnimationFrame(frame);
  }, [bus.busId, bus.lat, bus.lng, bus.bearing]);

  const statusColors =
    bus.state === 'HOLDING'
      ? { stroke: '#D97706', body: '#FEF3C7', roof: '#F59E0B', pillBg: '#FFFBEB', text: '#92400E', badge: `${Math.ceil(bus.activeHoldRemainingSec)}s` }
      : bus.bunchingStatus === 'BUNCHED'
      ? { stroke: '#DC2626', body: '#FEE2E2', roof: '#EF4444', pillBg: '#FEF2F2', text: '#991B1B', badge: 'BUNCH' }
      : bus.bunchingStatus === 'CONVERGING'
      ? { stroke: '#D97706', body: '#FEF3C7', roof: '#F59E0B', pillBg: '#FFFBEB', text: '#92400E', badge: 'CONV' }
      : { stroke: isSelected ? '#1D4ED8' : '#0F172A', body: '#FFFFFF', roof: bus.routeColor, pillBg: '#FFFFFF', text: '#0F172A', badge: null };

  const zIndex = isSelected ? 1000 : bus.bunchingStatus === 'BUNCHED' ? 650 : 400;

  return (
    <AdvancedMarker
      ref={markerRef}
      position={displayPosition}
      zIndex={zIndex}
      anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
      collisionBehavior={CollisionBehavior.REQUIRED}
      onClick={() => onSelect(bus.busId, marker)}
      title={`${bus.fleetCode} · ${bus.speedKmh} km/h · ${bus.nextStopName}`}
    >
      <div
        className="group relative flex flex-col items-center cursor-pointer select-none transition-transform duration-150"
        style={{ transform: isSelected ? 'scale(1.16)' : 'scale(1)' }}
      >
        {/* Horizontal readable route pill */}
        <div
          className="mb-0.5 flex items-center gap-1 rounded-md border px-1.5 py-0.5 shadow-sm leading-none"
          style={{
            backgroundColor: statusColors.pillBg,
            borderColor: isSelected ? '#1A73E8' : statusColors.stroke,
          }}
        >
          <span
            className="inline-flex h-3.5 min-w-[22px] items-center justify-center rounded px-1 text-[9px] font-bold text-white"
            style={{ backgroundColor: bus.routeColor }}
          >
            {bus.routeShortName}
          </span>
          <span className="font-mono tabular-nums text-[10px] font-semibold text-slate-900">
            {bus.fleetCode.split('-')[1] ?? bus.fleetCode}
          </span>
          <span className="text-[8px] font-bold text-slate-500">
            {bus.direction === 'INBOUND' ? 'IN' : 'OUT'}
          </span>
          {statusColors.badge && (
            <span
              className="font-mono tabular-nums text-[8.5px] font-bold"
              style={{ color: statusColors.text }}
            >
              {statusColors.badge}
            </span>
          )}
        </div>

        {/* Top-down directional bus SVG rotated along street bearing (0 deg = North/up) */}
        <div className="relative flex items-center justify-center">
          {bus.bunchingStatus === 'BUNCHED' && (
            <span
              className="absolute h-8 w-8 rounded-full bg-red-500/20 ring-1 ring-red-400/50"
              aria-hidden="true"
            />
          )}
          <svg
            width="22"
            height="34"
            viewBox="0 0 24 38"
            className="drop-shadow-sm"
            style={{ transform: `rotate(${Math.round(displayBearing)}deg)` }}
            aria-hidden="true"
          >
            {/* Outer chassis */}
            <rect
              x="4"
              y="3"
              width="16"
              height="32"
              rx="4.5"
              fill={statusColors.body}
              stroke={statusColors.stroke}
              strokeWidth={isSelected ? 2 : 1.5}
            />
            {/* Front headlights */}
            <rect x="6.5" y="2.2" width="3" height="1.6" rx="0.8" fill="#FACC15" />
            <rect x="14.5" y="2.2" width="3" height="1.6" rx="0.8" fill="#FACC15" />
            {/* Panoramic front windshield */}
            <path
              d="M6 8.5 C6 6.2, 18 6.2, 18 8.5 L17.4 11.8 L6.6 11.8 Z"
              fill="#1E293B"
            />
            {/* Route color roof stripe & AC units */}
            <rect x="6.8" y="13.2" width="10.4" height="15.2" rx="2" fill={statusColors.roof} fillOpacity="0.92" />
            <rect x="8.5" y="15.2" width="7" height="4.2" rx="1" fill="#FFFFFF" fillOpacity="0.85" />
            <rect x="8.5" y="21.5" width="7" height="4.2" rx="1" fill="#FFFFFF" fillOpacity="0.85" />
            {/* Rear window */}
            <rect x="7" y="30" width="10" height="2.4" rx="1" fill="#334155" />
            {/* Side mirrors */}
            <rect x="2.2" y="7.5" width="2" height="3.2" rx="0.8" fill={statusColors.stroke} />
            <rect x="19.8" y="7.5" width="2" height="3.2" rx="0.8" fill={statusColors.stroke} />
          </svg>
        </div>
      </div>
    </AdvancedMarker>
  );
}

export const CasablancaMap: React.FC<CasablancaMapProps> = ({
  routes,
  buses,
  selectedRouteId,
  selectedBusId,
  selectedStopId,
  showStops,
  followBus,
  onDisableFollow,
  onSelectBus,
  onSelectStop,
}) => {
  const apiLoadingStatus = useApiLoadingStatus();
  const [authFailed, setAuthFailed] = useState(false);
  const [infoStop, setInfoStop] = useState<{
    stop: TransitStop;
    route: TransitRoute;
    anchor: google.maps.marker.AdvancedMarkerElement;
  } | null>(null);
  const [mapTypeId, setMapTypeId] = useState<'roadmap' | 'satellite' | 'terrain' | 'hybrid'>('roadmap');
  const [trafficEnabled, setTrafficEnabled] = useState(true);

  useEffect(() => {
    (window as any).gm_authFailure = () => {
      setAuthFailed(true);
    };
    return () => {
      delete (window as any).gm_authFailure;
    };
  }, []);

  const selectedBus = useMemo(
    () => buses.find((b) => b.busId === selectedBusId) ?? null,
    [buses, selectedBusId]
  );

  const visibleRoutes = useMemo(
    () =>
      selectedRouteId === 'ALL'
        ? routes
        : routes.filter((r) => r.routeId === selectedRouteId),
    [routes, selectedRouteId]
  );

  const visibleBuses = useMemo(
    () =>
      selectedRouteId === 'ALL'
        ? buses
        : buses.filter((b) => b.routeId === selectedRouteId),
    [buses, selectedRouteId]
  );

  const handleBusClick = useCallback(
    (busId: string) => {
      setInfoStop(null);
      onSelectBus(busId);
    },
    [onSelectBus]
  );

  if (
    authFailed ||
    apiLoadingStatus === APILoadingStatus.FAILED ||
    apiLoadingStatus === APILoadingStatus.AUTH_FAILURE
  ) {
    return (
      <MapUnavailableState
        title="Google Maps provider unavailable"
        message="Google Maps authentication or loading failed. Canonical route geometry and live buses are not being reconstructed or displayed."
      />
    );
  }

  if (
    routes.length === 0 ||
    routes.every((route) =>
      route.outboundGeometryAuthority !== 'SUMO_LANE_GEOMETRY' ||
      route.inboundGeometryAuthority !== 'SUMO_LANE_GEOMETRY' ||
      (route.outboundShape?.length ?? 0) < 2 ||
      (route.inboundShape?.length ?? 0) < 2
    )
  ) {
    return (
      <MapUnavailableState
        title="Verified SUMO route geometry unavailable"
        message="SUMO has not provided georeferenced lane geometry for both directions. Unverified route lines and bus positions are hidden."
      />
    );
  }

  return (
    <div className="relative h-full w-full">
      <GoogleMap
        defaultCenter={CASABLANCA_CENTER}
        defaultZoom={12}
        mapId="DEMO_MAP_ID"
        gestureHandling="greedy"
        disableDefaultUI={false}
        streetViewControl={false}
        mapTypeControl={false}
        mapTypeId={mapTypeId}
        fullscreenControl={true}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        style={{ width: '100%', height: '100%' }}
        onDragstart={() => {
          if (followBus) onDisableFollow();
        }}
        onClick={() => {
          setInfoStop(null);
        }}
      >
        <RoutePolylinesLayer
          routes={routes}
          selectedRouteId={selectedRouteId}
          selectedBusRouteId={selectedBus?.routeId ?? null}
        />
        <RouteCameraFitter
          routes={routes}
          selectedRouteId={selectedRouteId}
          selectedBus={selectedBus}
          followBus={followBus}
        />

        {showStops &&
          visibleRoutes.map((route) =>
            route.stopsGeometryAuthority === 'SUMO_LANE_GEOMETRY' &&
            route.stops.map((stop) => {
              const isSelectedStop = selectedStopId === stop.stopId;
              const isBusRoute = selectedBus?.routeId === route.routeId;
              return (
                <StopMarker
                  key={`${route.routeId}_${stop.stopId}`}
                  stop={stop}
                  route={route}
                  isSelected={isSelectedStop}
                  emphasized={isBusRoute}
                  onSelect={(marker) => {
                    if (marker) {
                      setInfoStop({ stop, route, anchor: marker });
                    }
                    onSelectStop(stop, route);
                  }}
                />
              );
            })
          )}

        {visibleBuses.map((bus) => (
          <BusMarker
            key={bus.busId}
            bus={bus}
            isSelected={bus.busId === selectedBusId}
            onSelect={handleBusClick}
          />
        ))}

        {infoStop && (
          <InfoWindow
            anchor={infoStop.anchor}
            onCloseClick={() => setInfoStop(null)}
            pixelOffset={[0, -6]}
          >
            <div className="min-w-[190px] p-0.5 text-slate-900">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900">
                  {infoStop.stop.stopName}
                </span>
                <span
                  className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-white"
                  style={{ backgroundColor: infoStop.route.color }}
                >
                  {infoStop.route.shortName}
                </span>
              </div>
              <div className="mt-1.5 space-y-0.5 text-[11px] text-slate-600">
                <div className="flex justify-between">
                  <span>Waiting Queue</span>
                  <span className="tabular-nums font-semibold text-slate-900">
                    {infoStop.stop.waitingPassengers} pax
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Arrival Rate</span>
                  <span className="tabular-nums font-medium">
                    {infoStop.stop.arrivalRatePaxPerMin.toFixed(1)} pax/min
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Control Point</span>
                  <span className="font-medium">
                    {infoStop.stop.isControlPoint ? 'Yes (Holding Enabled)' : 'Standard Stop'}
                  </span>
                </div>
              </div>
            </div>
          </InfoWindow>
        )}
      </GoogleMap>

      {/* Follow Bus Active Floating Banner */}
      {followBus && selectedBus && (
        <div className="absolute top-3 left-3 z-10 flex items-center gap-2.5 rounded-lg border border-blue-200 bg-white/95 px-3 py-1.5 text-xs shadow-sm backdrop-blur-sm">
          <Crosshair className="h-3.5 w-3.5 text-blue-600" />
          <span className="font-semibold text-slate-900">
            Following {selectedBus.fleetCode}
          </span>
          <span className="text-slate-400" aria-hidden="true">·</span>
          <span className="tabular-nums text-slate-600">
            {selectedBus.speedKmh.toFixed(0)} km/h
          </span>
          <button
            type="button"
            onClick={onDisableFollow}
            className="ml-1 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            Unlock
          </button>
        </div>
      )}

      <TrafficLayerControl enabled={trafficEnabled} />

      <div className="absolute right-3 top-3 z-20 flex items-center rounded-lg border border-slate-200 bg-white/95 p-1 shadow-md backdrop-blur-sm">
        {([
          ['roadmap', 'Map'],
          ['satellite', 'Satellite'],
          ['terrain', 'Terrain'],
          ['hybrid', 'Hybrid'],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setMapTypeId(id)}
            className={`h-8 rounded-md px-2.5 text-[11px] font-semibold transition-colors cursor-pointer ${
              mapTypeId === id
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
            aria-pressed={mapTypeId === id}
          >
            {label}
          </button>
        ))}
      </div>

      <button
        type="button"
        onClick={() => setTrafficEnabled((enabled) => !enabled)}
        className={`absolute right-3 top-14 z-20 h-9 rounded-lg border px-3 text-[11px] font-semibold shadow-md backdrop-blur-sm transition-colors cursor-pointer ${
          trafficEnabled
            ? 'border-emerald-200 bg-white/95 text-emerald-700'
            : 'border-slate-200 bg-white/95 text-slate-600 hover:bg-slate-50'
        }`}
        aria-pressed={trafficEnabled}
      >
        Traffic {trafficEnabled ? 'On' : 'Off'}
      </button>

      <div className="pointer-events-none absolute bottom-12 left-3 z-10 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white/95 px-3 py-1.5 text-[11px] text-slate-700 shadow-sm backdrop-blur-sm">
        <span className="font-medium text-slate-900">Fleet State</span>
        <span className="text-slate-300" aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3.5 w-2 rounded-sm border border-slate-800 bg-blue-600" />
          Nominal
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3.5 w-2 rounded-sm border border-amber-600 bg-amber-400" />
          Converging / Holding
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3.5 w-2 rounded-sm border border-red-600 bg-red-500" />
          Bunched (&lt;300m)
        </span>
      </div>
    </div>
  );
};

function RemovedGoogleRoadMatchLayer({
  routes,
  selectedRouteId,
  selectedBusRouteId,
}: {
  routes: TransitRoute[];
  selectedRouteId: string | 'ALL';
  selectedBusRouteId: string | null;
}) {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');
  const rendererRef = useRef<google.maps.DirectionsRenderer | null>(null);

  useEffect(() => {
    if (!map || !routesLib) return;

    const routeId = selectedBusRouteId ?? (selectedRouteId === 'ALL' ? null : selectedRouteId);
    const route = routeId ? routes.find((item) => item.routeId === routeId) : null;
    if (!route) {
      rendererRef.current?.setMap(null);
      return;
    }

    const outboundStops = route.stops
      .filter((stop) => stop.direction === 'OUTBOUND')
      .sort((a, b) => a.sequence - b.sequence);
    const inboundStops = route.stops
      .filter((stop) => stop.direction === 'INBOUND')
      .sort((a, b) => a.sequence - b.sequence);
    const selectedStops = outboundStops.length >= 2 ? outboundStops : inboundStops;
    if (selectedStops.length < 2) return;

    const origin = selectedStops[0];
    const destination = selectedStops[selectedStops.length - 1];
    const waypoints = selectedStops.slice(1, -1).map((stop) => ({
      location: { lat: stop.lat, lng: stop.lng },
      stopover: false,
    }));

    const renderer = new routesLib.DirectionsRenderer({
      map,
      suppressMarkers: true,
      preserveViewport: true,
      polylineOptions: {
        strokeColor: route.color,
        strokeOpacity: 0.72,
        strokeWeight: 2,
      },
    });
    rendererRef.current = renderer;

    new routesLib.DirectionsService().route({
      origin: { lat: origin.lat, lng: origin.lng },
      destination: { lat: destination.lat, lng: destination.lng },
      waypoints,
      travelMode: google.maps.TravelMode.DRIVING,
      drivingOptions: {
        departureTime: new Date(),
        trafficModel: google.maps.TrafficModel.BEST_GUESS,
      },
    }, (result, status) => {
      if (status === google.maps.DirectionsStatus.OK && result) {
        renderer.setDirections(result);
      }
    });

    return () => renderer.setMap(null);
  }, [map, routesLib, routes, selectedRouteId, selectedBusRouteId]);

  return null;
}

function TrafficLayerControl({ enabled }: { enabled: boolean }) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const trafficRef = useRef<google.maps.TrafficLayer | null>(null);

  useEffect(() => {
    if (!map || !mapsLib) return;
    trafficRef.current = new mapsLib.TrafficLayer({
      autoRefresh: true,
    });
    trafficRef.current.setMap(enabled ? map : null);
    return () => trafficRef.current?.setMap(null);
  }, [map, mapsLib, enabled]);

  return null;
}

function StopMarker({
  stop,
  route,
  isSelected,
  emphasized,
  onSelect,
}: {
  stop: TransitStop;
  route: TransitRoute;
  isSelected: boolean;
  emphasized: boolean;
  onSelect: (marker: google.maps.marker.AdvancedMarkerElement | null) => void;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();

  const size = isSelected ? 18 : emphasized ? (stop.isControlPoint ? 16 : 11) : stop.isControlPoint ? 13 : 8;

  return (
    <AdvancedMarker
      ref={markerRef}
      position={{ lat: stop.lat, lng: stop.lng }}
      zIndex={isSelected ? 550 : emphasized ? 220 : stop.isControlPoint ? 120 : 40}
      anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
      collisionBehavior={
        stop.isControlPoint || isSelected
          ? CollisionBehavior.REQUIRED
          : CollisionBehavior.OPTIONAL_AND_HIDES_LOWER_PRIORITY
      }
      onClick={() => onSelect(marker)}
      title={`${stop.stopName} (${stop.waitingPassengers} waiting)`}
    >
      <div
        className="flex items-center justify-center rounded-full border bg-white transition-transform duration-150 cursor-pointer"
        style={{
          width: size,
          height: size,
          borderColor: route.color,
          borderWidth: stop.isControlPoint || emphasized ? 2 : 1.5,
          transform: isSelected ? 'scale(1.25)' : 'scale(1)',
        }}
      >
        {(stop.isControlPoint || emphasized || isSelected) && (
          <span
            className="font-mono text-[8px] font-bold leading-none"
            style={{ color: route.color }}
          >
            {stop.sequence}
          </span>
        )}
      </div>
    </AdvancedMarker>
  );
}
