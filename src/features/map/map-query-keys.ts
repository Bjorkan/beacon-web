// Query keys are shared by the query and its live cache synchronization.
export const mapNodesKey = (regionKey: string) => ["map-nodes", regionKey] as const;
