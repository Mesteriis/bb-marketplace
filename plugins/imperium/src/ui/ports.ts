// Ports of the UI (ADR-0007): the UI never calls the host. Data arrives through these types,
// user actions leave through callbacks; app.tsx adapts the BB SDK to them.

/** What one pane shows in place of, or above, its content. */
export type PaneStatus =
  | { readonly kind: "ready" }
  | { readonly kind: "loading" }
  /** No data source is wired: nothing is claimed about the data (R06, R17). */
  | { readonly kind: "unconnected" }
  /** The source answered and confirmed that there is nothing to show. */
  | { readonly kind: "empty" }
  | { readonly kind: "error"; readonly details?: string; readonly onRetry?: () => void };

/** Link state shown by the shell (docs/glossary.md §12, screens.md §0.2). */
export interface ConnectionInfo {
  readonly state: "live" | "stale" | "lost";
  /** Last time the server confirmed the shown data; null when never. */
  readonly lastConfirmedAt: Date | null;
}

/** Collapse flags of the side panes. Widths are derived from them (pane-state.ts). */
export interface PaneState {
  readonly leftCollapsed: boolean;
  readonly rightCollapsed: boolean;
}

/** Where the pane state is kept between sessions (P4-02 supplies the real one). */
export interface PaneStateStorage {
  load(): PaneState | null;
  save(state: PaneState): void;
}

/** `host`: right tabs are owned by BB (experimental_tab). `limited`: drawn inside the panel, marked as limited. */
export type RightPaneMode = "host" | "limited";
