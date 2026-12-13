import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { useMapScene } from "../../../src/features/map/useMapScene";
import type { NodeSummary } from "../../../src/features/nodes/types";
import type { MapSceneInput } from "../../../src/features/map/useMapScene";

const nodes: NodeSummary[] = ["a", "b", "c"].map((id, i) => ({
  id, publicKey: id, name: id, lat: 57 + i, lng: 14, nodeType: 1,
  nodeTypeName: "repeater", knownNeighborCount: i === 0 ? 1 : 0,
  neighborIds: id === "a" ? ["b"] : [], iatas: [],
}));
const input: MapSceneInput = { nodes, labels: new Map(), typeFilter: "", pollersOnly: false, live: false, mode: "on", selectedId: "a", neighbors: undefined, now: 0 };
describe("map scene", () => {
  it("partitions selected nodes and neighbors without double-counting them", () => {
    const { result, rerender } = renderHook((props: MapSceneInput) => useMapScene(props), { initialProps: input });
    expect(result.current.focus.features.map((f) => f.properties.id)).toEqual(["a", "b"]);
    expect(result.current.ambient.features.map((f) => f.properties.id)).toEqual(["c"]);
    expect(result.current.edges.features).toHaveLength(1);
    const ambient = result.current.ambient;
    rerender({ ...input, now: 60000 });
    expect(result.current.ambient).toBe(ambient);
    rerender({ ...input, selectedId: null });
    expect(result.current.focus.features).toEqual([]);
    expect(result.current.ambient.features).toHaveLength(3);
  });
  it("keeps a selected node visible before the neighbor query resolves", () => {
    const { result } = renderHook(() => useMapScene({ ...input, mode: "selected" }));
    expect(result.current.focus.features.map((f) => f.properties.id)).toEqual(["a"]);
    expect(result.current.dimAmbient).toBe(false);
  });
});
