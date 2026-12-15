// Root Harvest Map dashboard: loads all California blocks once, pans on city click, and inspects clicked blocks.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CityList } from "./CityList.tsx";
import { expandAllBlocks } from "./grid.ts";
import { MapView, type PanRequest } from "./MapView.tsx";
import { SquarePanel } from "./SquarePanel.tsx";
import {
  ApiError,
  blockKey,
  fetchMap,
  formatTime,
  type CitySummary,
  type MapBlock,
  type MapResponse,
} from "./types.ts";

const REFRESH_MS = 30_000;

function cityParamFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  const value = params.get("city");
  return value === null || value === "" ? null : value;
}

function setCityParamInUrl(cityId: string): void {
  const url = new URL(window.location.href);
  if (url.searchParams.get("city") === cityId) return;
  url.searchParams.set("city", cityId);
  history.replaceState(undefined, "", url.pathname + url.search);
}

export function App() {
  const [mapData, setMapData] = useState<MapResponse | null>(null);
  const [focusedCityId, setFocusedCityId] = useState<string | null>(cityParamFromUrl);
  const [selectedBlockKey, setSelectedBlockKey] = useState<string | null>(null);
  const [panRequest, setPanRequest] = useState<PanRequest | null>(null);
  const [error, setError] = useState<{ readonly status: number; readonly message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [tick, setTick] = useState(0);
  const initializedRef = useRef(false);
  const panSeqRef = useRef(0);

  const triggerRefresh = useCallback(() => setTick((value) => value + 1), []);

  const requestPan = useCallback((bbox: CitySummary["bbox"], maxZoom?: number) => {
    panSeqRef.current++;
    setPanRequest({ bbox, seq: panSeqRef.current, ...(maxZoom === undefined ? {} : { maxZoom }) });
  }, []);

  // Load all California cities and recorded squares.
  useEffect(() => {
    const controller = new AbortController();
    setRefreshing(true);
    void fetchMap(controller.signal)
      .then((data) => {
        setMapData(data);
        setError(null);
        if (!initializedRef.current) {
          initializedRef.current = true;
          const fromUrl = cityParamFromUrl();
          const initial =
            (fromUrl !== null ? data.cities.find((city) => city.id === fromUrl) : undefined) ??
            (data.activeCityId !== null ? data.cities.find((city) => city.id === data.activeCityId) : undefined) ??
            data.cities[0];
          if (initial !== undefined) {
            setFocusedCityId(initial.id);
            setCityParamInUrl(initial.id);
            requestPan(initial.bbox);
          }
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const status = err instanceof ApiError ? err.status : 0;
        const message = err instanceof Error ? err.message : String(err);
        setError({ status, message });
      })
      .finally(() => {
        if (!controller.signal.aborted) setRefreshing(false);
      });
    return () => controller.abort();
  }, [tick, requestPan]);

  // Periodic background refresh to follow live harvester progress without moving the map.
  useEffect(() => {
    if (!autoRefresh || error?.status === 401) return;
    const timer = window.setInterval(triggerRefresh, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, error?.status, triggerRefresh]);

  const blocks = useMemo(() => expandAllBlocks(mapData), [mapData]);

  const cityById = useMemo(() => {
    const map = new Map<string, CitySummary>();
    for (const city of mapData?.cities ?? []) map.set(city.id, city);
    return map;
  }, [mapData]);

  const blockByKey = useMemo(() => {
    const map = new Map<string, MapBlock>();
    for (const block of blocks) map.set(block.key, block);
    return map;
  }, [blocks]);

  const focusedCity = focusedCityId === null ? null : (cityById.get(focusedCityId) ?? null);
  const selectedBlock = selectedBlockKey === null ? null : (blockByKey.get(selectedBlockKey) ?? null);
  const nextBlock = useMemo(() => {
    const target = mapData?.nextTarget ?? null;
    if (target === null) return null;
    return blockByKey.get(blockKey(target.cityId, target.squareId)) ?? null;
  }, [mapData, blockByKey]);

  const handleSelectCity = useCallback(
    (cityId: string) => {
      const city = cityById.get(cityId);
      setFocusedCityId(cityId);
      setSelectedBlockKey(null);
      setCityParamInUrl(cityId);
      if (city !== undefined) requestPan(city.bbox);
    },
    [cityById, requestPan],
  );

  const handleSelectBlock = useCallback((block: MapBlock | null) => {
    if (block === null) {
      setSelectedBlockKey(null);
      return;
    }
    setSelectedBlockKey(block.key);
    setFocusedCityId(block.cityId);
    setCityParamInUrl(block.cityId);
  }, []);

  const handleJumpToNext = useCallback(() => {
    if (nextBlock === null) return;
    setFocusedCityId(nextBlock.cityId);
    setSelectedBlockKey(nextBlock.key);
    setCityParamInUrl(nextBlock.cityId);
    requestPan(nextBlock.bbox, 15);
  }, [nextBlock, requestPan]);

  const totals = mapData?.totals ?? null;
  const totalFound = totals === null ? 0 : totals.accepted + totals.submitted;

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-left">
          <a className="brand-link" href="/ui/">
            ← pi-workflows
          </a>
          <span className="topbar-sep">/</span>
          <h1 className="topbar-title">Harvest Map</h1>
        </div>
        {totals !== null && (
          <div className="topbar-stats">
            <span>
              <strong>{totals.citiesDone}</strong>/{totals.cities} cities done
            </span>
            <span>
              <strong>{totals.squaresDone + totals.squaresEmpty}</strong> blocks closed
            </span>
            <span>
              <strong>{totals.squaresOpen}</strong> open
            </span>
            <span>
              <strong>{totalFound}</strong> leads ({totals.submitted} submitted)
            </span>
          </div>
        )}
        <div className="topbar-right">
          {mapData !== null && <span className="quiet-text">Updated {formatTime(mapData.generatedAt)}</span>}
          <label className="auto-toggle">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(event) => setAutoRefresh(event.target.checked)}
            />
            <span>Live</span>
          </label>
          <button type="button" className="refresh-btn" onClick={triggerRefresh} disabled={refreshing}>
            {refreshing ? "Loading..." : "Refresh"}
          </button>
        </div>
      </header>

      {error !== null && error.status === 401 ? (
        <main className="auth-gate">
          <h2>Sign in required</h2>
          <p>
            Open the one-time <code>UI login</code> link printed when the server started, then reload this page.
          </p>
          <p>
            <a className="primary-link" href="/ui/">
              Go to pi-workflows UI
            </a>
          </p>
        </main>
      ) : (
        <>
          {error !== null && <div className="error-banner">{error.message}</div>}
          <main className="workspace">
            <CityList
              cities={mapData?.cities ?? []}
              loading={mapData === null && refreshing}
              selectedCityId={focusedCityId}
              onSelectCity={handleSelectCity}
            />
            <MapView
              blocks={blocks}
              totals={totals}
              focusedCity={focusedCity}
              nextBlock={nextBlock}
              selectedBlock={selectedBlock}
              panRequest={panRequest}
              onSelectBlock={handleSelectBlock}
              onJumpToNext={handleJumpToNext}
            />
            <SquarePanel
              focusedCity={focusedCity}
              nextTarget={mapData?.nextTarget ?? null}
              loading={mapData === null && refreshing}
              selectedBlock={selectedBlock}
              refreshTick={tick}
              onClearBlock={() => setSelectedBlockKey(null)}
            />
          </main>
        </>
      )}
    </div>
  );
}
