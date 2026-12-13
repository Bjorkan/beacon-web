import { useEffect, useEffectEvent } from "react";
import type { WsManager } from "../api/ws-manager";
import type { WsPacketObservation, WsLagged, WsChannelMessage, WsObserverStatus, WsNodeUpdate } from "../types/ws";

export function useWsPacketHandler(
  manager: WsManager,
  handler: (data: WsPacketObservation["data"]) => void,
): void {
  const onEvent = useEffectEvent(handler);
  useEffect(() => manager.onPacketObservation((data) => onEvent(data)), [manager]);
}

export function useWsLaggedHandler(
  manager: WsManager,
  handler: (data: WsLagged) => void,
): void {
  const onEvent = useEffectEvent(handler);
  useEffect(() => manager.onLagged((data) => onEvent(data)), [manager]);
}

export function useWsChannelMessageHandler(
  manager: WsManager,
  handler: (data: WsChannelMessage["data"]) => void,
): void {
  const onEvent = useEffectEvent(handler);
  useEffect(() => manager.onChannelMessage((data) => onEvent(data)), [manager]);
}

export function useWsObserverStatusHandler(
  manager: WsManager,
  handler: (data: WsObserverStatus["data"]) => void,
): void {
  const onEvent = useEffectEvent(handler);
  useEffect(() => manager.onObserverStatus((data) => onEvent(data)), [manager]);
}

export function useWsNodeUpdateHandler(
  manager: WsManager,
  handler: (data: WsNodeUpdate["data"]) => void,
): void {
  const onEvent = useEffectEvent(handler);
  useEffect(() => manager.onNodeUpdate((data) => onEvent(data)), [manager]);
}
