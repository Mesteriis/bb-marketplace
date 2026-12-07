/** The side-panel tab the zone registers (app.tsx) and the banner opens. */
export const ZONE_TAB = { id: "zone", context: { kind: "thread" }, availability: "action" } as const;
export const ZONE_TITLE = "Waiting for you";

/** The viewId a tab was opened with. */
export function viewIdFrom(params: unknown): number | null {
  if (typeof params !== "object" || params === null) return null;
  const value = (params as { viewId?: unknown }).viewId;
  return typeof value === "number" ? value : null;
}
