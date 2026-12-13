import { useEffect, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { MAP_ICON_IDS, rasterizeNodeIcon } from "./node-icons";

export function useMapMarkerImages(
  mapRef: React.RefObject<MapLibreMap | null>,
  nodeIconResolverRef: React.RefObject<((id: string) => Promise<void>) | null>,
  isReady: boolean,
  isDark: boolean,
  themeKey: string,
): void {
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
        const current = map.hasImage(id) ? map.getImage(id) : undefined;
        if (current && current.data.width === icon.data.width && current.data.height === icon.data.height && current.pixelRatio === icon.pixelRatio) {
          map.updateImage(id, icon.data);
        } else {
          if (map.hasImage(id)) map.removeImage(id);
          map.addImage(id, icon.data, { pixelRatio: icon.pixelRatio });
        }
      }).catch((error: unknown) => {
        if (!cancelled) console.warn("Could not register map marker image", id, error);
      });
      requests.set(id, task);
      return task;
    };
    nodeIconResolverRef.current = provide;
    void Promise.all(MAP_ICON_IDS.map(provide));
    return () => {
      cancelled = true;
      if (nodeIconResolverRef.current === provide) nodeIconResolverRef.current = null;
    };
  }, [mapRef, nodeIconResolverRef, isReady, isDark, themeKey, dpr]);


}
