// The board (screens.md §3, card P4-04): columns by owner attention, lanes, search and filters over one snapshot of the port.
// It has no scroll area of its own: the shell's area scrolls. Nothing is mounted by this card; P4-04b wires the port
// and the slot.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import type { BoardActionsPort, BoardPort, BoardSnapshot, BoardTask, PaneStatus, StepPort } from "../ports.ts";
import { BOARD_STYLE } from "../kit/board-style.ts";
import { AcceptDialog } from "../s1/accept-dialog.tsx";
import { StepCard, type CardForm } from "../s1/step-card.tsx";
import { stepsOf } from "../s1/step-commands.ts";
import { StepForm } from "../s1/step-form.tsx";
import { useOwnerReady } from "../s1/step-read.ts";
import { s1T } from "../s1/text.ts";
import { areaStatus } from "../state/use-data.ts";
import { timeZoneOf, useUiValue, type UiStore } from "../state/view-state.ts";
import { boardT, Card, type BoardTranslator, type CardLook } from "./card.tsx";
import { stamp } from "./board-commands.ts";
import { useCardActions } from "./card-actions.tsx";
import { Column, PAGE } from "./column.tsx";
import { activeFilters, matchesFilters, type Filters as FilterValues } from "./filter-match.ts";
import { SnapshotNotice } from "./snapshot-notice.tsx";
import { Filters } from "./filters.tsx";
import { COLUMNS, PLACE_TITLES, inColumnOrder, lanesOf, placeOf, standingOf, type Grouping, type Lane, type Place } from "./lanes.ts";
import { matchesSearch } from "./search.ts";
import type { WorkTypeChoice } from "./task-form.tsx";

interface Loaded {
  readonly data?: BoardSnapshot;
  /** When the shown snapshot was asked for. */
  readonly readAt?: number;
  readonly error?: { readonly details?: string };
}

const detailsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Loads on mount, on a new revision or reconnection of the single check, and on request; a late answer is dropped. */
function useBoard(port: BoardPort | undefined, store: UiStore, answered: number) {
  const revision = useUiValue(store, (s) => s.revision);
  const reconnects = useUiValue(store, (s) => s.reconnects);
  const [loaded, setLoaded] = useState<Loaded>({});
  const asked = useRef(0);
  const load = useCallback(() => {
    if (port === undefined) return;
    const mine = ++asked.current;
    const readAt = stamp();
    port.load().then(
      (data) => { if (mine === asked.current) setLoaded({ data, readAt }); },
      (error: unknown) => { if (mine === asked.current) setLoaded((old) => ({ ...old, error: { details: detailsOf(error) } })); },
    );
  }, [port]);
  useEffect(load, [load, revision, reconnects, answered]);
  const { data, error } = loaded;
  const status = areaStatus<BoardSnapshot>({ hasSource: port !== undefined, data, error, isEmpty: (d) => d.tasks.length === 0, onRetry: load });
  return { data, readAt: loaded.readAt ?? 0, status, load };
}

/** Loading, a failed first load, or the notice over data a failed refresh left behind. */
function statusNotice(t: BoardTranslator, status: PaneStatus): ReactNode {
  if (status.kind === "unconnected") return <p data-part="note">{t("shell.unconnected")}</p>;
  if (status.kind === "loading") return <p data-part="note" role="status">{t("common.loading")}</p>;
  const failure = status.kind === "error" ? status : status.staleError;
  if (failure === undefined) return null;
  const first = status.kind === "error";
  return (
    <div data-part={first ? "refusal" : "stale"} role={first ? "alert" : "status"}>
      {first ? null : <p>{t("shell.conn.stale")}</p>}
      <p>{t("shell.error.load")}</p>
      {failure.details === undefined ? null : <details><summary>{t("shell.error.details")}</summary><pre>{failure.details}</pre></details>}
      <button type="button" onClick={failure.onRetry}>{t("common.retry")}</button>
    </div>
  );
}

interface Cell {
  readonly lane: Lane;
  readonly phase: Place;
  readonly tasks: readonly BoardTask[];
}

/** Rows are lanes, cells are their columns with the cards in order. */
const gridOf = (tasks: readonly BoardTask[], grouping: Grouping, filters: FilterValues): Cell[][] => {
  const selected = filters["phase"] ?? [];
  const onlyClosed = selected.length > 0 && selected.every((p) => p === "archived" || p === "cancelled");
  const phases: Place[] = onlyClosed ? [] : [...COLUMNS];
  if (selected.includes("cancelled")) phases.push("cancelled");
  if (selected.includes("archived")) phases.push("archive");
  return lanesOf(tasks, grouping).map((lane) =>
    phases.map((phase) => ({ lane, phase, tasks: inColumnOrder(lane.tasks.filter((task) => placeOf(task) === phase)) })));
};

const keyOf = ({ lane, phase }: Cell): string => `${lane.id}\n${phase}`;

/** Where the arrows lead: up and down a column, left and right to the first card of the next column that has one. */
export function neighbour(rows: readonly (readonly (readonly string[])[])[], from: string, key: string): string | undefined {
  for (const row of rows) {
    const column = row.findIndex((ids) => ids.includes(from));
    if (column < 0) continue;
    const at = row[column]!.indexOf(from);
    if (key === "ArrowDown") return row[column]![at + 1];
    if (key === "ArrowUp") return row[column]![at - 1];
    const aside = key === "ArrowRight" ? row.slice(column + 1) : row.slice(0, column).reverse();
    return aside.find((ids) => ids.length > 0)?.[0];
  }
  return undefined;
}

const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

/** The whole card into view; its scroll margin keeps it below the sticky heading of the column. */
const reveal = (card: Element): void => card.scrollIntoView?.({ block: "nearest", inline: "nearest" });

const cardOf = (root: HTMLElement, taskId: string): HTMLElement | undefined =>
  Array.from(root.querySelectorAll<HTMLElement>("[data-task-id]")).find((el) => el.dataset["taskId"] === taskId);

type IdRows = () => readonly (readonly (readonly string[])[])[];

/** Where the focus lands when its card is gone: the card Tab reaches, else the search field. */
const fallbackOf = (root: HTMLElement): HTMLElement | null =>
  root.querySelector<HTMLElement>('[data-task-id][tabindex="0"]') ?? root.querySelector<HTMLElement>('input[type="search"]');

/** Brings the focus to the card asked for, and back to a focused card that a redraw replaced or removed. */
function useCardFocus(cursor: string | null) {
  const root = useRef<HTMLDivElement>(null);
  const wanted = useRef<string | null>(null);
  const focused = useRef<Element | null>(null);

  useLayoutEffect(() => {
    // A card that moved to another column is a new element: the focus goes back to it without scrolling.
    const lost = focused.current !== null && !focused.current.isConnected && document.activeElement === document.body;
    const target = wanted.current ?? (lost ? cursor : null);
    const element = target === null ? undefined : cardOf(root.current!, target);
    if (element === undefined) {
      if (lost) fallbackOf(root.current!)?.focus({ preventScroll: true });
      return;
    }
    const asked = wanted.current !== null;
    element.focus({ preventScroll: !asked });
    // The browser leaves a partly visible card where it is.
    if (asked) reveal(element);
    wanted.current = null;
  });

  const onBlur = (event: FocusEvent) => {
    const left = event.target;
    // A removed element stays remembered; one the user walked away from is forgotten.
    queueMicrotask(() => {
      if (left.isConnected && document.activeElement !== left && focused.current === left) focused.current = null;
    });
  };
  return {
    root,
    onBlur,
    remember: (element: Element | null) => { focused.current = element; },
    want: (taskId: string) => { wanted.current = taskId; },
    /** The card that has the focus, also while a redraw is replacing it. */
    held: (): string | null => (focused.current as HTMLElement | null)?.dataset["taskId"] ?? null,
  };
}

/** The card a key was pressed on; keys with a modifier are not the board's. */
function keyedCard(event: KeyboardEvent): string | undefined {
  if (event.altKey || event.ctrlKey || event.metaKey) return undefined;
  return (event.target as HTMLElement).dataset["taskId"];
}

/** How long after a step was sent Enter on its card does not open the task. */
const QUIET_MS = 1000;

/** The remembered card and the keys on it. */
function useCursor(onOpen: (taskId: string) => void) {
  const [cursor, setCursor] = useState<string | null>(null);
  const focus = useCardFocus(cursor);
  /** The card a step was just sent from: a quick second Enter there is the same press, not «open the task». */
  const quiet = useRef<{ readonly taskId: string; readonly until: number }>(undefined);
  const hush = (taskId: string) => { quiet.current = { taskId, until: Date.now() + QUIET_MS }; };
  const hushed = (taskId: string): boolean => quiet.current?.taskId === taskId && Date.now() < quiet.current.until;

  const onFocus = (event: FocusEvent) => {
    const taskId = (event.target as HTMLElement).dataset["taskId"];
    focus.remember(taskId === undefined ? null : event.target);
    if (taskId !== undefined) setCursor(taskId);
  };
  const move = (next: string | undefined) => {
    if (next === undefined) return;
    focus.want(next);
    setCursor(next);
  };
  const onKeyDown = (event: KeyboardEvent, rows: IdRows) => {
    const taskId = keyedCard(event);
    if (taskId === undefined) return;
    if (event.key === "Enter") { if (!hushed(taskId)) onOpen(taskId); }
    else if (ARROWS.includes(event.key)) step(neighbour(rows(), taskId, event.key), event);
    else return;
    event.preventDefault();
  };
  /** Down from the last shown card of a column leads to its «more», when there is one. */
  const step = (next: string | undefined, event: KeyboardEvent) => {
    if (next !== undefined || event.key !== "ArrowDown") return move(next);
    (event.target as HTMLElement).closest("[data-column]")?.querySelector<HTMLElement>('[data-part="more"]')?.focus();
  };
  /** Tab has moved the focus itself; a click must not move the board under the pointer. */
  const onKeyUp = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (event.key === "Tab" && target.dataset["taskId"] !== undefined) reveal(target);
  };
  return { root: focus.root, cursor, onFocus, onBlur: focus.onBlur, onKeyDown, onKeyUp, move, held: focus.held, hush };
}

interface Pages {
  /** What narrows and groups the board: another one starts every column at one page again. */
  readonly view: string;
  /** The snapshot the counts have seen. */
  readonly data: BoardSnapshot;
  readonly shown: Readonly<Record<string, number>>;
}

/** The pages that hold the focused card, for the columns that show less. */
function grownFor(columns: readonly Cell[], held: string | null, shown: Pages["shown"]): Record<string, number> {
  const grown: Record<string, number> = {};
  for (const cell of columns) {
    const needed = Math.ceil((cell.tasks.findIndex((task) => task.taskId === held) + 1) / PAGE) * PAGE;
    if (needed > (shown[keyOf(cell)] ?? PAGE)) grown[keyOf(cell)] = needed;
  }
  return grown;
}

/**
 * How many cards each column shows. A new snapshot keeps the numbers and grows a column whose focused card fell past
 * them; another filter, search, project or grouping starts at one page again.
 */
function usePages(view: string, data: BoardSnapshot) {
  const [state, setState] = useState<Pages>({ view, data, shown: {} });
  const sameView = state.view === view;
  const kept = sameView ? state.shown : {};
  return (columns: readonly Cell[], held: string | null) => {
    const fresh = sameView && state.data !== data;
    const shown = fresh ? { ...kept, ...grownFor(columns, held, kept) } : kept;
    if (!sameView || fresh) setState({ view, data, shown });
    const shownOf = (cell: Cell): number => shown[keyOf(cell)] ?? PAGE;
    return { shownOf, more: (cell: Cell) => setState({ view, data, shown: { ...shown, [keyOf(cell)]: shownOf(cell) + PAGE } }) };
  };
}

/**
 * The message that stands in place of the columns, or the lanes of what passes the project, filters and search.
 * Before the first answer (`loading`) the columns stand empty and nothing is said about the tasks.
 */
function contentOf(t: BoardTranslator, tasks: readonly BoardTask[], view: { readonly projectId: string | null; readonly filters: FilterValues; readonly search: string; readonly loading: boolean }, grouping: Grouping) {
  const { projectId, filters, search } = view;
  if (view.loading) return { message: null, rows: gridOf([], "none", filters) };
  const scope = tasks.filter((task) => projectId === null || task.project.id === projectId);
  if (scope.length === 0) return { message: t(projectId === null ? "board.empty.all" : "board.empty.project"), rows: [] };
  // Both the chips and the search can empty the board; the way back clears both.
  const visible = scope.filter((task) => matchesFilters(task, filters) && matchesSearch(task, search));
  const restricted = activeFilters(filters).length > 0 || search.trim() !== "";
  if (visible.length === 0 && restricted) return { message: t("board.empty.filtered"), rows: [], resettable: true };
  return { message: null, rows: gridOf(visible, grouping, filters) };
}

/** One row of columns; under a heading of its own when the board is grouped. */
function laneView(t: BoardTranslator, row: readonly Cell[], grouping: Grouping, columns: ReactNode): ReactNode {
  const { lane } = row[0]!;
  if (grouping === "none") return <div key="all" data-part="single">{columns}</div>;
  return (
    <section key={lane.id} data-lane={lane.id}>
      <h3>{lane.name === null ? t("board.unassigned") : lane.name || t("board.unknown")}</h3>
      {columns}
    </section>
  );
}

/** The columns at their narrowest, as the style below lays them out: 240 px each and 8 px between. */
const widthOf = (columns: number): number | undefined => (columns <= 1 ? undefined : columns * 248 - 8);

/** The visible width of the board, for what must not be wider than it while the columns are. */
function useViewWidth() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const board = root.current!;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => board.style.setProperty("--board-view", `${board.clientWidth}px`));
    observer.observe(board);
    return () => observer.disconnect();
  }, []);
  return root;
}

const STYLE = `
[data-testid="board"] { padding: 4px 12px 12px; }
[data-testid="board"] [data-part="bar"] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
[data-testid="board"] [data-part="bar"] input[type="search"] { flex: 1 1 220px; min-width: 0; }
[data-testid="board"] [data-part="bar"] label { display: flex; align-items: center; gap: 4px; }
[data-testid="board"] input[type="search"], [data-testid="board"] select, [data-testid="board"] button { font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: 4px; padding: 3px 8px; }
[data-testid="board"] summary { cursor: pointer; padding: 4px 0; }
[data-testid="board"] [data-part="groups"] { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; }
[data-testid="board"] fieldset { border: 1px solid var(--border); border-radius: 4px; min-width: 0; max-width: 260px; }
[data-testid="board"] fieldset label { display: flex; align-items: baseline; gap: 4px; overflow-wrap: anywhere; }
[data-testid="board"] [data-part="chips"] { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0; }
[data-testid="board"] [data-part="chip"]::after { content: " ×"; color: var(--muted-foreground); }
[data-testid="board"] [data-lane] > h3 { position: sticky; left: 0; width: fit-content; margin: 8px 0 0; font-size: 13px; }
[data-testid="board"] [data-part="id"], [data-testid="board"] [data-part="context"], [data-testid="board"] [data-part="attempt"], [data-testid="board"] [data-part="event"], [data-testid="board"] [data-part="note"] { color: var(--muted-foreground); }
[data-testid="board"] [data-part="status"] { display: flex; flex-wrap: wrap; column-gap: 6px; }
[data-testid="board"] [data-part="label"] { font-weight: 600; }
[data-testid="board"] [data-part="stale"], [data-testid="board"] [data-part="refusal"] { margin: 6px 0; padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; }
[data-testid="board"] [data-part="skeleton"] { min-height: 64px; margin-bottom: 4px; border: 1px dashed var(--border); border-radius: 6px; }
[data-testid="board"] [data-part="reports"] { position: sticky; left: 12px; box-sizing: border-box; width: calc(var(--board-view, 100%) - 24px); }
/* A box with a horizontal scroll has a vertical one too, and the headings of the columns would stick to it instead of
   the area: so only on a narrow panel. An open card menu gets room under the last card instead of its own scroll. */
[data-narrow="true"] [data-part="board-scroll"] { overflow-x: auto; }
[data-narrow="true"] [data-part="board-scroll"]:has([role="menu"]) { padding-bottom: 160px; }
[data-narrow="true"] [data-part="board-scroll"] [data-part="reports"] { left: 0; }
[data-testid="board"] [data-part="fresh"] { margin-bottom: 8px; }
[data-testid="board"] article { position: relative; }
[data-testid="board"] [data-part="menu-host"] { position: absolute; top: 2px; right: 2px; }
[data-testid="board"] [data-part="menu-button"] { display: block; min-width: 26px; min-height: 24px; padding: 0; line-height: 1; border-color: transparent; }
[data-testid="board"] [data-part="menu-button"][aria-disabled="true"] { opacity: 0.4; }
[data-testid="board"] [role="menu"] { position: absolute; top: 100%; right: 0; z-index: 5; display: flex; flex-direction: column; width: max-content; min-width: 160px; max-width: 220px; padding: 4px; border: 1px solid var(--border); border-radius: 6px; background: var(--background); box-shadow: 0 4px 12px rgb(0 0 0 / 0.25); cursor: default; }
[data-testid="board"] [role="group"] { display: flex; flex-direction: column; }
[data-testid="board"] [data-part="menu-title"] { padding: 2px 8px; color: var(--muted-foreground); }
[data-testid="board"] [role="menuitem"] { min-height: 28px; border-color: transparent; text-align: left; }
[data-testid="board"] [data-part="flight"] { font-weight: 600; color: var(--muted-foreground); }
[data-testid="board"] [data-part="notice"] { display: flex; flex-wrap: wrap; align-items: center; column-gap: 8px; margin: 6px 0; padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; overflow-wrap: anywhere; }
[data-testid="board"] [data-part="notice"] p { margin: 0; }
[data-testid="board"] [data-part="snapshot"] { margin: 6px 0; padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; overflow-wrap: anywhere; }
[data-testid="board"] [data-part="snapshot"] p { margin: 0; }
[data-testid="board"] [data-part="notice"] > p, [data-testid="board"] [data-part="notice"] > details { flex-basis: 100%; }
[data-testid="board"] [data-part="notice"] > button { margin-left: auto; }
[data-testid="board"] [data-part="step-block"] { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; margin-top: 6px; cursor: default; overflow-wrap: anywhere; }
[data-testid="board"] [data-part="step-block"] p { margin: 0; }
[data-testid="board"] [data-part="step"] { min-height: 28px; padding: 3px 12px; border: 1px solid var(--primary); border-radius: 6px; background: var(--primary); color: var(--primary-foreground); font: inherit; font-weight: 600; cursor: pointer; }
[data-testid="board"] [data-part="step"][aria-disabled="true"] { opacity: 0.5; cursor: default; }
[data-testid="board"] [data-part="step-note"] { color: var(--muted-foreground); }
[data-testid="board"] [data-part="check-report"] ul { margin: 2px 0 0; padding-left: 16px; }
[data-testid="board"] [data-part="check-report"] code { font-size: 11px; }
[data-testid="board"] [data-part="step-reason"] { font-weight: 600; }
[data-testid="board"] [data-part="step-reason"][data-why="failed"], [data-testid="board"] [data-part="step-block"] [role="alert"] { font-weight: 600; color: var(--destructive); }
[data-testid="board"] :focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: -2px; }
`;

export interface BoardProps {
  readonly emptyAction?: ReactNode;
  readonly refresh?: ReactNode;
  readonly store: UiStore;
  /** Absent: nothing is wired, so nothing is claimed about the tasks. */
  readonly port?: BoardPort | undefined;
  readonly inspect?: ((id: string) => void) | undefined;
  readonly onOpenTask: (taskId: string) => void;
  /** Absent: the board shows and changes nothing (P4-05). */
  readonly actions?: BoardActionsPort | undefined;
  /** The button of the next step on every card (P4-14); absent: there is none. */
  readonly steps?: StepPort | undefined;
  /** Kinds of work for the forms of a task (D372); P4-12b gives them. */
  readonly workTypes?: readonly WorkTypeChoice[] | undefined;
  readonly now?: (() => number) | undefined;
  readonly t?: BoardTranslator;
}

/** The buttons of steps of the cards and the one form opened from them. */
function useCardSteps(port: StepPort | undefined, store: UiStore, onSent: (taskId: string) => void) {
  const revision = useUiValue(store, (s) => `${s.revision}:${s.reconnects}`);
  const owner = useOwnerReady(port, revision);
  const [form, setForm] = useState<CardForm | null>(null);
  if (port === undefined) return { button: () => null, form: null };
  const button = (task: BoardTask, tabbable: boolean) => {
    const { line } = standingOf(task);
    const shownStep = task.availability === "blocked" ? undefined
      : line === "board.state.silent" ? "silent"
      : line === "board.state.threadFailed" ? "threadFailed"
      : line === "board.awaitingAction" ? "threadStarted"
      : line === "board.state.running" || line === "board.state.question" ? "working" : undefined;
    return <StepCard shownStep={shownStep} port={port} taskId={task.taskId} phase={task.phase} revision={`${revision}:${task.rev}`} owner={owner}
      tabbable={tabbable} onForm={setForm} onSent={onSent} onDiagnostics={store.askDiagnostics} />;
  };
  const close = () => {
    form?.opener.focus();
    setForm(null);
  };
  const opened = () => {
    if (form === null) return null;
    const key = `${form.kind}:${form.taskId}`;
    if (form.kind === "accept") {
      return <AcceptDialog changed={form.changed} key={key} t={s1T} port={port} taskId={form.taskId} revision={revision} owner={owner} onClose={close}
        onSend={(at) => { form.onSend(at); setForm(null); }} />;
    }
    return <StepForm key={key} t={s1T} port={port} kind={form.kind} taskId={form.taskId} onClose={close}
      onSend={(input) => { form.onSend(input); setForm(null); }} />;
  };
  return { button, form: opened() };
}

/** The loaded board: what narrows it, then the message or the lanes. */
/** What stands for the snapshot before the first answer. */
const NOTHING_YET: BoardSnapshot = { nodes: [], tasks: [] };

/** The tasks whose outcome the window no longer waits for (D1136). */
function useLate(port: BoardPort | undefined): ReadonlySet<string> {
  const feed = port?.late ?? NEVER_LATE;
  return useSyncExternalStore(feed.subscribe, feed.get, feed.get);
}
const NOBODY: ReadonlySet<string> = new Set();
const NEVER_LATE: NonNullable<BoardPort["late"]> = { get: () => NOBODY, subscribe: () => () => undefined };

function Content({ refresh, emptyAction, store, inspect, port, data: snapshot = NOTHING_YET, readAt, reload, onOpenTask, actions, steps, workTypes, now = Date.now, t = boardT }: BoardProps & {
  readonly data?: BoardSnapshot | undefined;
  readonly readAt: number;
  readonly reload: () => void;
}) {
  const loading = snapshot === NOTHING_YET;
  const late = useLate(port);
  const [grouping, setGrouping] = useState<Grouping>("none");
  const projectId = useUiValue(store, (s) => s.view.projectId);
  const filters = useUiValue(store, (s) => s.view.filters);
  const search = useUiValue(store, (s) => s.search);
  const timeZone = useUiValue(store, (s) => timeZoneOf(s.view));
  const selected = useUiValue(store, (s) => s.selectedTaskId);
  const cursor = useCursor(onOpenTask);
  const cards = useCardActions({ port: actions, store, data: snapshot, readAt, t, reload, focus: cursor.move, workTypes });
  /** The snapshot with the commands that are on their way drawn over it. */
  const data = cards.data;
  const paging = usePages(JSON.stringify([projectId, filters, search, grouping]), data);

  const { message, rows, resettable } = contentOf(t, data.tasks, { projectId, filters, search, loading }, grouping);
  const first = emptyAction != null && message !== null && !resettable && !search.trim() && activeFilters(filters).length === 0;
  /** The button goes away with the message: the focus goes to the search field. */
  const reset = () => {
    activeFilters(filters).forEach(([key]) => store.setFilter(key, []));
    store.setSearch("");
    cursor.root.current?.querySelector<HTMLElement>('input[type="search"]')?.focus();
  };

  const pages = paging(rows.flat(), cursor.held());
  const idsOf = (cell: Cell) => cell.tasks.slice(0, pages.shownOf(cell)).map((task) => task.taskId);
  const idRows = () => rows.map((row) => row.map(idsOf));
  /** Tab reaches one card of each lane: the remembered one, else the first. Arrows stay inside the lane. */
  const tabbableOf = (row: readonly Cell[]): string | null => {
    const ids = row.flatMap(idsOf);
    return cursor.cursor !== null && ids.includes(cursor.cursor) ? cursor.cursor : (ids[0] ?? null);
  };

  const look: CardLook = { t, nodes: new Map(data.nodes.map((node) => [node.nodeId, node])), projectBoard: projectId !== null, now: now(), timeZone };
  const step = useCardSteps(steps, store, cursor.hush);
  const card = (task: BoardTask, isTabbable: boolean) => {
    const controls = cards.controls(task, isTabbable);
    const extra = { inspect, selected: selected === task.taskId, late: late.has(task.taskId), ...(steps === undefined ? {} : { step: step.button(task, isTabbable) }) };
    return <Card look={look} task={task} tabbable={isTabbable} onOpen={onOpenTask} controls={{ ...controls, ...extra }} />;
  };
  /** The button moves below the new cards or goes away: the focus goes to the first of them, so it stays in sight. */
  const more = (cell: Cell) => {
    cursor.move(cell.tasks[pages.shownOf(cell)]?.taskId);
    pages.more(cell);
  };
  const columns = (row: Cell[]) => {
    const tabbable = tabbableOf(row);
    return (
      <div data-part="columns">
        {row.map((cell) => {
          return <Column key={cell.phase} t={t} phase={cell.phase} title={t(PLACE_TITLES[cell.phase])} heading={grouping === "none" ? "h3" : "h4"}
            tasks={cell.tasks} shown={pages.shownOf(cell)} tabbable={tabbable} loading={loading} onMore={() => more(cell)} card={card} />;
        })}
      </div>
    );
  };

  return (
    <div data-part="surface" ref={cursor.root} onFocus={cursor.onFocus} onBlur={cursor.onBlur} onKeyUp={cursor.onKeyUp}
      onKeyDown={(event) => { if (!cards.onKeyDown(event)) cursor.onKeyDown(event, idRows); }}>
      {first ? refresh : <Filters refresh={refresh} t={t} store={store} data={data} grouping={grouping} onGrouping={setGrouping} />}
      {/* On a narrow panel only this scrolls sideways: the heading, the search and the buttons stay (T1537). */}
      <div data-part="board-scroll" data-extra={(rows[0]?.length ?? 0) > COLUMNS.length || undefined}>
        {/* As wide as the columns, so what is said stays at the visible edge while the board is scrolled sideways. */}
        <div data-part="wide" style={{ minWidth: widthOf(rows[0]?.length ?? 0) }}>
          <div data-part="reports">
            <SnapshotNotice t={t} notice={data.notice} shown={data.tasks.length} />
            {cards.notice}
            {cards.dialog}
            {step.form}
          </div>
          {first ? emptyAction : message === null ? null : <p data-part="note">{message}</p>}
          {resettable === true ? <button type="button" onClick={reset}>{t("board.empty.reset")}</button> : null}
          {rows.map((row) => laneView(t, row, grouping, columns(row)))}
        </div>
      </div>
    </div>
  );
}

export function Board(props: BoardProps) {
  const { store, port, t = boardT } = props;
  // Every answer to a command of a step may move a card: the board is read again.
  const commands = stepsOf(props.steps);
  const answeredNow = () => commands.state().answered;
  const answered = useSyncExternalStore(commands.subscribe, answeredNow, answeredNow);
  const { data, readAt, status, load } = useBoard(port, store, answered);
  const root = useViewWidth();
  return (
    <div ref={root} data-testid="board" aria-label={t("board.name")} role="group">
      <style>{STYLE}{BOARD_STYLE}</style>
      {statusNotice(t, status)}
      {status.kind === "unconnected" || status.kind === "error" ? props.refresh : <Content {...props} data={data} readAt={readAt} reload={load} />}
    </div>
  );
}
