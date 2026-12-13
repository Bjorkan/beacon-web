import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useWsPacketHandler } from "../../src/hooks/useWsHandlers";
import type { WsManager } from "../../src/api/ws-manager";
import type { WsPacketObservation } from "../../src/types/ws";

type Handler = (data: WsPacketObservation["data"]) => void;
function connection() {
  const handlers = new Set<Handler>();
  const off = vi.fn();
  const on = vi.fn((handler: Handler) => {
    handlers.add(handler);
    return () => { handlers.delete(handler); off(); };
  });
  const manager = { onPacketObservation: on } as unknown as WsManager;
  const emit = (data: WsPacketObservation["data"]) => act(() => { for (const handler of handlers) handler(data); });
  return { manager, emit, on, off };
}

describe("WebSocket effect subscriptions", () => {
  it("uses the latest callback without reconnecting the subscription, and cleans up on manager changes", () => {
    const a = connection();
    const b = connection();
    const first = vi.fn();
    const second = vi.fn();
    const packet = { packetHash: "test" } as WsPacketObservation["data"];
    const { rerender, unmount } = renderHook(({ manager, handler }) => useWsPacketHandler(manager, handler), {
      initialProps: { manager: a.manager, handler: first },
    });
    a.emit(packet);
    expect(first).toHaveBeenCalledOnce();
    rerender({ manager: a.manager, handler: second });
    a.emit(packet);
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledWith(packet);
    expect(a.on).toHaveBeenCalledOnce();
    expect(a.off).not.toHaveBeenCalled();
    rerender({ manager: b.manager, handler: second });
    expect(a.off).toHaveBeenCalledOnce();
    a.emit(packet);
    expect(second).toHaveBeenCalledOnce();
    b.emit(packet);
    expect(second).toHaveBeenCalledTimes(2);
    unmount();
    expect(b.off).toHaveBeenCalledOnce();
  });
});
