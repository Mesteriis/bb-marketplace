import { useCallback, useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import type { ConnectionInfo, PaneState, PaneStatus, RightPaneMode } from "../ports.ts";
import type { ShellTranslator } from "./i18n.ts";
import { CENTER_MIN_WIDTH, leftWidth, rightWidth } from "./pane-state.ts";
import { PANE_ORDER, PANE_TESTID, ROOT_TESTID, type PaneId, type ShellSlots } from "./slots.ts";

const ROOT = `[data-testid="${ROOT_TESTID}"]`;

// Colours come from the BB theme tokens only; the focus ring is never removed.
const STYLE = `
${ROOT} { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--foreground); background: var(--background); font-size: 13px; }
${ROOT} :focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: -2px; }
${ROOT} [data-part="header"] { display: flex; align-items: center; gap: 12px; padding: 6px 12px; border-bottom: 1px solid var(--border); }
${ROOT} [data-part="heading"] { display: flex; align-items: center; gap: 12px; padding: 6px 12px; }
${ROOT} [data-part="heading"] h2 { margin: 0; font-size: 14px; font-weight: 600; }
${ROOT} [data-part="strip-label"] { writing-mode: vertical-rl; align-self: center; margin-top: 8px; color: var(--muted-foreground); font-size: 12px; }
${ROOT} [data-part="content"][hidden] { display: none; }
${ROOT} [data-part="spacer"] { flex: 1; }
${ROOT} [data-part="hint"], ${ROOT} [data-part="indicator"] { color: var(--muted-foreground); font-size: 12px; }
${ROOT} [data-part="banner"] { padding: 6px 12px; border-bottom: 1px solid var(--border); background: var(--muted); }
${ROOT} [data-part="body"] { display: flex; flex: 1; min-height: 0; overflow-x: auto; }
${ROOT} [data-part="pane"] { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: auto; }
${ROOT} [data-part="pane"][data-pane="projects"] { flex: none; border-right: 1px solid var(--border); }
${ROOT} [data-part="pane"][data-pane="board"] { flex: 1 1 0; min-width: ${CENTER_MIN_WIDTH}px; }
${ROOT} [data-part="pane"][data-pane="right"] { flex: none; border-left: 1px solid var(--border); }
${ROOT} [data-part="pane"][data-stale="true"] [data-part="content"] { opacity: 0.7; }
${ROOT} [data-part="toggle"] { align-self: flex-end; margin: 4px; min-width: 28px; min-height: 28px; border: 1px solid var(--border); border-radius: 4px; background: transparent; color: inherit; cursor: pointer; }
${ROOT} [data-part="notice"], ${ROOT} [data-part="state"] { margin: 8px 12px; color: var(--muted-foreground); }
${ROOT} [data-part="content"] { flex: 1; min-height: 0; }
`;

export interface LayoutProps {
  readonly t: ShellTranslator;
  readonly slots: ShellSlots;
  readonly status: Readonly<Record<PaneId, PaneStatus>>;
  readonly connection: ConnectionInfo | null;
  readonly formatTime: (at: Date) => string;
  readonly pane: PaneState;
  readonly rightMode: RightPaneMode;
  readonly onToggleLeft: () => void;
  readonly onToggleRight: () => void;
}

type EmptyKey = "shell.empty.projects" | "shell.empty.board" | "shell.empty.right";

/** The message that stands in for the data, or null when the slot content itself is shown. */
function stateMessage(t: ShellTranslator, status: PaneStatus, emptyKey: EmptyKey, stale: boolean): ReactNode {
  switch (status.kind) {
    case "unconnected":
      return <p data-part="state">{t("shell.unconnected")}</p>;
    case "empty":
      // An empty answer is a fact only while the link is live; otherwise it is not confirmed.
      return <p data-part="state">{t(stale ? "shell.empty.unconfirmed" : emptyKey)}</p>;
    case "error":
      return (
        <div data-part="state" role="alert">
          <p>{t("shell.error.load")}</p>
          {status.details === undefined ? null : (
            <details>
              <summary>{t("shell.error.details")}</summary>
              <pre>{status.details}</pre>
            </details>
          )}
          {status.onRetry === undefined ? null : (
            <button type="button" onClick={status.onRetry}>{t("common.retry")}</button>
          )}
        </div>
      );
    case "loading":
      return <p data-part="state" role="status">{t("common.loading")}</p>;
    default:
      return null;
  }
}

function PaneBody({ t, status, content, emptyKey, hidden, stale }: { t: ShellTranslator; status: PaneStatus; content: ReactNode; emptyKey: EmptyKey; hidden: boolean; stale: boolean }) {
  // The content wrapper is always the second child, so the slot is never remounted by a status change.
  // It is hidden, inert and out of the reading order when the pane is collapsed or has no data to show.
  const showContent = status.kind === "ready" || status.kind === "loading";
  const off = hidden || !showContent;
  return (
    <>
      {hidden ? null : stateMessage(t, status, emptyKey, stale)}
      <div data-part="content" hidden={off} inert={off} aria-hidden={off ? "true" : undefined}>{content}</div>
    </>
  );
}

export function ShellLayout(props: LayoutProps) {
  const { t, slots, status, connection, formatTime, pane, rightMode } = props;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus(); }, []);
  const refs = useRef<Partial<Record<PaneId, HTMLElement | null>>>({});
  const collapsed: Record<PaneId, boolean> = { projects: pane.leftCollapsed, board: false, right: pane.rightCollapsed };

  // F6 / Shift+F6 cycle the visible areas; collapsed ones are skipped.
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "F6") return;
    const open = PANE_ORDER.filter((id) => !collapsed[id]);
    const here = PANE_ORDER.find((id) => refs.current[id]?.contains(document.activeElement));
    const at = here === undefined ? -1 : open.indexOf(here);
    const step = event.shiftKey ? -1 : 1;
    const next = open[at === -1 ? (step === 1 ? 0 : open.length - 1) : (at + step + open.length) % open.length];
    if (next === undefined) return;
    event.preventDefault();
    refs.current[next]?.focus();
  }, [collapsed.projects, collapsed.right]); // eslint-disable-line react-hooks/exhaustive-deps

  const stale = connection !== null && connection.state !== "live";
  const connLabel = connection === null ? "" : t(connection.state === "live" ? "shell.conn.live" : connection.state === "stale" ? "shell.conn.stale" : "shell.conn.lost");
  const widthOf: Record<PaneId, number | undefined> = { projects: leftWidth(pane), board: undefined, right: rightWidth(pane) };
  const strip = { projects: "shell.strip.projects", board: "shell.strip.projects", right: "shell.strip.right" } as const;
  const region: Record<PaneId, "shell.region.projects" | "shell.region.board" | "shell.region.right"> = {
    projects: "shell.region.projects", board: "shell.region.board", right: "shell.region.right",
  };
  const content: Record<PaneId, ReactNode> = { projects: slots.projects, board: slots.board, right: slots.right };
  const empty = { projects: "shell.empty.projects", board: "shell.empty.board", right: "shell.empty.right" } as const;

  const toggle = (id: "projects" | "right") => {
    const isLeft = id === "projects";
    const isCollapsed = collapsed[id];
    const label = t(isLeft ? (isCollapsed ? "shell.expand.projects" : "shell.collapse.projects") : (isCollapsed ? "shell.expand.right" : "shell.collapse.right"));
    const glyph = isLeft === isCollapsed ? "›" : "‹";
    return (
      <button type="button" data-part="toggle" aria-label={label} aria-expanded={!isCollapsed} onClick={isLeft ? props.onToggleLeft : props.onToggleRight}>
        <span aria-hidden="true">{glyph}</span>
      </button>
    );
  };

  return (
    <div data-testid={ROOT_TESTID} role="region" aria-label={t("shell.title")} data-connection={connection === null ? "unknown" : connection.state} onKeyDown={onKeyDown}>
      <style>{STYLE}</style>
      {connection === null && slots.headerEnd === undefined ? null : (
        <div data-part="header">
          <span data-part="spacer" />
          {slots.headerEnd}
          {connection === null ? null : (
            <span data-part="indicator" data-testid="connection-indicator" role="status" aria-label={`${t("shell.conn.label")}: ${connLabel}`}>
              {connLabel}
            </span>
          )}
        </div>
      )}
      {connection !== null && connection.state === "lost" ? (
        <div data-part="banner" data-testid="connection-banner" role="alert">
          {connection.lastConfirmedAt === null
            ? t("shell.conn.lost.banner.unconfirmed")
            : t("shell.conn.lost.banner", { time: formatTime(connection.lastConfirmedAt) })}
        </div>
      ) : null}
      <div data-part="body">
        {PANE_ORDER.map((id) => {
          const width = widthOf[id];
          return (
            <section
              key={id}
              ref={(el) => { refs.current[id] = el; }}
              data-part="pane"
              data-pane={id}
              data-testid={PANE_TESTID[id]}
              data-collapsed={collapsed[id] ? "true" : "false"}
              data-stale={stale ? "true" : "false"}
              data-mode={id === "right" ? rightMode : undefined}
              aria-label={t(region[id])}
              tabIndex={-1}
              style={width === undefined ? { minWidth: `${CENTER_MIN_WIDTH}px` } : { width: `${width}px` }}
            >
              {id === "projects" || id === "right" ? toggle(id) : null}
              {collapsed[id] ? <span data-part="strip-label">{t(strip[id])}</span> : null}
              {!collapsed[id] && id === "right" && rightMode === "limited" ? <p data-part="notice" role="note">{t("shell.right.limited")}</p> : null}
              {!collapsed[id] && id === "board" ? (
                <div data-part="heading">
                  <h2 ref={headingRef} tabIndex={-1} data-testid="section-heading">{t("shell.section.board")}</h2>
                  <span data-part="hint">{t("shell.regions.hint")}</span>
                </div>
              ) : null}
              <PaneBody t={t} status={status[id]} content={content[id]} emptyKey={empty[id]} hidden={collapsed[id]} stale={stale} />
            </section>
          );
        })}
      </div>
    </div>
  );
}
