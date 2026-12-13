import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useWsObserverStatusHandler } from "../../hooks/useWsHandlers";
import type { WsManager } from "../../api/ws-manager";
import type { WsObserverStatus } from "../../types/ws";

// When the selected observer reports a status update, refresh its header + telemetry so battery,
// uptime, and the newest points reflect the change. Status messages are infrequent, so a refetch is fine.
export function useLiveObserver(wsManager: WsManager, observerId: string | null) {
  const qc = useQueryClient();

  const onStatus = useCallback(
    (data: WsObserverStatus["data"]) => {
      if (!observerId || data.observerId !== observerId) return;
      qc.invalidateQueries({ queryKey: ["observer", observerId] });
      qc.invalidateQueries({ queryKey: ["observer-telemetry", observerId] });
    },
    [qc, observerId],
  );

  useWsObserverStatusHandler(wsManager, onStatus);
}
