// T1505-2: a panel too narrow for the columns shows one area at a time. Here: when that is, which area it is, and the
// switch. All areas stay mounted (the slot contract); the hidden ones are inert. The saved collapse choice is not touched.
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { ShellKey, ShellTranslator } from "./i18n.ts";
import { CENTER_MIN_WIDTH, RIGHT_COLLAPSED } from "./pane-state.ts";
import type { PaneId } from "./slots.ts";

/** Below this width of the panel the columns do not fit: the left one, the centre and the right one (0: none). */
const narrowBelow = (leftColumn: number, rightColumn: number): number => leftColumn + CENTER_MIN_WIDTH + rightColumn;

/**
 * Whether the columns fit the panel. `left`: the width of the projects column, 0 without one; `right`: the width of its
 * right column now, null without one. `foldable`: they
 * would fit with that column folded, so the narrow view offers to fold it.
 */
export function useColumnsFit(box: RefObject<HTMLElement | null>, left: number, right: number | null): { readonly narrow: boolean; readonly foldable: boolean } {
  const width = usePanelWidth(box);
  const below = (column: number): boolean => width > 0 && width < narrowBelow(left, column);
  const narrow = below(right ?? 0);
  return { narrow, foldable: narrow && right !== null && !below(RIGHT_COLLAPSED) };
}

/** The panel's own width, not the window's; 0 while unmeasured (or without an observer): that is not narrow. */
function usePanelWidth(box: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (box.current === null || typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver((entries) => setWidth(entries.at(-1)!.contentRect.width));
    sizes.observe(box.current);
    return () => sizes.disconnect();
  }, [box]);
  return width;
}

type PaneRefs = RefObject<Partial<Record<PaneId, HTMLElement | null>>>;

export interface ActiveArea {
  readonly active: PaneId;
  show(id: PaneId): void;
  /** An area took the focus: it stays on screen if the panel gets narrow. */
  focused(id: PaneId): void;
  /** F6 / Shift+F6 in a narrow panel: the next area comes on screen and takes the focus. */
  onKeyDown(event: KeyboardEvent<HTMLElement>): void;
}

/** The focus is in an area that the right one is about to replace. */
const focusLeftBehind = (refs: PaneRefs, areas: readonly PaneId[]): boolean =>
  areas.some((id) => id !== "right" && refs.current[id]?.contains(document.activeElement));

/** The switch goes with the narrow view, and the focus it holds would go with it. */
const switchFocused = (): boolean => document.activeElement?.closest('[data-part="switch"]') != null;

/**
 * What a change of the panel brings on screen: the last used area when it gets narrow, the right one for a newly
 * selected task. Decided while rendering, so the area holding the focus is never hidden even for one commit.
 */
function useBroughtArea(refs: PaneRefs, areas: readonly PaneId[], narrow: boolean, reveal: string | null, last: RefObject<PaneId>,
  toFocus: RefObject<PaneId | null>, show: (id: PaneId) => void): void {
  const [was, setWas] = useState({ narrow: false, reveal });
  if (narrow === was.narrow && reveal === was.reveal) return;
  setWas({ narrow, reveal });
  if (!narrow) {
    // What the switch showed takes its focus.
    if (was.narrow && switchFocused()) toFocus.current = last.current;
    return;
  }
  if (!was.narrow) return show(last.current!);
  if (reveal === null || !areas.includes("right")) return;
  // Read before the commit: a browser drops the focus of an element the moment its area turns inert.
  if (focusLeftBehind(refs, areas)) toFocus.current = "right";
  show("right");
}

/**
 * A new `asked` is a request for the centre: a section tab (D1143) or «Диагностика» from a step (D1123). A narrow panel
 * gives its heading the focus. Showing another area, it brings the centre first and focuses in the next commit, after
 * whatever answered the request has moved the focus itself; with the centre on screen that answer keeps the last word.
 */
function useAskedCentre(refs: PaneRefs, narrow: boolean, active: PaneId, asked: number, show: (id: PaneId) => void): void {
  const answered = useRef(asked);
  const pending = useRef(false);
  useLayoutEffect(() => {
    const focusHeading = () => refs.current.board?.querySelector<HTMLElement>("[data-area-heading]")?.focus();
    if (pending.current && active === "board") {
      pending.current = false;
      focusHeading();
    }
    if (answered.current === asked) return;
    answered.current = asked;
    if (!narrow) return;
    if (active === "board") return focusHeading();
    pending.current = true;
    show("board");
  });
}

/** `reveal`: a new non-empty value (the selected task) brings the right area on screen; `asked` — see `useAskedCentre`. */
export function useActiveArea(refs: PaneRefs, areas: readonly PaneId[], narrow: boolean, reveal: string | null, asked: number): ActiveArea {
  const [active, setActive] = useState<PaneId>("board");
  const last = useRef<PaneId>("board");
  const toFocus = useRef<PaneId | null>(null);
  useBroughtArea(refs, areas, narrow, reveal, last, toFocus, setActive);
  // Whatever put the area on screen (the focus, the switch, a task), it is the one to keep for the next narrowing.
  useLayoutEffect(() => { if (narrow) last.current = active; }, [narrow, active]);
  useAskedCentre(refs, narrow, active, asked, setActive);
  useLayoutEffect(() => {
    if (toFocus.current === null) return;
    refs.current[toFocus.current]?.focus();
    toFocus.current = null;
  });
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "F6") return;
    event.preventDefault();
    const next = areas[(areas.indexOf(active) + (event.shiftKey ? areas.length - 1 : 1)) % areas.length]!;
    toFocus.current = next;
    setActive(next);
  }, [active, areas]);
  return { active, show: setActive, focused: (id) => { last.current = id; }, onKeyDown };
}

const LABEL = { projects: "shell.strip.projects", board: "shell.section.board", right: "shell.strip.right" } as const satisfies Record<PaneId, ShellKey>;

const STYLE = `
[data-part="switch"] { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px 8px; border-bottom: 1px solid var(--border); }
[data-part="switch"] button { flex: 1 1 0; min-height: 28px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: 4px; cursor: pointer; }
[data-part="switch"] button[aria-pressed="true"] { background: var(--muted); font-weight: 600; }
[data-narrow="true"] [data-part="pane"] { flex: 1 1 0 !important; min-width: 0 !important; border: 0 !important; }
[data-narrow="true"] [data-part="pane"][hidden] { display: none; }
/* The header and this switch take at most a third of the panel; the header scrolls in itself (T1532). */
[data-narrow="true"] > [data-part="header"] { flex: none; align-items: flex-start; min-height: 0; max-height: calc(33% - 38px); overflow-y: auto; }
[data-narrow="true"] [data-part="slice-line"] { max-height: none; overflow: visible; }
`;

export function AreaSwitch({ t, areas, active, onShow }: { readonly t: ShellTranslator; readonly areas: readonly PaneId[]; readonly active: PaneId; readonly onShow: (id: PaneId) => void }) {
  // One area needs no switch; the narrow panel keeps its rules.
  if (areas.length < 2) return <style>{STYLE}</style>;
  return (
    <div data-part="switch" data-testid="area-switch" role="group" aria-label={t("shell.areas.switch")}>
      <style>{STYLE}</style>
      {areas.map((id) => (
        <button key={id} type="button" aria-pressed={id === active} onClick={() => onShow(id)}>{t(LABEL[id])}</button>
      ))}
    </div>
  );
}
