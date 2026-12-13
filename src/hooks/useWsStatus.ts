import { useCallback, useSyncExternalStore } from "react";
import type { WsManager, WsStatus } from "../api/ws-manager";

export function useWsStatus(manager: WsManager): { status: WsStatus } {
  const subscribe = useCallback((cb: () => void) => manager.onStatusChange(cb), [manager]);
  const getSnapshot = useCallback(() => manager.getStatus(), [manager]);
  const status = useSyncExternalStore(subscribe, getSnapshot);

  return { status };
}
