import { useEffect, useMemo, useReducer, useRef } from "react";
import { formatDate } from "../i18n/format.ts";
import type { ConnectionInfo, PaneStateStorage, PaneStatus, RightPaneMode } from "../ports.ts";
import { shellT, type ShellTranslator } from "./i18n.ts";
import { ShellLayout } from "./layout.tsx";
import { defaultPaneState, paneReducer } from "./pane-state.ts";
import { browserPaneStorage } from "./pane-storage.ts";
import type { PaneId, ShellSlots } from "./slots.ts";

export interface ShellProps {
  readonly slots: ShellSlots;
  readonly status: Readonly<Record<PaneId, PaneStatus>>;
  /** null: no source yet, so no link state is claimed. */
  readonly connection: ConnectionInfo | null;
  readonly t?: ShellTranslator;
  readonly paneStorage?: PaneStateStorage;
  /** Default `limited`: right tabs are drawn inside the panel until the owner decides (ui-risks Р1). */
  readonly rightMode?: RightPaneMode;
  readonly formatTime?: (at: Date) => string;
  /** Window width used for the first-open default; the window itself when omitted. */
  readonly viewportWidth?: number;
}

const defaultFormatTime = (at: Date): string => formatDate(at.getTime());
const windowWidth = (): number | undefined => (typeof window === "undefined" ? undefined : window.innerWidth);

/** One root container with three areas: projects, board, right panel. */
export function ImperiumShell({ slots, status, connection, t = shellT, paneStorage, rightMode = "limited", formatTime = defaultFormatTime, viewportWidth }: ShellProps) {
  const [pane, dispatch] = useReducer(paneReducer, undefined, () => paneStorage?.load() ?? defaultPaneState(viewportWidth ?? windowWidth()));
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    paneStorage?.save(pane);
  }, [pane, paneStorage]);
  return (
    <ShellLayout
      t={t}
      slots={slots}
      status={status}
      connection={connection}
      formatTime={formatTime}
      pane={pane}
      rightMode={rightMode}
      onToggleLeft={() => dispatch({ type: "toggle-left" })}
      onToggleRight={() => dispatch({ type: "toggle-right" })}
    />
  );
}

const NOT_CONNECTED: Record<PaneId, PaneStatus> = { projects: { kind: "unconnected" }, board: { kind: "unconnected" }, right: { kind: "unconnected" } };

/** Entry used by app.tsx: no data source is wired yet (P4-02+), so nothing is claimed about the link or the data. */
export function ImperiumApp() {
  const paneStorage = useMemo(() => browserPaneStorage(), []);
  return <ImperiumShell slots={{}} status={NOT_CONNECTED} connection={null} paneStorage={paneStorage} />;
}
