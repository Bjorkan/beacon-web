import { NavigationControl, ScaleControl, AttributionControl, type Map as MapLibreMap } from "maplibre-gl";
import type { DistanceUnit } from "../../lib/units";
import { localizeMapControls } from "./map-locale";

// Both map surfaces use the public control API and the same localization.
// MapLibre owns responsive attribution and container ResizeObserver handling.
export function installMapControls(map: MapLibreMap, options: {
  distanceUnit?: DistanceUnit;
  showCompass?: boolean;
  visualizePitch?: boolean;
} = {}) {
  map.addControl(new NavigationControl({ showCompass: options.showCompass ?? true, visualizePitch: options.visualizePitch ?? false }), "top-right");
  const scale = options.distanceUnit ? new ScaleControl({ unit: options.distanceUnit }) : null;
  if (scale) map.addControl(scale, "bottom-left");
  map.addControl(new AttributionControl({ compact: undefined }));
  const dispose = localizeMapControls(map.getContainer());
  return { scale, dispose };
}
