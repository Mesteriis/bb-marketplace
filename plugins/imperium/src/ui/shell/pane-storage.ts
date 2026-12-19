import type { PaneState, PaneStateStorage } from "../ports.ts";

export const PANE_STORAGE_KEY = "imperium.panes";

type KeyValue = Pick<Storage, "getItem" | "setItem">;

function parse(raw: string | null): PaneState | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { leftCollapsed, rightCollapsed } = value as Record<string, unknown>;
    return typeof leftCollapsed === "boolean" && typeof rightCollapsed === "boolean" ? { leftCollapsed, rightCollapsed } : null;
  } catch {
    return null;
  }
}

/** Fallback until P4-02 stores the view on the server (screens.md §0.2): the browser's own storage, not synchronised. */
export function browserPaneStorage(): PaneStateStorage | undefined {
  let store: KeyValue;
  try {
    store = window.localStorage;
  } catch {
    return undefined;
  }
  return {
    load: () => {
      try { return parse(store.getItem(PANE_STORAGE_KEY)); } catch { return null; }
    },
    save: (state) => {
      try { store.setItem(PANE_STORAGE_KEY, JSON.stringify(state)); } catch { /* quota or private mode: keep working in memory */ }
    },
  };
}
