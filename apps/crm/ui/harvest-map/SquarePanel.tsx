// Right-hand inspector showing either the clicked block's searches and places or the focused city's overview.
import { useEffect, useState } from "react";
import {
  fetchSquareDetail,
  formatSquareSize,
  formatTime,
  totalLeads,
  type CitySummary,
  type MapBlock,
  type NextTarget,
  type SquareDetailResponse,
} from "./types.ts";

type Props = {
  readonly focusedCity: CitySummary | null;
  readonly nextTarget: NextTarget | null;
  readonly loading: boolean;
  readonly selectedBlock: MapBlock | null;
  readonly refreshTick: number;
  readonly onClearBlock: () => void;
};

type DetailState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "loaded"; readonly data: SquareDetailResponse };

export function SquarePanel({
  focusedCity,
  nextTarget,
  loading,
  selectedBlock,
  refreshTick,
  onClearBlock,
}: Props) {
  const [detailState, setDetailState] = useState<DetailState>({ kind: "idle" });
  const cityId = selectedBlock?.cityId ?? null;
  const squareId = selectedBlock?.id ?? null;

  useEffect(() => {
    if (cityId === null || squareId === null) {
      setDetailState({ kind: "idle" });
      return;
    }
    const controller = new AbortController();
    setDetailState((prev) =>
      prev.kind === "loaded" && prev.data.cityId === cityId && prev.data.id === squareId ? prev : { kind: "loading" },
    );
    void fetchSquareDetail(cityId, squareId, controller.signal)
      .then((data) => setDetailState({ kind: "loaded", data }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setDetailState({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [cityId, squareId, refreshTick]);

  if (selectedBlock !== null) {
    const loaded =
      detailState.kind === "loaded" &&
      detailState.data.cityId === selectedBlock.cityId &&
      detailState.data.id === selectedBlock.id
        ? detailState.data
        : null;
    const leads = selectedBlock.accepted + selectedBlock.submitted;
    const totalPlaces = leads + selectedBlock.duplicate;

    return (
      <aside className="inspector">
        <div className="inspector-head">
          <div>
            <div className="inspector-eyebrow">
              {selectedBlock.cityName} · {formatSquareSize(selectedBlock.sizeM)}
            </div>
            <h2 className="inspector-title">
              <code>{selectedBlock.id}</code>
            </h2>
          </div>
          <button type="button" className="ghost-btn" onClick={onClearBlock}>
            City overview
          </button>
        </div>

        <div className="pill-row">
          <span className={`badge badge-sq-${selectedBlock.status}`}>
            {selectedBlock.status === "untouched" ? "left" : selectedBlock.status}
          </span>
          {selectedBlock.isNext && <span className="badge badge-next">next square</span>}
          {loaded?.isCentre === true && <span className="badge badge-muted">city centre</span>}
        </div>

        <dl className="kv-grid">
          <div>
            <dt>Leads</dt>
            <dd>
              {leads} ({selectedBlock.submitted} sub, {selectedBlock.accepted} acc)
            </dd>
          </div>
          <div>
            <dt>Duplicates</dt>
            <dd>{selectedBlock.duplicate}</dd>
          </div>
          <div>
            <dt>Searches</dt>
            <dd>{selectedBlock.searchCount}</dd>
          </div>
          <div>
            <dt>Updated</dt>
            <dd>{formatTime(loaded?.updatedAt ?? selectedBlock.updatedAt)}</dd>
          </div>
        </dl>

        {loaded !== null && loaded.note !== null && (
          <section className="inspector-section">
            <h3>Note</h3>
            <p className="note-box">{loaded.note}</p>
          </section>
        )}

        <section className="inspector-section">
          <h3>Bounds</h3>
          <div className="mono-small">
            S {selectedBlock.bbox.south.toFixed(5)}, W {selectedBlock.bbox.west.toFixed(5)}
            <br />
            N {selectedBlock.bbox.north.toFixed(5)}, E {selectedBlock.bbox.east.toFixed(5)}
          </div>
        </section>

        {detailState.kind === "loading" && loaded === null ? (
          <p className="quiet-text">Loading square details...</p>
        ) : detailState.kind === "error" ? (
          <p className="error-text">{detailState.message}</p>
        ) : loaded !== null ? (
          <>
            <section className="inspector-section">
              <h3>Searches ({loaded.searches.length})</h3>
              {loaded.searches.length === 0 ? (
                <p className="quiet-text">No searches recorded on this square yet.</p>
              ) : (
                <div className="search-list">
                  {loaded.searches.map((search, index) => (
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
              <h3>Places ({totalPlaces})</h3>
              {loaded.places.length === 0 ? (
                <p className="quiet-text">No strict places recorded inside this square.</p>
              ) : (
                <div className="place-list">
                  {loaded.places.map((place) => (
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
              )}
            </section>
          </>
        ) : null}
      </aside>
    );
  }

  if (focusedCity === null) {
    return (
      <aside className="inspector">
        <div className="empty-state">{loading ? "Loading California blocks..." : "Click any city or block on the map."}</div>
      </aside>
    );
  }

  return <CitySummaryCard city={focusedCity} nextTarget={nextTarget} />;
}

function CitySummaryCard({
  city,
  nextTarget,
}: {
  readonly city: CitySummary;
  readonly nextTarget: NextTarget | null;
}) {
  const leads = totalLeads(city.places);
  const totalLeaves = city.counts.done + city.counts.empty + city.counts.open + city.counts.untouched;
  const nextSquareId = nextTarget !== null && nextTarget.cityId === city.id ? nextTarget.squareId : null;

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
        {nextSquareId !== null && (
          <div>
            <dt>Next square</dt>
            <dd>
              <code>{nextSquareId}</code>
            </dd>
          </div>
        )}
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

      <p className="quiet-text hint-text">Click any block on the map to inspect its searches and found businesses.</p>
    </aside>
  );
}
