import type { StoredView } from "./store.js";

/**
 * Whether the server sends a view to the thread's surfaces. A view the agent
 * hid is not sent, except while one of its items holds an answer staged in
 * the owner's draft: the draft's reconciliation reads a missing view as
 * withdrawn and would take the answer out.
 */
export function isListed(stored: StoredView): boolean {
  return stored.hiddenAt === null || Object.values(stored.items).some((record) => record.state === "staged");
}
