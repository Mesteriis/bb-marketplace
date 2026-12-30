import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from "react";
import type { ConnectionInfo, PaneState, PaneStatus, RefetchError, RightPaneMode } from "../ports.ts";
import { AreaSwitch, useActiveArea, useColumnsFit, type ActiveArea } from "./area-switch.tsx";
import { FocusKeeper } from "./focus-keeper.tsx";
import type { ShellTranslator } from "./i18n.ts";
import { CENTER_MIN_WIDTH, LEFT_WIDTH, leftWidth, rightWidth } from "./pane-state.ts";
import { PANE_ORDER, PANE_TESTID, ROOT_TESTID, type PaneId, type ShellSlots } from "./slots.ts";

const ROOT = `[data-testid="${ROOT_TESTID}"]`;

// Colours come from the BB theme tokens only; the focus ring is never removed.
const STYLE = `
${ROOT} { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--foreground); background: var(--background); font-size: 13px; }
${ROOT} :focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: -2px; }
${ROOT} [data-part="header"] { display: flex; align-items: center; gap: 12px; padding: 6px 12px; border-bottom: 1px solid var(--border); }
${ROOT} [data-part="heading"] { display: flex; align-items: center; gap: 12px; padding: 6px 12px; }
${ROOT} [data-part="heading"] h2 { margin: 0; font-size: 14px; font-weight: 600; }
${ROOT} [data-part="area-heading"] { margin: 0; padding: 6px 12px; font-size: 14px; font-weight: 600; }
${ROOT} [data-part="area-body"] { display: contents; }
${ROOT} [data-part="strip-label"] { writing-mode: vertical-rl; align-self: center; margin-top: 8px; color: var(--muted-foreground); font-size: 12px; }
${ROOT} [data-part="content"][hidden] { display: none; }
${ROOT} [data-part="hint"] { color: var(--muted-foreground); font-size: 12px; }
${ROOT} [data-part="banner"] { padding: 6px 12px; border-bottom: 1px solid var(--border); background: var(--muted); }
${ROOT} [data-part="stale"] { margin: 8px 12px; padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--muted); }
${ROOT} [data-part="stale"] p { margin: 0 0 4px; }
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

export interface ScrollMemory {
  scrollOf(key: string): number;
  rememberScroll(key: string, top: number): void;
}

export interface LayoutProps {
  readonly t: ShellTranslator;
  readonly slots: ShellSlots;
  readonly status: Readonly<Record<PaneId, PaneStatus>>;
  readonly connection: ConnectionInfo | null;
  readonly formatTime: (at: Date) => string;
  readonly pane: PaneState;
  readonly rightMode: RightPaneMode;
  /** BB shows the projects in its sidebar (T1555): the panel has no left area. */
  readonly projectsInHost?: boolean | undefined;
  readonly scroll?: ScrollMemory | undefined;
  readonly onToggleLeft: () => void;
  readonly onToggleRight: () => void;
  /** The selected task: in a narrow panel a new one brings the right area on screen. */
  readonly reveal?: string | null;
  /** Number of requests for the centre («Диагностика» from a step): a new one brings it on a narrow panel. */
  readonly asked?: number;
}

type EmptyKey = "shell.empty.projects" | "shell.empty.board" | "shell.empty.right";

/** What failed, its technical details and the retry, for the first load and for a refresh alike. */
function failureBody(t: ShellTranslator, failure: RefetchError): ReactNode {
  return (
    <>
      <p>{t("shell.error.load")}</p>
      {failure.details === undefined ? null : (
        <details>
          <summary>{t("shell.error.details")}</summary>
          <pre>{failure.details}</pre>
        </details>
      )}
      {failure.onRetry === undefined ? null : (
        <button type="button" onClick={failure.onRetry}>{t("common.retry")}</button>
      )}
    </>
  );
}

/** A failed refresh: the shown data stays, with a notice over it (T067 T-03). */
function staleNotice(t: ShellTranslator, status: PaneStatus): ReactNode {
  if ((status.kind !== "ready" && status.kind !== "empty") || status.staleError === undefined) return null;
  return (
    <div data-part="stale" role="status">
      <p>{t("shell.conn.stale")}</p>
      {failureBody(t, status.staleError)}
    </div>
  );
}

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
          {failureBody(t, status)}
        </div>
      );
    case "loading":
      return <p data-part="state" role="status">{t("common.loading")}</p>;
    default:
      return null;
  }
}

function PaneBody({ t, status, content, emptyKey, hidden, stale }: { t: ShellTranslator; status: PaneStatus; content: ReactNode; emptyKey: EmptyKey; hidden: boolean; stale: boolean }) {
  // The content wrapper is always the third position, so the slot is never remounted by a status change.
  // It is hidden, inert and out of the reading order when the pane is collapsed or has no data to show.
  const showContent = status.kind === "ready" || status.kind === "loading";
  const off = hidden || !showContent;
  return (
    <>
      {hidden ? null : staleNotice(t, status)}
      {hidden ? null : stateMessage(t, status, emptyKey, stale)}
      <div data-part="content" hidden={off} inert={off} aria-hidden={off ? "true" : undefined}>{content}</div>
    </>
  );
}

type PaneRefs = RefObject<Partial<Record<PaneId, HTMLElement | null>>>;
type Collapsed = Readonly<Record<PaneId, boolean>>;

const PANE_TEXT = {
  projects: { region: "shell.region.projects", strip: "shell.strip.projects", empty: "shell.empty.projects" },
  board: { region: "shell.region.board", strip: "shell.strip.projects", empty: "shell.empty.board" },
  right: { region: "shell.region.right", strip: "shell.strip.right", empty: "shell.empty.right" },
} as const;

/** The area F6 goes to from `here`; from outside the open areas — the first or the last one. */
function nextArea(open: readonly PaneId[], here: PaneId | undefined, step: 1 | -1): PaneId | undefined {
  const at = here === undefined ? -1 : open.indexOf(here);
  if (at === -1) return open[step === 1 ? 0 : open.length - 1];
  return open[(at + step + open.length) % open.length];
}

/** F6 / Shift+F6 cycle the visible areas; collapsed ones are skipped. */
function useAreaCycle(refs: PaneRefs, collapsed: Collapsed, areas: readonly PaneId[]) {
  return useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "F6") return;
    const open = areas.filter((id) => !collapsed[id]);
    const here = areas.find((id) => refs.current[id]?.contains(document.activeElement));
    const next = nextArea(open, here, event.shiftKey ? -1 : 1);
    if (next === undefined) return;
    event.preventDefault();
    refs.current[next]?.focus();
  }, [collapsed.projects, collapsed.right, areas]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Restores scroll positions. A position is kept only for content that is really shown: a collapsed or empty pane reads 0. */
function useScrollMemory(refs: PaneRefs, collapsed: Collapsed, areas: readonly PaneId[], status: LayoutProps["status"], scroll: ScrollMemory | undefined) {
  const scrollable = (id: PaneId): boolean => areas.includes(id) && !collapsed[id] && status[id].kind === "ready";
  const shown = PANE_ORDER.map(scrollable).join();
  useLayoutEffect(() => {
    if (scroll === undefined) return;
    for (const id of PANE_ORDER) {
      const element = refs.current[id];
      if (element && scrollable(id)) element.scrollTop = scroll.scrollOf(id);
    }
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  return (id: PaneId, top: number): void => {
    if (scrollable(id)) scroll?.rememberScroll(id, top);
  };
}

function paneToggle(props: LayoutProps, id: "projects" | "right", isCollapsed: boolean): ReactNode {
  const isLeft = id === "projects";
  const label = props.t(isLeft ? (isCollapsed ? "shell.expand.projects" : "shell.collapse.projects") : (isCollapsed ? "shell.expand.right" : "shell.collapse.right"));
  const glyph = isLeft === isCollapsed ? "›" : "‹";
  return (
    <button type="button" data-part="toggle" aria-label={label} aria-expanded={!isCollapsed} onClick={isLeft ? props.onToggleLeft : props.onToggleRight}>
      <span aria-hidden="true">{glyph}</span>
    </button>
  );
}

/** The board never folds; `fixed`: a narrow panel has no folding, except of the column that is why it is narrow. */
function foldControl(props: LayoutProps, id: PaneId, isCollapsed: boolean, fixed: boolean): ReactNode {
  return id === "board" || fixed ? null : paneToggle(props, id, isCollapsed);
}

function stripLabel(t: ShellTranslator, id: PaneId, isCollapsed: boolean): ReactNode {
  return isCollapsed ? <span data-part="strip-label" data-area-heading tabIndex={-1}>{t(PANE_TEXT[id].strip)}</span> : null;
}

/** The heading of a side area; the board has its own section heading. */
function areaHeading(t: ShellTranslator, id: PaneId, isCollapsed: boolean): ReactNode {
  return !isCollapsed && id !== "board" ? <h2 data-part="area-heading" data-area-heading tabIndex={-1}>{t(PANE_TEXT[id].strip)}</h2> : null;
}

/** D35 (Q-22): the panel's own right column is a degraded fallback and says so; with BB's tabs (`host`) there is no right area at all. */
function limitedNotice(t: ShellTranslator, id: PaneId, isCollapsed: boolean, rightMode: RightPaneMode): ReactNode {
  return !isCollapsed && id === "right" && rightMode === "limited" ? <p data-part="notice" role="note">{t("shell.right.limited")}</p> : null;
}

/** `cycles`: there is more than one area to go between with F6. */
function sectionHeading(t: ShellTranslator, id: PaneId, isCollapsed: boolean, cycles: boolean, ref: Ref<HTMLHeadingElement>, title: string | undefined, extra: ReactNode): ReactNode {
  return !isCollapsed && id === "board" ? (
    <div data-part="heading">
      <h2 ref={ref} tabIndex={-1} data-testid="section-heading" data-area-heading>{title ?? t("shell.section.board")}</h2>
      {cycles ? <span data-part="hint">{t("shell.regions.hint")}</span> : null}
      {extra}
    </div>
  ) : null;
}

function headerRow(headerEnd: ReactNode): ReactNode {
  return headerEnd === undefined ? null : (
    <div data-part="header">
      {headerEnd}
    </div>
  );
}

function lostBanner({ t, connection, formatTime }: LayoutProps): ReactNode {
  if (connection === null || connection.state !== "lost") return null;
  return (
    <div data-part="banner" data-testid="connection-banner" role="alert">
      {connection.lastConfirmedAt === null
        ? t("shell.conn.lost.banner.unconfirmed")
        : t("shell.conn.lost.banner", { time: formatTime(connection.lastConfirmedAt) })}
    </div>
  );
}

interface PaneView {
  readonly props: LayoutProps;
  readonly areas: readonly PaneId[];
  readonly refs: PaneRefs;
  readonly headingRef: Ref<HTMLHeadingElement>;
  readonly narrow: boolean;
  /** Narrow only because the right column is open: it can be folded from its own area. */
  readonly foldable: boolean;
  readonly area: ActiveArea;
  readonly collapsed: Collapsed;
  readonly stale: boolean;
  readonly remember: (id: PaneId, top: number) => void;
}

/** The fixed width of a side area, or the floor of the centre; a narrow panel gives the one area all it has. */
function paneSize(id: PaneId, pane: PaneState) {
  if (id === "board") return { minWidth: `${CENTER_MIN_WIDTH}px` };
  return { width: `${id === "projects" ? leftWidth(pane) : rightWidth(pane)}px` };
}

// A plain function, not a component: the tree stays the same, so no slot is remounted.
function renderPane(id: PaneId, { props, areas, refs, headingRef, narrow, foldable, area, collapsed, stale, remember }: PaneView): ReactNode {
  const { t, slots, status, rightMode } = props;
  const isCollapsed = collapsed[id];
  const away = narrow && id !== area.active;
  return (
    <section
      key={id}
      ref={(el) => { refs.current[id] = el; }}
      data-part="pane"
      data-pane={id}
      data-testid={PANE_TESTID[id]}
      data-collapsed={isCollapsed ? "true" : "false"}
      data-stale={stale ? "true" : "false"}
      data-mode={id === "right" ? rightMode : undefined}
      aria-label={t(PANE_TEXT[id].region)}
      tabIndex={-1}
      hidden={away}
      inert={away}
      onFocus={() => area.focused(id)}
      onScroll={(event) => remember(id, event.currentTarget.scrollTop)}
      style={narrow ? undefined : paneSize(id, props.pane)}
    >
      {foldControl(props, id, isCollapsed, narrow && !(foldable && id === "right"))}
      {stripLabel(t, id, isCollapsed)}
      {areaHeading(t, id, isCollapsed)}
      {limitedNotice(t, id, isCollapsed, rightMode)}
      {sectionHeading(t, id, isCollapsed, areas.length > 1, headingRef, slots.boardHeading, slots.heading)}
      <FocusKeeper>
        <PaneBody t={t} status={status[id]} content={slots[id]} emptyKey={PANE_TEXT[id].empty} hidden={isCollapsed || away} stale={stale} />
      </FocusKeeper>
    </section>
  );
}

/** What BB draws itself (its right tabs, its sidebar) is no area of the panel: not in the tree, not in F6, no scroll kept (ADR-0004 §3.2а). */
const ownAreas = (rightMode: RightPaneMode, projectsInHost: boolean): readonly PaneId[] =>
  PANE_ORDER.filter((id) => !(id === "right" && rightMode === "host") && !(id === "projects" && projectsInHost));

/** `off`: not on screen. A narrow panel has one area, open; the saved collapse choice waits for a wide one. */
function areasOff(pane: PaneState, narrow: boolean, active: PaneId): { readonly collapsed: Collapsed; readonly off: Collapsed } {
  if (narrow) {
    const open: Collapsed = { projects: false, board: false, right: false };
    return { collapsed: open, off: { projects: active !== "projects", board: active !== "board", right: active !== "right" } };
  }
  const collapsed: Collapsed = { projects: pane.leftCollapsed, board: false, right: pane.rightCollapsed };
  return { collapsed, off: collapsed };
}

export function ShellLayout(props: LayoutProps) {
  const { t, slots, status, connection, pane, scroll } = props;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus(); }, []);
  const refs = useRef<Partial<Record<PaneId, HTMLElement | null>>>({});
  const box = useRef<HTMLDivElement>(null);
  const projectsInHost = props.projectsInHost === true;
  const areas = useMemo(() => ownAreas(props.rightMode, projectsInHost), [props.rightMode, projectsInHost]);
  const { narrow, foldable } = useColumnsFit(box, areas.includes("projects") ? LEFT_WIDTH : 0, areas.includes("right") ? rightWidth(pane) : null);
  const area = useActiveArea(refs, areas, narrow, props.reveal ?? null, props.asked ?? 0);
  const { collapsed, off } = areasOff(pane, narrow, area.active);
  const remember = useScrollMemory(refs, off, areas, status, scroll);
  const cycle = useAreaCycle(refs, collapsed, areas);
  const stale = connection !== null && connection.state !== "live";
  const view: PaneView = { props, areas, refs, headingRef, narrow, foldable, area, collapsed, stale, remember };
  return (
    <div ref={box} data-testid={ROOT_TESTID} role="region" aria-label={t("shell.title")} data-connection={connection === null ? "unknown" : connection.state} data-narrow={narrow ? "true" : undefined} onKeyDown={narrow ? area.onKeyDown : cycle}>
      <style>{STYLE}</style>
      {headerRow(slots.headerEnd)}
      {lostBanner(props)}
      {slots.top}
      {narrow ? <AreaSwitch t={t} areas={areas} active={area.active} onShow={area.show} /> : null}
      <div data-part="body">{areas.map((id) => renderPane(id, view))}</div>
    </div>
  );
}
