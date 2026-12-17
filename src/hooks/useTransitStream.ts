import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DemandRegime,
  HoldingPolicy,
  SimSourceMode,
  SimulationSnapshot,
  TrafficScenario,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types';

export interface NoticeBanner {
  id: number;
  level: 'info' | 'warning' | 'error';
  message: string;
}

export function useTransitStream() {
  const [snapshot, setSnapshot] = useState<SimulationSnapshot | null>(null);
  const [sumoFrame, setSumoFrame] = useState<Extract<WsServerMessage, { type: 'sumo_frame' }>['payload'] | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [httpHealthy, setHttpHealthy] = useState(false);
  const [runtimeMapsKey, setRuntimeMapsKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeBanner | null>(null);
  const [resetting, setResetting] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);

  const resetTimeoutRef = useRef<number | null>(null);
  const resetSawReloadRef = useRef(false);

  const [runHistory, setRunHistory] = useState<any[]>(() => {
    try {
      const saved = localStorage.getItem('casabus_run_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const persistSnapshotRun = useCallback((snap: SimulationSnapshot) => {
    try {
      setRunHistory((prev) => {
        const entry = {
          runId: snap.config.simClockBaseSec,
          timeSec: snap.config.simTimeSec,
          kpis: snap.kpis,
          timestamp: Date.now(),
        };
        const updated = [entry, ...prev.filter((p: any) => p.runId !== entry.runId).slice(0, 49)];
        localStorage.setItem('casabus_run_history', JSON.stringify(updated));
        return updated;
      });
    } catch {
      // Ignore quota errors
    }
  }, []);

  const fetchSnapshot = useCallback(async (signal?: AbortSignal): Promise<boolean> => {
    try {
      const res = await fetch('/api/snapshot', { signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) {
        throw new Error('Simulation API returned non-JSON response.');
      }
      const data = (await res.json()) as SimulationSnapshot;
      setSnapshot(data);
      persistSnapshotRun(data);
      setHttpHealthy(true);
      setError(null);
      return true;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return false;
      setHttpHealthy(false);
      setError((prev) =>
        prev ?? (err instanceof Error ? err.message : 'Unable to reach simulation server.')
      );
      return false;
    }
  }, [persistSnapshotRun]);

  const sendCommand = useCallback((cmd: WsClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(cmd));
      return;
    }

    // Automatic HTTP REST fallback whenever WebSocket is unavailable (e.g. shared proxy)
    fetch('/api/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cmd),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { ok?: boolean; snapshot?: SimulationSnapshot } | null) => {
        if (data?.snapshot) {
          setSnapshot(data.snapshot);
          setHttpHealthy(true);
          setError(null);
        }
      })
      .catch(() => {
        // Ignore transient network errors; next poll tick refreshes state
      });
  }, []);

  useEffect(() => {
    let unmounted = false;
    const controller = new AbortController();

    // Fetch runtime public config so Secrets on shared deployments work without rebuild
    fetch('/api/client-config', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg: { googleMapsApiKey?: string } | null) => {
        if (!unmounted && cfg?.googleMapsApiKey) {
          setRuntimeMapsKey(cfg.googleMapsApiKey);
        }
      })
      .catch(() => {
        // Fallback to build-time env var
      });

    // Hydrate snapshot immediately (with retry loop for Cloud Run cold starts)
    let retryTimer: number | null = null;
    const hydrate = async () => {
      if (unmounted) return;
      const ok = await fetchSnapshot(controller.signal);
      if (!ok && !unmounted) {
        retryTimer = window.setTimeout(hydrate, 1500);
      }
    };
    hydrate();

    const connectWs = () => {
      if (unmounted) return;
      try {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}/ws`;
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          if (!unmounted) {
            setWsConnected(true);
            setError(null);
          }
        };

        ws.onmessage = (event) => {
          if (unmounted) return;
          try {
            const msg = JSON.parse(event.data) as WsServerMessage;
            if (msg.type === 'snapshot') {
              setSnapshot(msg.payload);
              persistSnapshotRun(msg.payload);
              setHttpHealthy(true);
            } else if (msg.type === 'sumo_frame') {
              setSumoFrame(msg.payload);
              setSnapshot((previous) => {
                if (!previous) return previous;
                const vehicles = msg.payload.vehicles ?? [];
                const buses = previous.buses.map((bus) => {
                  const vehicle = vehicles.find((candidate) => {
                    const normalizedId = candidate.id.split('.')[0];
                    return candidate.id === bus.fleetCode || normalizedId === bus.fleetCode ||
                      candidate.id === bus.busId || normalizedId === bus.busId;
                  });
                  if (!vehicle) return bus;
                  return {
                    ...bus,
                    speedKmh: vehicle.speedKmh,
                    bearing: typeof vehicle.bearing === 'number' ? vehicle.bearing : bus.bearing,
                    lat: vehicle.geoReliable && typeof vehicle.lat === 'number' ? vehicle.lat : bus.lat,
                    lng: vehicle.geoReliable && typeof vehicle.lng === 'number' ? vehicle.lng : bus.lng,
                    geoReliable: vehicle.geoReliable === true &&
                      typeof vehicle.lat === 'number' && typeof vehicle.lng === 'number',
                    distanceAlongRouteMeters: typeof vehicle.distanceMeters === 'number'
                      ? vehicle.distanceMeters
                      : bus.distanceAlongRouteMeters,
                    sumoEdgeId: vehicle.roadId ?? bus.sumoEdgeId,
                    telemetrySource: 'EXTERNAL_TRACI' as const,
                  };
                });
                return { ...previous, buses };
              });
            } else if (msg.type === 'notice') {
              setNotice({ id: Date.now(), level: msg.level, message: msg.message });
            }
          } catch {
            // Ignore malformed WS packets
          }
        };

        ws.onerror = () => {
          if (!unmounted) setWsConnected(false);
        };

        ws.onclose = () => {
          if (unmounted) return;
          setWsConnected(false);
          reconnectTimerRef.current = window.setTimeout(connectWs, 3000);
        };
      } catch {
        setWsConnected(false);
      }
    };

    connectWs();

    return () => {
      unmounted = true;
      controller.abort();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (resetTimeoutRef.current !== null) {
        window.clearTimeout(resetTimeoutRef.current);
      }
      wsRef.current?.close();
    };
  }, [fetchSnapshot]);

  // Continuous HTTP polling fallback whenever WebSocket is disconnected
  useEffect(() => {
    if (wsConnected) return;
    const pollTimer = window.setInterval(() => {
      void fetchSnapshot();
    }, 1000);
    return () => window.clearInterval(pollTimer);
  }, [wsConnected, fetchSnapshot]);

  const refreshSnapshot = useCallback(async () => {
    await fetchSnapshot();
  }, [fetchSnapshot]);

  useEffect(() => {
    if (!resetting || !snapshot) return;
    const resetStatus = snapshot.traciStatus.resetStatus ?? 'READY';
    if (resetStatus === 'RESETTING') {
      resetSawReloadRef.current = true;
    } else if (resetStatus === 'READY' && resetSawReloadRef.current) {
      if (resetTimeoutRef.current !== null) {
        window.clearTimeout(resetTimeoutRef.current);
        resetTimeoutRef.current = null;
      }
      resetSawReloadRef.current = false;
      setResetting(false);
    } else if (snapshot.traciStatus.resetStatus === 'ERROR') {
      if (resetTimeoutRef.current !== null) {
        window.clearTimeout(resetTimeoutRef.current);
        resetTimeoutRef.current = null;
      }
      resetSawReloadRef.current = false;
      setResetting(false);
      setNotice({ id: Date.now(), level: 'error', message: 'Simulation reset failed. SUMO did not reload successfully.' });
    }
  }, [resetting, snapshot]);

  const debouncedIntensityRef = useRef<number | null>(null);
  const setTrafficIntensityDebounced = useCallback((intensity: number) => {
    if (debouncedIntensityRef.current !== null) {
      window.clearTimeout(debouncedIntensityRef.current);
    }
    debouncedIntensityRef.current = window.setTimeout(() => {
      sendCommand({ type: 'sim:setTrafficIntensity', intensity });
    }, 120);
  }, [sendCommand]);

  const setVehicleSpeedCap = useCallback((speedCapKmh: number) => {
    sendCommand({ type: 'sim:setVehicleSpeedCap', speedCapKmh });
  }, [sendCommand]);

  return {
    snapshot,
    sumoFrame,
    runHistory,
    connected: wsConnected || httpHealthy,
    wsConnected,
    runtimeMapsKey,
    error,
    notice,
    dismissNotice: () => setNotice(null),
    refreshSnapshot,
    setRunning: (running: boolean) => sendCommand({ type: 'sim:setRunning', running }),
    setSpeed: (speedMultiplier: number) => sendCommand({ type: 'sim:setSpeed', speedMultiplier }),
    setVehicleSpeedCap,
    setDemandRegime: (demandRegime: DemandRegime) =>
      sendCommand({ type: 'sim:setDemand', demandRegime }),
    setTrafficScenario: (scenario: TrafficScenario) =>
      sendCommand({ type: 'sim:setScenario', scenario }),
    setTrafficIntensity: setTrafficIntensityDebounced,
    resetSim: () => {
      resetSawReloadRef.current = false;
      setResetting(true);
      setError(null);
      sendCommand({ type: 'sim:reset' });
      if (resetTimeoutRef.current !== null) {
        window.clearTimeout(resetTimeoutRef.current);
      }
      resetTimeoutRef.current = window.setTimeout(() => {
        resetSawReloadRef.current = false;
        setResetting(false);
        setNotice({ id: Date.now(), level: 'error', message: 'Simulation reset timed out. SUMO did not return ready.' });
        resetTimeoutRef.current = null;
      }, 15000);
    },
    resetting,
    perturbBus: (busId: string, delaySec: number) =>
      sendCommand({ type: 'sim:perturb', busId, delaySec }),
    surgeStop: (routeId: string, stopId: string, extraPax: number) =>
      sendCommand({ type: 'sim:surgeStop', routeId, stopId, extraPax }),
    setAutoEqualize: (enabled: boolean) =>
      sendCommand({ type: 'control:setAutoEqualize', enabled }),
    setHoldingPolicy: (policy: HoldingPolicy) =>
      sendCommand({ type: 'control:setHoldingPolicy', policy }),
    applyHold: (busId: string, holdSec: number) =>
      sendCommand({ type: 'control:applyHold', busId, holdSec }),
    releaseHold: (busId: string) => sendCommand({ type: 'control:releaseHold', busId }),
    setSourceMode: (sourceMode: SimSourceMode) =>
      sendCommand({ type: 'sim:setSourceMode', sourceMode }),
  };
}
