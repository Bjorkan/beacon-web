import { describe, expect, it } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useMapBordersData } from "../../../src/features/map/useMapBordersData";
import type { IataBorder } from "../../../src/api/client";

const border = (lng: number): IataBorder => ({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[lng, 0], [lng + 1, 0], [lng + 1, 1], [lng, 0]]] } });

function setup(iata: string, initial: IataBorder | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const key = ["iata-border", iata];
  client.setQueryData(key, initial);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(({ on }) => useMapBordersData([iata], on), { wrapper, initialProps: { on: true } });
  const set = (value: IataBorder | null) => act(() => { client.setQueryData(key, value); });
  return { ...view, set };
}

describe("border refresh with real Query structural sharing", () => {
  it("replaces an already-loaded polygon when its query refreshes", async () => {
    const { result, set } = setup("YKF", border(0));
    const previous = result.current;
    set(border(5));
    await waitFor(() => expect(result.current.features[0]?.geometry).toEqual(border(5).geometry));
    expect(result.current).not.toBe(previous);
  });

  it("adds a configured border after an earlier empty response", async () => {
    const { result, set } = setup("YOW", null);
    expect(result.current.features).toHaveLength(0);
    set(border(10));
    await waitFor(() => expect(result.current.features).toHaveLength(1));
  });

  it("keeps the same reference for structurally unchanged geometry", () => {
    const { result, set, rerender } = setup("YKF", border(0));
    const previous = result.current;
    set(border(0));
    rerender({ on: true });
    expect(result.current).toBe(previous);
  });

  it("keeps the same reference when a null-border query refreshes", () => {
    const { result, set, rerender } = setup("YOW", null);
    const previous = result.current;
    set(null);
    rerender({ on: true });
    expect(result.current).toBe(previous);
  });

  it("returns no borders once toggled off, even with cached data", () => {
    const { result, rerender } = setup("YKF", border(0));
    expect(result.current.features).toHaveLength(1);
    rerender({ on: false });
    expect(result.current.features).toHaveLength(0);
  });
});
