// Local implementation of the view port until P3C-06 registers `view.save/load` (screens.md §0.2): the browser's own
// storage, not synchronised between clients. Scroll positions stay here afterwards too (ui-risks Р10).
import type { PaneState, ScrollStorage, ViewSnapshot, ViewState, ViewStatePort } from "../ports.ts";

export const PANE_STORAGE_KEY = "imperium.panes";
export const VIEW_STORAGE_KEY = "imperium.view";
export const SCROLL_STORAGE_KEY = "imperium.scroll";

type KeyValue = Pick<Storage, "getItem" | "setItem">;

function browserStore(): KeyValue | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** The stored object, or an empty one for anything missing or damaged. */
function read(store: KeyValue, key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(store.getItem(key) ?? "null");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function panesOf(store: KeyValue): PaneState | null {
  const { leftCollapsed, rightCollapsed } = read(store, PANE_STORAGE_KEY);
  return typeof leftCollapsed === "boolean" && typeof rightCollapsed === "boolean" ? { leftCollapsed, rightCollapsed } : null;
}

const isList = (value: unknown): boolean => Array.isArray(value) && value.every((v) => typeof v === "string");

function choiceOf(store: KeyValue): Omit<ViewState, "panes"> {
  const { projectId, filters, timeZone } = read(store, VIEW_STORAGE_KEY);
  const zone = typeof timeZone === "string" ? { timeZone } : {};
  const valid = (projectId === null || typeof projectId === "string") &&
    typeof filters === "object" && filters !== null && !Array.isArray(filters) && Object.values(filters).every(isList);
  return valid ? { projectId, filters: filters as ViewState["filters"], ...zone } : { projectId: null, filters: {}, ...zone };
}

export function browserViewStorage(): (ViewStatePort & { peek(): ViewSnapshot }) | undefined {
  const store = browserStore();
  if (store === undefined) return undefined;
  let rev = 0;
  const peek = (): ViewSnapshot => ({ rev, view: { ...choiceOf(store), panes: panesOf(store) } });
  return {
    peek,
    load: async () => peek(),
    // A full or blocked storage rejects, so the failure is shown; the choice stays in memory.
    save: async ({ projectId, filters, panes, timeZone }) => {
      store.setItem(VIEW_STORAGE_KEY, JSON.stringify({ projectId, filters, timeZone }));
      if (panes !== null) store.setItem(PANE_STORAGE_KEY, JSON.stringify(panes));
      rev += 1;
      return { rev };
    },
  };
}

export function browserScrollStorage(): ScrollStorage | undefined {
  const store = browserStore();
  if (store === undefined) return undefined;
  return {
    load: () => {
      const kept = read(store, SCROLL_STORAGE_KEY);
      const known = ["projects", "board", "right"].flatMap((id) => (typeof kept[id] === "number" ? [[id, kept[id]] as const] : []));
      return Object.fromEntries(known);
    },
    save: (positions) => {
      try { store.setItem(SCROLL_STORAGE_KEY, JSON.stringify(positions)); } catch { /* a lost scroll position is not worth a message */ }
    },
  };
}
