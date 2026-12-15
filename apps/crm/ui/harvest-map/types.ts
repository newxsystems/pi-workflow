// Client types and authenticated fetch helpers for the Harvest Map API under `/app/harvest/api/`.

export type LatLng = { readonly lat: number; readonly lng: number };
export type Bbox = { readonly south: number; readonly west: number; readonly north: number; readonly east: number };
export type CityLifecycle = "done" | "active" | "pending";
export type LeafStatus = "done" | "empty" | "open" | "untouched";
export type Verdict = "accepted" | "submitted" | "duplicate";

export type PlaceCounts = {
  readonly accepted: number;
  readonly submitted: number;
  readonly duplicate: number;
};

export type CoverageStats = {
  readonly crawledPct: number;
  readonly donePct: number;
  readonly emptyPct: number;
  readonly openPct: number;
  readonly untouchedPct: number;
};

export type GridCounts = {
  readonly done: number;
  readonly empty: number;
  readonly open: number;
  readonly split: number;
  readonly untouched: number;
};

export type CityOverviewItem = {
  readonly id: string;
  readonly name: string;
  readonly kind: "city" | "cdp";
  readonly population: number;
  readonly landKm2: number;
  readonly status: CityLifecycle;
  readonly started: boolean;
  readonly note: string | null;
  readonly updatedAt: string | null;
  readonly grid: { readonly rows: number; readonly cols: number; readonly baseCount: number };
  readonly counts: GridCounts;
  readonly coverage: CoverageStats;
  readonly places: PlaceCounts;
};

export type CitySummary = CityOverviewItem & {
  readonly centre: LatLng;
  readonly bbox: Bbox;
};

export type HarvestTotals = {
  readonly cities: number;
  readonly citiesDone: number;
  readonly citiesStarted: number;
  readonly accepted: number;
  readonly submitted: number;
  readonly duplicate: number;
  readonly squaresDone: number;
  readonly squaresEmpty: number;
  readonly squaresOpen: number;
  readonly squaresSplit: number;
};

export type CitiesResponse = {
  readonly generatedAt: string;
  readonly activeCityId: string | null;
  readonly totals: HarvestTotals;
  readonly cities: readonly CityOverviewItem[];
};

export type SearchView = {
  readonly keyword: string;
  readonly depth: number;
  readonly rows: number;
  readonly inside: number;
  readonly newInside: number;
  readonly dense: boolean;
  readonly at: string;
};

export type LeafSquareView = {
  readonly id: string;
  readonly depth: number;
  readonly sizeM: number;
  readonly bbox: Bbox;
  readonly centre: LatLng;
  readonly status: LeafStatus;
  readonly isNext: boolean;
  readonly isCentre: boolean;
  readonly note: string | null;
  readonly updatedAt: string | null;
  readonly searches: readonly SearchView[];
  readonly places: PlaceCounts;
};

export type CityDetailResponse = {
  readonly generatedAt: string;
  readonly city: CitySummary;
  readonly centreSquare: string | null;
  readonly nextSquare: string | null;
  readonly squares: readonly LeafSquareView[];
};

export type SquarePlaceSummary = {
  readonly placeId: string;
  readonly name: string;
  readonly category: string;
  readonly verdict: Verdict;
  readonly website: string;
  readonly address: string;
  readonly link: string;
  readonly runKey: string;
  readonly reason: string | null;
  readonly companyId: string | null;
  readonly firstSeen: string;
};

export type SquarePlacesResponse = {
  readonly cityId: string;
  readonly squareId: string;
  readonly places: readonly SquarePlaceSummary[];
};

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    headers: { accept: "application/json" },
    credentials: "same-origin",
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) {
    let message = `HTTP ${String(response.status)}`;
    try {
      const body = (await response.json()) as { error?: unknown }; // error payload from server is JSON
      if (typeof body.error === "string" && body.error !== "") message = body.error;
    } catch {
      // Keep status message when error body is not JSON.
    }
    throw new ApiError(response.status, message);
  }
  return (await response.json()) as T; // response shape matches /app/harvest/api routes
}

export function fetchCities(signal?: AbortSignal): Promise<CitiesResponse> {
  return getJson<CitiesResponse>("/app/harvest/api/cities", signal);
}

export function fetchCityDetail(cityId: string, signal?: AbortSignal): Promise<CityDetailResponse> {
  return getJson<CityDetailResponse>(`/app/harvest/api/cities/${encodeURIComponent(cityId)}`, signal);
}

export function fetchSquarePlaces(
  cityId: string,
  squareId: string,
  signal?: AbortSignal,
): Promise<SquarePlacesResponse> {
  const params = new URLSearchParams({ square: squareId });
  return getJson<SquarePlacesResponse>(
    `/app/harvest/api/cities/${encodeURIComponent(cityId)}/places?${params.toString()}`,
    signal,
  );
}

export function formatSquareSize(sizeM: number): string {
  return sizeM >= 1_000 ? `${String(sizeM / 1_000)} km` : `${String(sizeM)} m`;
}

export function formatTime(iso: string | null): string {
  if (iso === null || iso === "") return "—";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function totalLeads(places: PlaceCounts): number {
  return places.accepted + places.submitted;
}
