// Interactive Leaflet map drawing all California crawl blocks at once, with instant city panning and selection overlays.
import { useEffect, useRef, useState } from "react";
import * as L from "leaflet";
import {
  formatSquareSize,
  type Bbox,
  type CitySummary,
  type HarvestTotals,
  type LeafStatus,
  type MapBlock,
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

const CALIFORNIA_BOUNDS: Bbox = { south: 32.5, west: -124.5, north: 42.0, east: -114.1 };

export type PanRequest = {
  readonly bbox: Bbox;
  readonly seq: number;
  readonly maxZoom?: number;
};

type Props = {
  readonly blocks: readonly MapBlock[];
  readonly totals: HarvestTotals | null;
  readonly focusedCity: CitySummary | null;
  readonly nextBlock: MapBlock | null;
  readonly selectedBlock: MapBlock | null;
  readonly panRequest: PanRequest | null;
  readonly onSelectBlock: (block: MapBlock | null) => void;
  readonly onJumpToNext: () => void;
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

export function MapView({
  blocks,
  totals,
  focusedCity,
  nextBlock,
  selectedBlock,
  panRequest,
  onSelectBlock,
  onJumpToNext,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const gridRendererRef = useRef<L.Canvas | null>(null);
  const overlayRendererRef = useRef<L.SVG | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const gridLayerRef = useRef<L.LayerGroup | null>(null);
  const focusLayerRef = useRef<L.LayerGroup | null>(null);
  const selectionLayerRef = useRef<L.LayerGroup | null>(null);
  const lastPanSeqRef = useRef<number>(0);
  const onSelectRef = useRef(onSelectBlock);
  onSelectRef.current = onSelectBlock;

  const [basemap, setBasemap] = useState<BasemapId>(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches ? "osm-dark" : "osm-light",
  );
  const [visible, setVisible] = useState<StatusVisibility>(DEFAULT_VISIBILITY);

  // Initialize Leaflet map and its three layer groups once.
  useEffect(() => {
    const element = containerRef.current;
    if (element === null) return;
    const gridRenderer = L.canvas({ padding: 0.5 });
    const overlayRenderer = L.svg();
    const map = L.map(element, {
      center: [36.7783, -119.4179],
      zoom: 6,
      renderer: gridRenderer,
    });
    L.control.scale({ imperial: false, metric: true, position: "bottomleft" }).addTo(map);
    // Add the canvas grid layer first, then the SVG highlight layers so outlines always paint on top.
    gridRenderer.addTo(map);
    overlayRenderer.addTo(map);
    const gridLayer = L.layerGroup().addTo(map);
    const focusLayer = L.layerGroup().addTo(map);
    const selectionLayer = L.layerGroup().addTo(map);
    map.on("click", () => onSelectRef.current(null));

    mapRef.current = map;
    gridRendererRef.current = gridRenderer;
    overlayRendererRef.current = overlayRenderer;
    focusLayerRef.current = focusLayer;
    gridLayerRef.current = gridLayer;
    selectionLayerRef.current = selectionLayer;

    const resizeObserver = new ResizeObserver(() => map.invalidateSize());
    resizeObserver.observe(element);

    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      gridRendererRef.current = null;
      overlayRendererRef.current = null;
      tileRef.current = null;
      gridLayerRef.current = null;
      focusLayerRef.current = null;
      selectionLayerRef.current = null;
    };
  }, []);

  // Swap basemap tiles.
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

  // Move viewport when the user picks a city, clicks Next, or on initial load.
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || panRequest === null || panRequest.seq === lastPanSeqRef.current) return;
    lastPanSeqRef.current = panRequest.seq;
    fitBbox(map, panRequest.bbox, panRequest.maxZoom);
  }, [panRequest]);

  // Draw all blocks across California; does not rebuild on city focus or square click.
  useEffect(() => {
    const gridLayer = gridLayerRef.current;
    const renderer = gridRendererRef.current;
    if (gridLayer === null || renderer === null) return;
    gridLayer.clearLayers();
    if (blocks.length === 0) return;

    const dark = BASEMAPS[basemap].darkOverlay === true;
    // Draw untouched blocks first, then empty, done, open, and next on top so crawled blocks always stand out.
    const ordered = blocks
      .filter((block) => visible[block.status])
      .sort((a, b) => drawOrder(a) - drawOrder(b));

    for (const block of ordered) {
      const rect = L.rectangle(
        [
          [block.bbox.south, block.bbox.west],
          [block.bbox.north, block.bbox.east],
        ],
        { ...blockStyle(block, dark), renderer },
      );
      rect.bindTooltip(tooltipText(block), { sticky: true, direction: "top", opacity: 0.96 });
      rect.on("click", (event) => {
        L.DomEvent.stopPropagation(event);
        onSelectRef.current(block);
      });
      rect.addTo(gridLayer);
    }
  }, [blocks, visible, basemap]);

  // Highlight the focused city's boundary without redrawing all blocks.
  useEffect(() => {
    const focusLayer = focusLayerRef.current;
    const renderer = overlayRendererRef.current;
    if (focusLayer === null || renderer === null) return;
    focusLayer.clearLayers();
    if (focusedCity === null) return;
    const dark = BASEMAPS[basemap].darkOverlay === true;
    const { bbox } = focusedCity;
    L.rectangle(
      [
        [bbox.south, bbox.west],
        [bbox.north, bbox.east],
      ],
      {
        color: dark ? "#e4e4e7" : "#3f3f46",
        weight: 1.75,
        dashArray: "6 6",
        fill: false,
        interactive: false,
        renderer,
      },
    ).addTo(focusLayer);
  }, [focusedCity, basemap]);

  // Highlight the clicked block on its own top layer without redrawing all blocks.
  useEffect(() => {
    const selectionLayer = selectionLayerRef.current;
    const renderer = overlayRendererRef.current;
    if (selectionLayer === null || renderer === null) return;
    selectionLayer.clearLayers();
    if (selectedBlock === null) return;
    const dark = BASEMAPS[basemap].darkOverlay === true;
    const { bbox } = selectedBlock;
    L.rectangle(
      [
        [bbox.south, bbox.west],
        [bbox.north, bbox.east],
      ],
      {
        color: dark ? "#facc15" : "#1d4ed8",
        weight: 3,
        opacity: 1,
        fill: false,
        interactive: false,
        renderer,
      },
    ).addTo(selectionLayer);
  }, [selectedBlock, basemap]);

  const toggleStatus = (status: LeafStatus): void => {
    setVisible((prev) => ({ ...prev, [status]: !prev[status] }));
  };

  const handleFitCity = (): void => {
    if (mapRef.current !== null && focusedCity !== null) fitBbox(mapRef.current, focusedCity.bbox);
  };

  const handleFitState = (): void => {
    if (mapRef.current !== null) fitBbox(mapRef.current, CALIFORNIA_BOUNDS);
  };

  const handleJumpNext = (): void => {
    if (nextBlock === null) return;
    setVisible((prev) => (prev[nextBlock.status] ? prev : { ...prev, [nextBlock.status]: true }));
    onJumpToNext();
  };

  return (
    <div className={`map-stage ${BASEMAPS[basemap].darkTiles === true ? "map-dark-tiles" : ""}`}>
      <div ref={containerRef} className="map-canvas" />
      <div className="map-controls-top">
        <div className="map-pill-group" role="group" aria-label="Filter blocks by status">
          {STATUS_LABELS.map(({ status, label }) => {
            const count = statusCount(totals, status);
            return (
              <button
                key={status}
                type="button"
                className={`legend-toggle ${visible[status] ? "is-on" : "is-off"}`}
                onClick={() => toggleStatus(status)}
              >
                <span className={`swatch swatch-${status}`} />
                <span>{label}</span>
                <span className="legend-count">{count.toLocaleString()}</span>
              </button>
            );
          })}
          {nextBlock !== null && (
            <button type="button" className="legend-toggle next-jump" onClick={handleJumpNext}>
              <span className="swatch swatch-next" />
              <span>
                Next: {nextBlock.cityName} · {nextBlock.id}
              </span>
            </button>
          )}
        </div>
        <div className="map-pill-group">
          <button type="button" className="map-action-btn" onClick={handleFitState}>
            All CA
          </button>
          {focusedCity !== null && (
            <button type="button" className="map-action-btn" onClick={handleFitCity}>
              Fit {focusedCity.name}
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

function fitBbox(map: L.Map, bbox: Bbox, maxZoom?: number): void {
  map.fitBounds(
    [
      [bbox.south, bbox.west],
      [bbox.north, bbox.east],
    ],
    { padding: [28, 28], ...(maxZoom === undefined ? {} : { maxZoom }) },
  );
}

function statusCount(totals: HarvestTotals | null, status: LeafStatus): number {
  if (totals === null) return 0;
  if (status === "done") return totals.squaresDone;
  if (status === "open") return totals.squaresOpen;
  if (status === "empty") return totals.squaresEmpty;
  return totals.squaresUntouched;
}

function drawOrder(block: MapBlock): number {
  if (block.isNext) return 40;
  if (block.status === "open") return 30;
  if (block.status === "done") return 20;
  if (block.status === "empty") return 10;
  return 0;
}

function blockStyle(block: MapBlock, dark: boolean): L.PathOptions {
  const leads = block.accepted + block.submitted;
  let color = dark ? "#64748b" : "#94a3b8";
  let fillColor = dark ? "#475569" : "#94a3b8";
  let fillOpacity = dark ? 0.08 : 0.06;
  let weight = 0.85;
  let dashArray: string | undefined = "3 3";

  if (block.status === "done") {
    color = dark ? "#34d399" : "#15803d";
    fillColor = dark ? "#10b981" : "#22c55e";
    fillOpacity = leads > 0 ? 0.44 : 0.24;
    weight = 1.25;
    dashArray = undefined;
  } else if (block.status === "empty") {
    color = dark ? "#94a3b8" : "#64748b";
    fillColor = dark ? "#64748b" : "#94a3b8";
    fillOpacity = 0.22;
    weight = 1;
    dashArray = undefined;
  } else if (block.status === "open") {
    color = dark ? "#fb923c" : "#d97706";
    fillColor = "#f59e0b";
    fillOpacity = 0.36;
    weight = 1.75;
    dashArray = undefined;
  }

  if (block.isNext) {
    color = "#ef4444";
    weight = 2.75;
    dashArray = undefined;
  }

  return {
    color,
    fillColor,
    fillOpacity,
    weight,
    opacity: block.isNext ? 1 : 0.82,
    ...(dashArray === undefined ? {} : { dashArray }),
  };
}

function tooltipText(block: MapBlock): string {
  const leads = block.accepted + block.submitted;
  const status = block.isNext ? `${block.status} · NEXT` : block.status === "untouched" ? "left" : block.status;
  const parts = [
    `${escapeHtml(block.cityName)} · ${block.id} (${formatSquareSize(block.sizeM)})`,
    status,
    `${String(block.searchCount)} searches`,
    `${String(leads)} leads`,
  ];
  if (block.duplicate > 0) parts.push(`${String(block.duplicate)} dup`);
  return parts.join(" · ");
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
