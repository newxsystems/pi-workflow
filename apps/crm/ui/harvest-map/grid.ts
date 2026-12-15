// Expands every city's deterministic 4 km base grid and recorded splits into leaf blocks for the statewide map.
import {
  blockKey,
  type Bbox,
  type CitySummary,
  type LeafStatus,
  type MapBlock,
  type MapResponse,
  type RecordedSquareSummary,
} from "./types.ts";

const MAX_DEPTH = 3;

/** Builds all leaf blocks across every California city using the same grid geometry as `apps/crm/harvest/geometry.ts`. */
export function expandAllBlocks(data: MapResponse | null): MapBlock[] {
  if (data === null) return [];
  const recordedByCity = new Map<string, Map<string, RecordedSquareSummary>>();
  for (const row of data.recorded) {
    let cityMap = recordedByCity.get(row.cityId);
    if (cityMap === undefined) {
      cityMap = new Map<string, RecordedSquareSummary>();
      recordedByCity.set(row.cityId, cityMap);
    }
    cityMap.set(row.id, row);
  }

  const nextKey = data.nextTarget === null ? null : blockKey(data.nextTarget.cityId, data.nextTarget.squareId);
  const blocks: MapBlock[] = [];

  for (const city of data.cities) {
    const cityRecorded = recordedByCity.get(city.id);
    expandCityBlocks(city, cityRecorded, nextKey, blocks);
  }

  return blocks;
}

function expandCityBlocks(
  city: CitySummary,
  recorded: ReadonlyMap<string, RecordedSquareSummary> | undefined,
  nextKey: string | null,
  out: MapBlock[],
): void {
  const { grid, bbox } = city;
  const walk = (id: string, depth: number, rect: Bbox): void => {
    const row = recorded?.get(id);
    if (row !== undefined && row.status === "split" && depth < MAX_DEPTH) {
      const midLat = (rect.south + rect.north) / 2;
      const midLng = (rect.west + rect.east) / 2;
      walk(`${id}/0`, depth + 1, { south: rect.south, west: rect.west, north: midLat, east: midLng });
      walk(`${id}/1`, depth + 1, { south: rect.south, west: midLng, north: midLat, east: rect.east });
      walk(`${id}/2`, depth + 1, { south: midLat, west: rect.west, north: rect.north, east: midLng });
      walk(`${id}/3`, depth + 1, { south: midLat, west: midLng, north: rect.north, east: rect.east });
      return;
    }
    const key = blockKey(city.id, id);
    const status: LeafStatus =
      row === undefined ? "untouched" : row.status === "done" || row.status === "empty" ? row.status : "open";
    out.push({
      key,
      cityId: city.id,
      cityName: city.name,
      id,
      depth,
      sizeM: 4_000 / 2 ** depth,
      bbox: rect,
      status,
      isNext: key === nextKey,
      searchCount: row?.searchCount ?? 0,
      accepted: row?.accepted ?? 0,
      submitted: row?.submitted ?? 0,
      duplicate: row?.duplicate ?? 0,
      updatedAt: row?.updatedAt ?? null,
    });
  };

  for (let rowIndex = 0; rowIndex < grid.rows; rowIndex++) {
    const south = bbox.south + rowIndex * grid.latStep;
    const north = bbox.south + (rowIndex + 1) * grid.latStep;
    for (let colIndex = 0; colIndex < grid.cols; colIndex++) {
      const west = bbox.west + colIndex * grid.lngStep;
      const east = bbox.west + (colIndex + 1) * grid.lngStep;
      walk(`r${rowIndex}c${colIndex}`, 0, { south, west, north, east });
    }
  }
}
