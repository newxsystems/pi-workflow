// Root Harvest Map dashboard: header summary, city list, Leaflet map, square inspector, and auto-refresh.
import { useCallback, useEffect, useMemo, useState } from "react";
import { CityList } from "./CityList.tsx";
import { MapView } from "./MapView.tsx";
import { SquarePanel } from "./SquarePanel.tsx";
import {
  ApiError,
  fetchCities,
  fetchCityDetail,
  formatTime,
  type CitiesResponse,
  type CityDetailResponse,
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
  const [overview, setOverview] = useState<CitiesResponse | null>(null);
  const [selectedCityId, setSelectedCityId] = useState<string | null>(cityParamFromUrl);
  const [detail, setDetail] = useState<CityDetailResponse | null>(null);
  const [selectedSquareId, setSelectedSquareId] = useState<string | null>(null);
  const [error, setError] = useState<{ readonly status: number; readonly message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [tick, setTick] = useState(0);

  const triggerRefresh = useCallback(() => setTick((value) => value + 1), []);

  // Load city overview list.
  useEffect(() => {
    const controller = new AbortController();
    setRefreshing(true);
    void fetchCities(controller.signal)
      .then((data) => {
        setOverview(data);
        setError(null);
        setSelectedCityId((current) => {
          if (current !== null && data.cities.some((city) => city.id === current)) return current;
          return data.activeCityId ?? data.cities[0]?.id ?? null;
        });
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
  }, [tick]);

  // Load selected city's leaf grid and sync URL query parameter.
  useEffect(() => {
    if (selectedCityId === null) return;
    setCityParamInUrl(selectedCityId);
    const controller = new AbortController();
    void fetchCityDetail(selectedCityId, controller.signal)
      .then((data) => {
        setDetail(data);
        setError(null);
        setSelectedSquareId((current) =>
          current !== null && data.squares.some((square) => square.id === current) ? current : null,
        );
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const status = err instanceof ApiError ? err.status : 0;
        const message = err instanceof Error ? err.message : String(err);
        setError({ status, message });
      });
    return () => controller.abort();
  }, [selectedCityId, tick]);

  // Periodic background refresh to follow live harvester progress.
  useEffect(() => {
    if (!autoRefresh || error?.status === 401) return;
    const timer = window.setInterval(triggerRefresh, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, error?.status, triggerRefresh]);

  const handleSelectCity = useCallback((cityId: string) => {
    setSelectedCityId(cityId);
    setSelectedSquareId(null);
  }, []);

  const selectedSquare = useMemo(() => {
    if (detail === null || selectedSquareId === null) return null;
    return detail.squares.find((square) => square.id === selectedSquareId) ?? null;
  }, [detail, selectedSquareId]);

  const totals = overview?.totals;
  const totalFound = totals === undefined ? 0 : totals.accepted + totals.submitted;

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
        {totals !== undefined && (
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
          {overview !== null && <span className="quiet-text">Updated {formatTime(overview.generatedAt)}</span>}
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
              cities={overview?.cities ?? []}
              loading={overview === null && refreshing}
              selectedCityId={selectedCityId}
              onSelectCity={handleSelectCity}
            />
            <MapView
              detail={detail}
              selectedSquareId={selectedSquareId}
              onSelectSquare={setSelectedSquareId}
            />
            <SquarePanel
              detail={detail}
              loading={detail === null && (refreshing || selectedCityId !== null)}
              square={selectedSquare}
              onClearSquare={() => setSelectedSquareId(null)}
            />
          </main>
        </>
      )}
    </div>
  );
}
