import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { WsManager } from "../api/ws-manager";
import { refreshAfterVisibilityPause } from "../api/live-query-cache";
import { WS_HIDDEN_PAUSE_MS } from "../lib/constants";

// Live lists recover on the reconnect's lag notice; other resources refresh on visibility resume.
export function usePauseWhenHidden(manager: WsManager): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onChange = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") {
        timer = setTimeout(() => manager.pause(), WS_HIDDEN_PAUSE_MS);
      } else if (manager.resume()) {
        void refreshAfterVisibilityPause(queryClient);
      }
    };
    onChange();
    document.addEventListener("visibilitychange", onChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onChange);
    };
  }, [manager, queryClient]);
}
