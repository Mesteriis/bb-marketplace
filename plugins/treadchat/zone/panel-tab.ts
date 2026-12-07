/** The side-panel tab the zone registers (app.tsx) and the banner opens. */
export const ZONE_TAB = { id: "zone", context: { kind: "thread" }, availability: "action" } as const;
export const ZONE_TITLE = "Waiting for you";

/** The viewId a tab was opened with. */
export function viewIdFrom(params: unknown): number | null {
  if (typeof params !== "object" || params === null) return null;
  const value = (params as { viewId?: unknown }).viewId;
  return typeof value === "number" ? value : null;
}

/** The side-panel tab the Review button under an agent reply opens, for that reply's turn. */
export const REVIEW_TAB = { id: "review", context: { kind: "thread" }, availability: "action" } as const;
export const REVIEW_TITLE = "Review";

/** The turn a Review tab was opened with. */
export function turnIdFrom(params: unknown): string | null {
  if (typeof params !== "object" || params === null) return null;
  const value = (params as { turnId?: unknown }).turnId;
  return typeof value === "string" && value !== "" ? value : null;
}
