// The harvest's geometry: a city's 4 km grid, square ids, their bboxes, splits and whether a point lies in one.
import { readFile } from "node:fs/promises";

export type LatLng = { readonly lat: number; readonly lng: number };

export type Bbox = { readonly south: number; readonly west: number; readonly north: number; readonly east: number };

/** One entry of `cities-ca.json`: a California place of 10,000 people or more, largest first. */
export type City = {
  readonly id: string;
  readonly name: string;
  readonly kind: "city" | "cdp";
  readonly population: number;
  readonly centre: LatLng;
  readonly bbox: Bbox;
  readonly landKm2: number;
};

/** A city's base grid: 4 km squares laid from the bbox's south-west corner. */
export type Grid = {
  readonly latStep: number;
  readonly lngStep: number;
  readonly rows: number;
  readonly cols: number;
};

export type Square = { readonly id: string; readonly depth: number; readonly bbox: Bbox };

/** 4 km, 2 km, 1 km, 500 m: three splits reach the smallest square. */
export const MAX_DEPTH = 3;

const SQUARE_KM = 4;
const KM_PER_DEGREE = 111.32;

const parsed: unknown = JSON.parse(await readFile(new URL("./cities-ca.json", import.meta.url), "utf8"));
if (!Array.isArray(parsed)) throw new Error("cities-ca.json must be an array of cities");
// The file comes with the app, built from TIGER 2024 boundaries and the 2020 census; its shape is fixed.
const CITIES = parsed as readonly City[];

/** Every city the harvest works, in the file's order (largest first). */
export function cities(): readonly City[] {
  return CITIES;
}

export function gridOf(city: City): Grid {
  const midLat = ((city.bbox.south + city.bbox.north) / 2) * (Math.PI / 180);
  const heightKm = (city.bbox.north - city.bbox.south) * KM_PER_DEGREE;
  const widthKm = (city.bbox.east - city.bbox.west) * KM_PER_DEGREE * Math.cos(midLat);
  return {
    latStep: SQUARE_KM / KM_PER_DEGREE,
    lngStep: SQUARE_KM / (KM_PER_DEGREE * Math.cos(midLat)),
    rows: Math.max(1, Math.ceil(heightKm / SQUARE_KM)),
    cols: Math.max(1, Math.ceil(widthKm / SQUARE_KM)),
  };
}

const SQUARE_ID = /^r(\d+)c(\d+)((?:\/[0-3]){0,3})$/;

/**
 * One square of a city by id: a base square `r<row>c<col>`, row 0 in the south and column 0 in the west, plus one
 * `/0` to `/3` per split (south-west, south-east, north-west, north-east). An id outside the grid is undefined.
 */
export function squareOf(city: City, id: string): Square | undefined {
  const match = SQUARE_ID.exec(id);
  if (match === null) return undefined;
  const row = Number(match[1] ?? "");
  const col = Number(match[2] ?? "");
  const path = (match[3] ?? "").split("/").filter((part) => part !== "").map(Number);
  const grid = gridOf(city);
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return undefined;
  if (row >= grid.rows || col >= grid.cols) return undefined;
  let bbox: Bbox = {
    south: city.bbox.south + row * grid.latStep,
    west: city.bbox.west + col * grid.lngStep,
    north: city.bbox.south + (row + 1) * grid.latStep,
    east: city.bbox.west + (col + 1) * grid.lngStep,
  };
  for (const quarter of path) {
    const midLat = (bbox.south + bbox.north) / 2;
    const midLng = (bbox.west + bbox.east) / 2;
    const north = quarter >= 2;
    const east = quarter === 1 || quarter === 3;
    bbox = {
      south: north ? midLat : bbox.south,
      north: north ? bbox.north : midLat,
      west: east ? midLng : bbox.west,
      east: east ? bbox.east : midLng,
    };
  }
  return { id, depth: path.length, bbox };
}

/** The four children a split makes, in the order south-west, south-east, north-west, north-east. */
export function childIds(square: Square): readonly [string, string, string, string] {
  return [`${square.id}/0`, `${square.id}/1`, `${square.id}/2`, `${square.id}/3`];
}

export function centreOf(square: Square): LatLng {
  return {
    lat: (square.bbox.south + square.bbox.north) / 2,
    lng: (square.bbox.west + square.bbox.east) / 2,
  };
}

/** South and west edges belong to the square, north and east to the neighbour; so one point has one square. */
export function contains(square: Square, point: LatLng): boolean {
  return point.lat >= square.bbox.south
    && point.lat < square.bbox.north
    && point.lng >= square.bbox.west
    && point.lng < square.bbox.east;
}

/** Which child of `square` holds `point`: 0 south-west, 1 south-east, 2 north-west, 3 north-east. */
export function quadrantOf(square: Square, point: LatLng): 0 | 1 | 2 | 3 {
  const north = point.lat >= (square.bbox.south + square.bbox.north) / 2;
  const east = point.lng >= (square.bbox.west + square.bbox.east) / 2;
  if (north) return east ? 3 : 2;
  return east ? 1 : 0;
}

/** The base square that holds a point of the city, with the bbox's north and east edges on the last row and column. */
export function baseSquareId(city: City, point: LatLng): string | undefined {
  const { south, west, north, east } = city.bbox;
  if (point.lat < south || point.lat > north || point.lng < west || point.lng > east) return undefined;
  const grid = gridOf(city);
  const row = Math.min(grid.rows - 1, Math.floor((point.lat - south) / grid.latStep));
  const col = Math.min(grid.cols - 1, Math.floor((point.lng - west) / grid.lngStep));
  return `r${row}c${col}`;
}
