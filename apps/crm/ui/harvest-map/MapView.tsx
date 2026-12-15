// Interactive Leaflet map drawing one city's crawled, open, empty, next and remaining grid squares on free tiles.
import { useEffect, useRef, useState } from "react";
import * as L from "leaflet";
import {
  formatSquareSize,
  totalLeads,
  type CityDetailResponse,
  type LeafSquareView,
  type LeafStatus,
} from "./types.ts";

type BasemapId = "osm-light" | "osm-dark" | "esri-gray" | "esri-sat";

type BasemapDef = {
  readonly label: string;
  readonly url: string;
  readonly attribution: string;
  readonly maxZoom: number;
  readonly darkTiles?: boolean;
  readonly darkOverlay?: boolean;
};

const BASEMAPS: Record<BasemapId, BasemapDef> = {
  "osm-light": {
    label: "Light",
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
  },
  "osm-dark": {
    label: "Dark",
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
    darkTiles: true,
    darkOverlay: true,
  },
  "esri-gray": {
    label: "Gray",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri",
    maxZoom: 16,
  },
  "esri-sat": {
    label: "Satellite",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri",
    maxZoom: 19,
    darkOverlay: true,
  },
};

type Props = {
  readonly detail: CityDetailResponse | null;
  readonly selectedSquareId: string | null;
  readonly onSelectSquare: (squareId: string | null) => void;
};

type StatusVisibility = Record<LeafStatus, boolean>;

const DEFAULT_VISIBILITY: StatusVisibility = {
  done: true,
  empty: true,
  open: true,
  untouched: true,
};

const STATUS_LABELS: readonly { readonly status: LeafStatus; readonly label: string }[] = [
  { status: "done", label: "Done" },
  { status: "open", label: "Open" },
  { status: "empty", label: "Empty" },
  { status: "untouched", label: "Left" },
];

export function MapView({ detail, selectedSquareId, onSelectSquare }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const gridLayerRef = useRef<L.LayerGroup | null>(null);
  const outlineLayerRef = useRef<L.LayerGroup | null>(null);
  const fittedCityRef = useRef<string | null>(null);
  const onSelectRef = useRef(onSelectSquare);
  onSelectRef.current = onSelectSquare;

  const [basemap, setBasemap] = useState<BasemapId>(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches ? "osm-dark" : "osm-light",
  );
  const [visible, setVisible] = useState<StatusVisibility>(DEFAULT_VISIBILITY);

  // Initialize Leaflet map once.
  useEffect(() => {
    const element = containerRef.current;
    if (element === null) return;
    const map = L.map(element, {
      center: [36.7783, -119.4179],
      zoom: 6,
      preferCanvas: true,
    });
    L.control.scale({ imperial: false, metric: true, position: "bottomleft" }).addTo(map);
    const outlineLayer = L.layerGroup().addTo(map);
    const gridLayer = L.layerGroup().addTo(map);
    map.on("click", () => onSelectRef.current(null));

    mapRef.current = map;
    outlineLayerRef.current = outlineLayer;
    gridLayerRef.current = gridLayer;

    const resizeObserver = new ResizeObserver(() => map.invalidateSize());
    resizeObserver.observe(element);

    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      tileRef.current = null;
      gridLayerRef.current = null;
      outlineLayerRef.current = null;
    };
  }, []);

  // Swap tile layer when the user switches basemaps.
  useEffect(() => {
    const map = mapRef.current;
    if (map === null) return;
    if (tileRef.current !== null) tileRef.current.remove();
    const spec = BASEMAPS[basemap];
    const layer = L.tileLayer(spec.url, {
      attribution: spec.attribution,
      maxZoom: spec.maxZoom,
    });
    layer.addTo(map);
    tileRef.current = layer;
  }, [basemap]);

  // Fit viewport when switching to a different city (never on background refreshes of the same city).
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || detail === null) return;
    if (fittedCityRef.current === detail.city.id) return;
    fittedCityRef.current = detail.city.id;
    fitCity(map, detail);
  }, [detail]);

  // Draw city boundary guide and leaf squares whenever data, visibility, selection or basemap changes.
  useEffect(() => {
    const gridLayer = gridLayerRef.current;
    const outlineLayer = outlineLayerRef.current;
    if (gridLayer === null || outlineLayer === null) return;
    gridLayer.clearLayers();
    outlineLayer.clearLayers();
    if (detail === null) return;

    const dark = BASEMAPS[basemap].darkOverlay === true;
    const { bbox } = detail.city;
    L.rectangle(
      [
        [bbox.south, bbox.west],
        [bbox.north, bbox.east],
      ],
      {
        color: dark ? "#a1a1aa" : "#52525b",
        weight: 1.5,
        dashArray: "6 6",
        fill: false,
        interactive: false,
      },
    ).addTo(outlineLayer);

    // Draw untouched squares first, then empty, done, open, next, and selected on top so highlights stay sharp.
    const ordered = [...detail.squares]
      .filter((square) => visible[square.status])
      .sort((a, b) => drawOrder(a, selectedSquareId) - drawOrder(b, selectedSquareId));

    for (const square of ordered) {
      const selected = square.id === selectedSquareId;
      const style = squareStyle(square, selected, dark);
      const rect = L.rectangle(
        [
          [square.bbox.south, square.bbox.west],
          [square.bbox.north, square.bbox.east],
        ],
        style,
      );
      rect.bindTooltip(tooltipText(square), { sticky: true, direction: "top", opacity: 0.96 });
      rect.on("click", (event) => {
        L.DomEvent.stopPropagation(event);
        onSelectRef.current(square.id);
      });
      rect.addTo(gridLayer);
    }
  }, [detail, visible, selectedSquareId, basemap]);

  const toggleStatus = (status: LeafStatus): void => {
    setVisible((prev) => ({ ...prev, [status]: !prev[status] }));
  };

  const handleFitCity = (): void => {
    if (mapRef.current !== null && detail !== null) fitCity(mapRef.current, detail);
  };

  const handleFocusNext = (): void => {
    if (mapRef.current === null || detail === null || detail.nextSquare === null) return;
    const target = detail.squares.find((square) => square.id === detail.nextSquare);
    if (target === undefined) return;
    setVisible((prev) => (prev[target.status] ? prev : { ...prev, [target.status]: true }));
    mapRef.current.fitBounds(
      [
        [target.bbox.south, target.bbox.west],
        [target.bbox.north, target.bbox.east],
      ],
      { padding: [80, 80], maxZoom: 15 },
    );
    onSelectSquare(target.id);
  };

  return (
    <div className={`map-stage ${BASEMAPS[basemap].darkTiles === true ? "map-dark-tiles" : ""}`}>
      <div ref={containerRef} className="map-canvas" />
      <div className="map-controls-top">
        <div className="map-pill-group" role="group" aria-label="Filter squares by status">
          {STATUS_LABELS.map(({ status, label }) => {
            const count = detail === null ? 0 : detail.city.counts[status];
            return (
              <button
                key={status}
                type="button"
                className={`legend-toggle ${visible[status] ? "is-on" : "is-off"}`}
                onClick={() => toggleStatus(status)}
              >
                <span className={`swatch swatch-${status}`} />
                <span>{label}</span>
                <span className="legend-count">{count}</span>
              </button>
            );
          })}
          {detail !== null && detail.nextSquare !== null && (
            <button type="button" className="legend-toggle next-jump" onClick={handleFocusNext}>
              <span className="swatch swatch-next" />
              <span>Next: {detail.nextSquare}</span>
            </button>
          )}
        </div>
        <div className="map-pill-group">
          {detail !== null && (
            <button type="button" className="map-action-btn" onClick={handleFitCity}>
              Fit city
            </button>
          )}
          {(["osm-light", "osm-dark", "esri-gray", "esri-sat"] as const).map((id) => (
            <button
              key={id}
              type="button"
              className={`map-action-btn ${basemap === id ? "is-active" : ""}`}
              onClick={() => setBasemap(id)}
            >
              {BASEMAPS[id].label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function fitCity(map: L.Map, detail: CityDetailResponse): void {
  const { bbox } = detail.city;
  map.fitBounds(
    [
      [bbox.south, bbox.west],
      [bbox.north, bbox.east],
    ],
    { padding: [28, 28] },
  );
}

function drawOrder(square: LeafSquareView, selectedId: string | null): number {
  if (square.id === selectedId) return 50;
  if (square.isNext) return 40;
  if (square.status === "open") return 30;
  if (square.status === "done") return 20;
  if (square.status === "empty") return 10;
  return 0;
}

function squareStyle(square: LeafSquareView, selected: boolean, dark: boolean): L.PathOptions {
  const leads = totalLeads(square.places);
  let color = dark ? "#64748b" : "#94a3b8";
  let fillColor = dark ? "#475569" : "#94a3b8";
  let fillOpacity = dark ? 0.08 : 0.06;
  let weight = 1;
  let dashArray: string | undefined = "3 3";

  if (square.status === "done") {
    color = dark ? "#34d399" : "#15803d";
    fillColor = dark ? "#10b981" : "#22c55e";
    fillOpacity = leads > 0 ? 0.44 : 0.24;
    weight = 1.25;
    dashArray = undefined;
  } else if (square.status === "empty") {
    color = dark ? "#94a3b8" : "#64748b";
    fillColor = dark ? "#64748b" : "#94a3b8";
    fillOpacity = 0.22;
    weight = 1;
    dashArray = undefined;
  } else if (square.status === "open") {
    color = dark ? "#fb923c" : "#d97706";
    fillColor = dark ? "#f59e0b" : "#f59e0b";
    fillOpacity = 0.36;
    weight = 1.75;
    dashArray = undefined;
  }

  if (square.isNext) {
    color = "#ef4444";
    weight = 2.75;
    dashArray = undefined;
  }
  if (selected) {
    color = dark ? "#facc15" : "#1d4ed8";
    weight = 3;
    dashArray = undefined;
  }

  return {
    color,
    fillColor,
    fillOpacity,
    weight,
    opacity: selected || square.isNext ? 1 : 0.85,
    ...(dashArray === undefined ? {} : { dashArray }),
  };
}

function tooltipText(square: LeafSquareView): string {
  const leads = totalLeads(square.places);
  const status = square.isNext ? `${square.status} · NEXT` : square.status === "untouched" ? "left" : square.status;
  const parts = [
    `${square.id} (${formatSquareSize(square.sizeM)})`,
    status,
    `${String(square.searches.length)} searches`,
    `${String(leads)} leads`,
  ];
  if (square.places.duplicate > 0) parts.push(`${String(square.places.duplicate)} dup`);
  return parts.join(" · ");
}
