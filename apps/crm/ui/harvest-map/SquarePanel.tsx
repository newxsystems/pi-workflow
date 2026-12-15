// Right-hand inspector showing either the selected square's searches and places or the active city's overview.
import { useEffect, useState } from "react";
import {
  fetchSquarePlaces,
  formatSquareSize,
  formatTime,
  totalLeads,
  type CityDetailResponse,
  type LeafSquareView,
  type SquarePlaceSummary,
} from "./types.ts";

type Props = {
  readonly detail: CityDetailResponse | null;
  readonly loading: boolean;
  readonly square: LeafSquareView | null;
  readonly onClearSquare: () => void;
};

type PlacesState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "loaded"; readonly items: readonly SquarePlaceSummary[] };

export function SquarePanel({ detail, loading, square, onClearSquare }: Props) {
  const [places, setPlaces] = useState<PlacesState>({ kind: "idle" });
  const cityId = detail?.city.id ?? null;
  const squareId = square?.id ?? null;
  const squarePlaceCount =
    square === null ? 0 : square.places.accepted + square.places.submitted + square.places.duplicate;

  useEffect(() => {
    if (cityId === null || squareId === null || squarePlaceCount === 0) {
      setPlaces({ kind: "idle" });
      return;
    }
    const controller = new AbortController();
    setPlaces({ kind: "loading" });
    void fetchSquarePlaces(cityId, squareId, controller.signal)
      .then((response) => setPlaces({ kind: "loaded", items: response.places }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setPlaces({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [cityId, squareId, squarePlaceCount]);

  if (detail === null) {
    return (
      <aside className="inspector">
        <div className="empty-state">{loading ? "Loading city grid..." : "Select a city to inspect its crawl grid."}</div>
      </aside>
    );
  }

  if (square === null) {
    return <CitySummaryCard detail={detail} />;
  }

  const leads = totalLeads(square.places);

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <div>
          <div className="inspector-eyebrow">
            {detail.city.name} · {formatSquareSize(square.sizeM)}
          </div>
          <h2 className="inspector-title">
            <code>{square.id}</code>
          </h2>
        </div>
        <button type="button" className="ghost-btn" onClick={onClearSquare}>
          City overview
        </button>
      </div>

      <div className="pill-row">
        <span className={`badge badge-sq-${square.status}`}>
          {square.status === "untouched" ? "left" : square.status}
        </span>
        {square.isNext && <span className="badge badge-next">next square</span>}
        {square.isCentre && <span className="badge badge-muted">city centre</span>}
      </div>

      <dl className="kv-grid">
        <div>
          <dt>Leads</dt>
          <dd>
            {leads} ({square.places.submitted} sub, {square.places.accepted} acc)
          </dd>
        </div>
        <div>
          <dt>Duplicates</dt>
          <dd>{square.places.duplicate}</dd>
        </div>
        <div>
          <dt>Searches</dt>
          <dd>{square.searches.length}</dd>
        </div>
        <div>
          <dt>Updated</dt>
          <dd>{formatTime(square.updatedAt)}</dd>
        </div>
      </dl>

      {square.note !== null && (
        <section className="inspector-section">
          <h3>Note</h3>
          <p className="note-box">{square.note}</p>
        </section>
      )}

      <section className="inspector-section">
        <h3>Bounds</h3>
        <div className="mono-small">
          S {square.bbox.south.toFixed(5)}, W {square.bbox.west.toFixed(5)}
          <br />
          N {square.bbox.north.toFixed(5)}, E {square.bbox.east.toFixed(5)}
        </div>
      </section>

      <section className="inspector-section">
        <h3>Searches ({square.searches.length})</h3>
        {square.searches.length === 0 ? (
          <p className="quiet-text">No searches recorded on this square yet.</p>
        ) : (
          <div className="search-list">
            {square.searches.map((search, index) => (
              <div key={`${search.keyword}-${search.depth}-${index}`} className="search-item">
                <div className="search-item-head">
                  <span className="search-keyword">
                    {search.keyword} <span className="quiet-text">d{search.depth}</span>
                  </span>
                  {search.dense && <span className="badge badge-open">dense</span>}
                </div>
                <div className="search-item-meta">
                  <span>{search.rows} rows</span>
                  <span>{search.inside} inside</span>
                  <span>{search.newInside} new</span>
                  <span>{formatTime(search.at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="inspector-section">
        <h3>Places ({squarePlaceCount})</h3>
        {squarePlaceCount === 0 ? (
          <p className="quiet-text">No strict places recorded inside this square.</p>
        ) : places.kind === "loading" ? (
          <p className="quiet-text">Loading places...</p>
        ) : places.kind === "error" ? (
          <p className="error-text">{places.message}</p>
        ) : places.kind === "loaded" ? (
          <div className="place-list">
            {places.items.map((place) => (
              <div key={place.placeId} className="place-item">
                <div className="place-item-head">
                  {/^https?:\/\//i.test(place.link) ? (
                    <a href={place.link} target="_blank" rel="noreferrer" className="place-name">
                      {place.name}
                    </a>
                  ) : (
                    <span className="place-name">{place.name}</span>
                  )}
                  <span className={`badge badge-verdict-${place.verdict}`}>{place.verdict}</span>
                </div>
                <div className="place-meta">
                  <span>{place.category}</span>
                  {place.website !== "" && <span>{place.website}</span>}
                </div>
                {place.address !== "" && <div className="place-sub">{place.address}</div>}
                {place.reason !== null && <div className="place-sub">Reason: {place.reason}</div>}
                <div className="place-sub">
                  {place.runKey} · {formatTime(place.firstSeen)}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </section>
    </aside>
  );
}

function CitySummaryCard({ detail }: { readonly detail: CityDetailResponse }) {
  const { city } = detail;
  const leads = totalLeads(city.places);
  const totalLeaves = city.counts.done + city.counts.empty + city.counts.open + city.counts.untouched;

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <div>
          <div className="inspector-eyebrow">
            {city.kind.toUpperCase()} · pop {city.population.toLocaleString()} · {city.landKm2.toFixed(1)} km²
          </div>
          <h2 className="inspector-title">{city.name}</h2>
        </div>
        <span className={`badge badge-${city.status}`}>
          {city.status === "active" ? "active" : city.status === "done" ? "done" : "queued"}
        </span>
      </div>

      <section className="inspector-section">
        <div className="coverage-headline">
          <strong>{city.coverage.crawledPct.toFixed(1)}%</strong>
          <span>area crawled · {city.coverage.untouchedPct.toFixed(1)}% untouched</span>
        </div>
        <div className="progress-track progress-track-lg" aria-hidden="true">
          <div className="progress-seg seg-done" style={{ width: `${city.coverage.donePct}%` }} />
          <div className="progress-seg seg-empty" style={{ width: `${city.coverage.emptyPct}%` }} />
          <div className="progress-seg seg-open" style={{ width: `${city.coverage.openPct}%` }} />
        </div>
        <div className="coverage-breakdown">
          <span>Done {city.coverage.donePct.toFixed(1)}%</span>
          <span>Empty {city.coverage.emptyPct.toFixed(1)}%</span>
          <span>Open {city.coverage.openPct.toFixed(1)}%</span>
          <span>Left {city.coverage.untouchedPct.toFixed(1)}%</span>
        </div>
      </section>

      <dl className="kv-grid">
        <div>
          <dt>Base grid</dt>
          <dd>
            {city.grid.rows} × {city.grid.cols} ({city.grid.baseCount} × 4 km)
          </dd>
        </div>
        <div>
          <dt>Leaf blocks</dt>
          <dd>
            {totalLeaves} ({city.counts.split} split)
          </dd>
        </div>
        <div>
          <dt>Leads</dt>
          <dd>
            {leads} ({city.places.submitted} sub, {city.places.accepted} acc)
          </dd>
        </div>
        <div>
          <dt>Duplicates</dt>
          <dd>{city.places.duplicate}</dd>
        </div>
        <div>
          <dt>Next square</dt>
          <dd>
            <code>{detail.nextSquare ?? "none"}</code>
          </dd>
        </div>
        <div>
          <dt>Updated</dt>
          <dd>{formatTime(city.updatedAt)}</dd>
        </div>
      </dl>

      {city.note !== null && (
        <section className="inspector-section">
          <h3>City note</h3>
          <p className="note-box">{city.note}</p>
        </section>
      )}

      <p className="quiet-text hint-text">Click any square on the map to inspect its searches and found businesses.</p>
    </aside>
  );
}
