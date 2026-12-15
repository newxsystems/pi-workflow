// Left sidebar listing California cities with search, status filters, coverage bars, and lead counts.
import { useMemo, useState } from "react";
import { totalLeads, type CityOverviewItem } from "./types.ts";

type FilterMode = "all" | "started" | "done" | "pending";

type Props = {
  readonly cities: readonly CityOverviewItem[];
  readonly loading: boolean;
  readonly selectedCityId: string | null;
  readonly onSelectCity: (cityId: string) => void;
};

export function CityList({ cities, loading, selectedCityId, onSelectCity }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterMode>("all");

  const counts = useMemo(() => {
    let started = 0;
    let done = 0;
    let pending = 0;
    for (const city of cities) {
      if (city.started) started++;
      if (city.status === "done") done++;
      if (city.status === "pending") pending++;
    }
    return { all: cities.length, started, done, pending };
  }, [cities]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return cities.filter((city) => {
      if (filter === "started" && !city.started) return false;
      if (filter === "done" && city.status !== "done") return false;
      if (filter === "pending" && city.status !== "pending") return false;
      if (needle !== "" && !city.name.toLowerCase().includes(needle) && !city.id.includes(needle)) return false;
      return true;
    });
  }, [cities, filter, query]);

  return (
    <aside className="city-sidebar">
      <div className="sidebar-controls">
        <input
          type="search"
          className="city-search"
          placeholder="Filter California cities..."
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="filter-tabs" role="tablist">
          {(
            [
              ["all", `All (${counts.all})`],
              ["started", `Worked (${counts.started})`],
              ["done", `Done (${counts.done})`],
              ["pending", `Left (${counts.pending})`],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={filter === mode}
              className={`filter-tab ${filter === mode ? "is-active" : ""}`}
              onClick={() => setFilter(mode)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="city-list">
        {loading && cities.length === 0 ? (
          <div className="empty-state">Loading cities...</div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">No matching cities.</div>
        ) : (
          filtered.map((city) => {
            const leads = totalLeads(city.places);
            const active = city.id === selectedCityId;
            return (
              <button
                key={city.id}
                type="button"
                className={`city-row ${active ? "is-selected" : ""}`}
                onClick={() => onSelectCity(city.id)}
              >
                <div className="city-row-head">
                  <span className="city-name">{city.name}</span>
                  <span className={`badge badge-${city.status}`}>
                    {city.status === "active" ? "active" : city.status === "done" ? "done" : "queued"}
                  </span>
                </div>
                <div className="city-row-meta">
                  <span>{city.coverage.crawledPct.toFixed(1)}% crawled</span>
                  <span>{leads} leads</span>
                  <span>{city.grid.baseCount} cells</span>
                </div>
                <div className="progress-track" aria-hidden="true">
                  <div className="progress-seg seg-done" style={{ width: `${city.coverage.donePct}%` }} />
                  <div className="progress-seg seg-empty" style={{ width: `${city.coverage.emptyPct}%` }} />
                  <div className="progress-seg seg-open" style={{ width: `${city.coverage.openPct}%` }} />
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
