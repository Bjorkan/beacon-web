import { useEffect, useRef, useState } from "react";
import type {
  Map as MapLibreMap, GeoJSONSource, ExpressionSpecification,
  FilterSpecification, SymbolLayerSpecification, MapLayerMouseEvent,
} from "maplibre-gl";
import { rasterizeNodeIcon, MAP_ICON_IDS, nodeObserverIconId, nodePollerIconId, SELECTION_RING_ICON_ID, nodeTypeColor } from "./node-icons";
import type { NodeCollection as NodeFC } from "./useMapScene";
import { idleDotTypes } from "./live-map";
import { addMapLayer } from "./map-layers";
import { attachSpiderfy } from "./spiderfy-adapter";
import {
  NODES_SOURCE_ID, NODES_CLUSTER_LAYER_ID, NODES_POINT_LAYER_ID,
  NODES_TELEMETRY_LAYER_ID, NODES_SELECTED_LAYER_ID,
  FOCUS_SOURCE_ID, FOCUS_POINT_LAYER_ID, FOCUS_TELEMETRY_LAYER_ID, FOCUS_SELECTED_LAYER_ID,
  CLUSTER_RADIUS, CLUSTER_MAX_ZOOM, NODES_SOURCE_MAXZOOM,
  NODE_LABEL_MIN_ZOOM, LIVE_DOTS_LAYER_ID, LIVE_LIT_ICON_LAYER_ID,
  LIT_CLICK_MIN_GLOW, LIVE_DOT_OPACITY, LIVE_DOT_RADIUS_STOPS,
  NODE_TYPE_NAMES, NODE_ICON_UNKNOWN, nodeIconId, clusterIconImageExpression,
} from "./types";

const EMPTY_FC: NodeFC = { type: "FeatureCollection", features: [] };
const UNCLUSTERED = ["!", ["has", "point_count"]] as FilterSpecification;
const ALL_DOT_TYPES = idleDotTypes("");
const NAME = ["coalesce", ["get", "name"], ""] as ExpressionSpecification;
const AMBIENT_NAME = ["step", ["zoom"], "", NODE_LABEL_MIN_ZOOM, NAME] as ExpressionSpecification;
const TELEMETRY_OPACITY: ExpressionSpecification = ["case", ["boolean", ["get", "telemetryOld"], false], 0.45, 1];
const DIM_OPACITY = 0.25;

// Icon per device type: pollers get the -poller pip, observers the -observer pip,
// unknown types the fallback ring.
export const ICON_IMAGE: ExpressionSpecification = [
  "match",
  ["get", "nodeTypeName"],
  ...NODE_TYPE_NAMES.flatMap((t) => [
    t,
    [
      "case",
      ["to-boolean", ["get", "isPoller"]],
      nodePollerIconId(t),
      ["to-boolean", ["get", "isObserver"]],
      nodeObserverIconId(t),
      nodeIconId(t),
    ],
  ]),
  NODE_ICON_UNKNOWN,
] as unknown as ExpressionSpecification;


const markerGroups = [
  { source: NODES_SOURCE_ID, point: NODES_POINT_LAYER_ID, telemetry: NODES_TELEMETRY_LAYER_ID, selected: NODES_SELECTED_LAYER_ID, focused: false },
  { source: FOCUS_SOURCE_ID, point: FOCUS_POINT_LAYER_ID, telemetry: FOCUS_TELEMETRY_LAYER_ID, selected: FOCUS_SELECTED_LAYER_ID, focused: true },
] as const;

// Both sources use the same marker definitions. Focus is a presentation role,
// not a different kind of node or a second model of the network.
function addMarkerLayers(map: MapLibreMap, group: typeof markerGroups[number], textColor: string, halo: string, selected: string) {
  const { source, point, telemetry, focused } = group;
  addMapLayer(map, {
    id: point, type: "symbol", source, filter: UNCLUSTERED,
    layout: {
      "icon-image": ICON_IMAGE, "icon-size": 1, "icon-allow-overlap": true,
      "text-field": focused ? NAME : AMBIENT_NAME,
      "text-font": ["Noto Sans Regular"], "text-size": 11,
      "text-offset": [0, 1.2], "text-anchor": "top", "text-optional": true,
    },
    paint: { "text-color": textColor, "text-halo-color": halo, "text-halo-width": 1.3 },
  });
  addMapLayer(map, {
    id: telemetry, type: "symbol", source, minzoom: focused ? 0 : 8,
    filter: ["all", UNCLUSTERED, ["has", "telemetry"]],
    layout: {
      "text-field": ["get", "telemetry"], "text-font": ["Noto Sans Regular"],
      "text-size": 10, "text-offset": [0, 3], "text-padding": 0, "text-anchor": "top",
    },
    paint: { "text-color": textColor, "text-halo-color": halo, "text-halo-width": 1.3, "text-opacity": TELEMETRY_OPACITY },
  });
  // A symbol ring follows the same placement pipeline as its node icon,
  // including pitched terrain; no spiderfy internals or offset copies.
  addMapLayer(map, {
    id: group.selected, type: "symbol", source,
    filter: ["==", ["get", "id"], selected],
    layout: { "icon-image": SELECTION_RING_ICON_ID, "icon-allow-overlap": true, "icon-ignore-placement": true },
  });
  for (const id of [point, telemetry]) {
    map.setPaintProperty(id, "text-color", textColor);
    map.setPaintProperty(id, "text-halo-color", halo);
  }
}

export function useMapNodes(
  mapRef: React.RefObject<MapLibreMap | null>,
  nodeIconResolverRef: React.RefObject<((id: string) => Promise<void>) | null>,
  isReady: boolean,
  geojson: NodeFC,
  isDark: boolean,
  themeKey: string,
  clustered: boolean,
  onSelectNode: (id: string) => void,
  selectedNodeId: string | null,
  live: boolean,
  focus: NodeFC | null,
  resetKey = "",
  dotTypes: string[] = ALL_DOT_TYPES,
  dimAmbient = false,
) {
  const geojsonRef = useRef(geojson);
  const focusRef = useRef(focus ?? EMPTY_FC);
  const onSelectNodeRef = useRef(onSelectNode);
  const selectedNodeIdRef = useRef(selectedNodeId);
  const clusterRef = useRef(clustered);
  useEffect(() => {
    geojsonRef.current = geojson;
    focusRef.current = focus ?? EMPTY_FC;
    onSelectNodeRef.current = onSelectNode;
    selectedNodeIdRef.current = selectedNodeId;
  }, [geojson, focus, onSelectNode, selectedNodeId]);

  // Track device-pixel-ratio so icons re-rasterize at full resolution across a DPR change (e.g.
  // dragging the window to another monitor). A matchMedia(dppx) query fires once then goes stale,
  // so re-arm it on every change.
  const [dpr, setDpr] = useState(() => (typeof window === "undefined" ? 1 : window.devicePixelRatio));
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    let mql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const onChange = () => {
      setDpr(window.devicePixelRatio);
      mql.removeEventListener("change", onChange);
      mql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      mql.addEventListener("change", onChange);
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);


  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isReady) return;
    const textColor = isDark ? "#FAFAFA" : "#18181B";
    const halo = isDark ? "rgba(0,0,0,0.85)" : "rgba(255,255,255,0.92)";
    const source = map.getSource(NODES_SOURCE_ID) as GeoJSONSource | undefined;
    if (!source) {
      map.addSource(NODES_SOURCE_ID, {
        type: "geojson", data: geojsonRef.current,
        maxzoom: NODES_SOURCE_MAXZOOM, cluster: clustered,
        clusterRadius: CLUSTER_RADIUS, clusterMaxZoom: CLUSTER_MAX_ZOOM,
      });
    } else if (clusterRef.current !== clustered) {
      // Public MapLibre 6.9 API preserves source/layer identities.
      void source.setClusterOptions({ cluster: clustered });
    }
    clusterRef.current = clustered;
    if (!map.getSource(FOCUS_SOURCE_ID)) {
      map.addSource(FOCUS_SOURCE_ID, { type: "geojson", data: focusRef.current });
    }
    addMapLayer(map, {
      id: NODES_CLUSTER_LAYER_ID, type: "symbol", source: NODES_SOURCE_ID,
      filter: ["has", "point_count"],
      layout: {
        "icon-image": clusterIconImageExpression() as unknown as ExpressionSpecification,
        "icon-size": ["interpolate", ["linear"], ["get", "point_count"], 2, 0.9, 25, 1.1, 100, 1.4],
        "icon-allow-overlap": true, "text-field": ["get", "point_count_abbreviated"],
        "text-font": ["Noto Sans Bold"],
        "text-size": ["interpolate", ["linear"], ["get", "point_count"], 2, 13, 25, 16, 100, 20],
        "text-allow-overlap": true,
      },
      paint: { "text-color": "#FFFFFF", "text-halo-color": "rgba(0,0,0,0.55)", "text-halo-width": 1.2 },
    });
    for (const group of markerGroups) addMarkerLayers(map, group, textColor, halo, selectedNodeIdRef.current ?? "");
    const dotColor = ["match", ["get", "nodeTypeName"], ...NODE_TYPE_NAMES.flatMap((t) => [t, nodeTypeColor(t)]), nodeTypeColor("")] as unknown as ExpressionSpecification;
    addMapLayer(map, {
      id: LIVE_DOTS_LAYER_ID, type: "circle", source: NODES_SOURCE_ID,
      layout: { visibility: "none" },
      paint: { "circle-color": dotColor, "circle-radius": ["interpolate", ["linear"], ["zoom"], ...LIVE_DOT_RADIUS_STOPS.flat()] as unknown as ExpressionSpecification, "circle-opacity": LIVE_DOT_OPACITY },
    });
    map.setPaintProperty(LIVE_DOTS_LAYER_ID, "circle-color", dotColor);
  }, [mapRef, isReady, isDark, clustered, themeKey]);

  // A single missing-image resolver and eager registration use identical icon
  // generation. Update existing images instead of removing images in use.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isReady) return;
    let cancelled = false;
    const requests = new Map<string, Promise<void>>();
    const provide = (id: string): Promise<void> => {
      const existing = requests.get(id);
      if (existing) return existing;
      const task = rasterizeNodeIcon(id, isDark).then((icon) => {
        if (cancelled || !icon || mapRef.current !== map) return;
        // Image size may change with device pixel ratio. updateImage requires
        // the same dimensions, so replacement is reserved for that case.
        const current = map.getImage(id);
        if (current && current.data.width === icon.data.width && current.data.height === icon.data.height && current.pixelRatio === icon.pixelRatio) {
          map.updateImage(id, icon.data);
        } else {
          if (map.hasImage(id)) map.removeImage(id);
          map.addImage(id, icon.data, { pixelRatio: icon.pixelRatio });
        }
      });
      requests.set(id, task);
      return task;
    };
    nodeIconResolverRef.current = provide;
    void Promise.all(MAP_ICON_IDS.map(provide)).catch((error: unknown) => {
      if (!cancelled) console.warn("Could not register map marker images", error);
    });
    return () => {
      cancelled = true;
      if (nodeIconResolverRef.current === provide) nodeIconResolverRef.current = null;
    };
  }, [mapRef, nodeIconResolverRef, isReady, isDark, themeKey, dpr]);

  // All display modes are expressed in one place. Invisible labels are
  // removed from symbol layout, not merely painted transparent.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isReady) return;
    const selected = selectedNodeId ?? "";
    for (const group of markerGroups) {
      const dim = !group.focused && dimAmbient;
      map.setFilter(group.selected, ["==", ["get", "id"], selected]);
      map.setFilter(group.point, !group.focused && live ? ["all", UNCLUSTERED, ["==", ["get", "id"], selected]] : UNCLUSTERED);
      map.setPaintProperty(group.point, "icon-opacity", dim ? DIM_OPACITY : 1);
      map.setLayoutProperty(group.point, "icon-ignore-placement", dim);
      map.setLayoutProperty(group.point, "text-field", live || dim ? "" : group.focused ? NAME : AMBIENT_NAME);
      map.setLayoutProperty(group.telemetry, "visibility", live || dim ? "none" : "visible");
    }
    map.setLayoutProperty(NODES_CLUSTER_LAYER_ID, "visibility", live ? "none" : "visible");
    map.setPaintProperty(NODES_CLUSTER_LAYER_ID, "icon-opacity", dimAmbient ? DIM_OPACITY : 1);
    map.setPaintProperty(NODES_CLUSTER_LAYER_ID, "text-opacity", dimAmbient ? DIM_OPACITY : 1);
    map.setLayoutProperty(NODES_CLUSTER_LAYER_ID, "icon-ignore-placement", dimAmbient);
    map.setLayoutProperty(NODES_CLUSTER_LAYER_ID, "text-ignore-placement", dimAmbient);
    map.setFilter(LIVE_DOTS_LAYER_ID, ["all", UNCLUSTERED, ["in", ["get", "nodeTypeName"], ["literal", dotTypes]]]);
    map.setLayoutProperty(LIVE_DOTS_LAYER_ID, "visibility", live ? "visible" : "none");
  }, [mapRef, isReady, live, dimAmbient, clustered, themeKey, selectedNodeId, dotTypes]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isReady) return;
    void (map.getSource(NODES_SOURCE_ID) as GeoJSONSource | undefined)?.setData(geojson);
  }, [mapRef, isReady, geojson, themeKey]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isReady) return;
    void (map.getSource(FOCUS_SOURCE_ID) as GeoJSONSource | undefined)?.setData(focus ?? EMPTY_FC);
  }, [mapRef, isReady, focus, themeKey]);

  // Keep selection interaction independent of the clustering adapter.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isReady) return;
    const layers = [NODES_POINT_LAYER_ID, FOCUS_POINT_LAYER_ID, LIVE_DOTS_LAYER_ID];
    const onPointClick = (e: MapLayerMouseEvent) => {
      if (map.getLayer(LIVE_LIT_ICON_LAYER_ID) &&
          map.queryRenderedFeatures(e.point, { layers: [LIVE_LIT_ICON_LAYER_ID] }).some((f) => Number(f.properties?.["glow"]) >= LIT_CLICK_MIN_GLOW)) return;
      const id = e.features?.[0]?.properties?.["id"];
      if (typeof id === "string") onSelectNodeRef.current(id);
    };
    const enter = () => { map.getCanvas().style.cursor = "pointer"; };
    const leave = () => { map.getCanvas().style.cursor = ""; };
    for (const layer of layers) {
      map.on("click", layer, onPointClick);
      map.on("mouseenter", layer, enter);
      map.on("mouseleave", layer, leave);
    }
    return () => {
      for (const layer of layers) {
        map.off("click", layer, onPointClick);
        map.off("mouseenter", layer, enter);
        map.off("mouseleave", layer, leave);
      }
    };
  }, [mapRef, isReady, themeKey]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isReady || !clustered) return;
    return attachSpiderfy(map, ICON_IMAGE, (id) => onSelectNodeRef.current(id));
  }, [mapRef, isReady, clustered, themeKey, resetKey]);
}
