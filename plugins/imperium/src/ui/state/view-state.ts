// ui-store (P4-02, ADR-0004 §3.2а п.4): выбор, фильтры, раскладка, прокрутка и связь живут вне React-деревьев, потому
// что BB монтирует тело вкладки, шапку и хост-вкладки раздельно. Здесь же — запись вида через порт.
import { useSyncExternalStore } from "react";
import { viewSchema } from "../../core/application/view/view-state.ts";
import { DEFAULT_TIME_ZONE } from "../i18n/format.ts";
import type { ConnectionInfo, PaneState, ScrollStorage, ViewState, ViewStatePort } from "../ports.ts";

export const EMPTY_VIEW: ViewState = { projectId: null, filters: {}, panes: null };

export interface UiState {
  readonly view: ViewState;
  readonly selectedTaskId: string | null;
  /** null: «не подключено». */
  readonly connection: ConnectionInfo | null;
  /** The last attempt to load or save the view failed. */
  readonly saveFailed: boolean;
  /** Revision of the server data the check has seen; areas reload when it changes. null before the first answer. */
  readonly revision: number | null;
  /** Number of reconnections of the check. An area that applied its snapshot at a smaller one passes `reconnected: true`. */
  readonly reconnects: number;
  /** A part of the window asked to show «Диагностика» this many times (D1123). */
  readonly diagnosticsAsked: number;
  readonly launchSettingsAsked: boolean;
  readonly runCreationAsked: number;
  /** Search text: not a view setting, never saved. */
  readonly search: string;
}

export const timeZoneOf = (view: ViewState): string => view.timeZone ?? DEFAULT_TIME_ZONE;

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const samePanes = (a: PaneState | null, b: PaneState): boolean =>
  a !== null && a.leftCollapsed === b.leftCollapsed && a.rightCollapsed === b.rightCollapsed;

/**
 * What the server would take: the same schema, so a refused value never reaches the store and blocks later saves.
 * The schema lets an own "__proto__" key through unchecked and drops it, so it is refused here.
 */
const accepted = (view: ViewState): boolean => !Object.hasOwn(view.filters, "__proto__") && viewSchema.safeParse(view).success;

/** `Intl` knows the zones; no list of our own. */
function knownZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("ru-RU", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The same object when the filter does not change; an empty list removes it. */
function withFilter(filters: ViewState["filters"], name: string, values: readonly string[]): ViewState["filters"] {
  // Only own keys: "constructor" is a valid filter name.
  if (sameList((Object.hasOwn(filters, name) ? filters[name] : undefined) ?? [], values)) return filters;
  const { [name]: _old, ...rest } = filters;
  return values.length === 0 ? rest : { ...rest, [name]: values };
}

/** The port's view for every field the user has not touched, leaving out whatever the server would refuse. */
function adopted(current: ViewState, incoming: ViewState, dirty: ReadonlySet<keyof ViewState>): ViewState {
  let view: ViewState = { ...EMPTY_VIEW, ...Object.fromEntries([...dirty].map((field) => [field, current[field]])) };
  const take = <K extends keyof ViewState>(field: K, value: ViewState[K]): void => {
    if (dirty.has(field)) return;
    const next = { ...view, [field]: value };
    if (accepted(next)) view = next;
  };
  take("projectId", incoming.projectId);
  for (const [name, values] of Object.entries(incoming.filters)) take("filters", { ...view.filters, [name]: values });
  take("panes", incoming.panes);
  if (incoming.timeZone !== undefined && knownZone(incoming.timeZone)) take("timeZone", incoming.timeZone);
  return view;
}

/** The kept view: the user's edits, which of them are not saved yet, and what comes from the port. */
function viewEditing(current: () => ViewState, replace: (view: ViewState) => void) {
  const listeners = new Set<() => void>();
  /** View fields the user changed that are not saved yet: a late load must not override them. */
  const dirty = new Set<keyof ViewState>();

  const edit = <K extends keyof ViewState>(field: K, value: ViewState[K]): void => {
    dirty.add(field);
    replace({ ...current(), [field]: value });
    for (const listener of [...listeners]) listener();
  };
  /** false: refused, nothing changed. */
  const offer = <K extends keyof ViewState>(field: K, value: ViewState[K]): boolean => {
    if (current()[field] === value) return true;
    if (!accepted({ ...current(), [field]: value })) return false;
    edit(field, value);
    return true;
  };

  return {
    onEdit(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    selectProject: (projectId: string | null): boolean => offer("projectId", projectId),
    setFilter: (name: string, values: readonly string[]): boolean => offer("filters", withFilter(current().filters, name, values)),
    setTimeZone: (timeZone: string): boolean => knownZone(timeZone) && offer("timeZone", timeZone),
    setPanes: (panes: PaneState): boolean => samePanes(current().panes, panes) || offer("panes", panes),
    hydrate(view: ViewState): void {
      replace(adopted(current(), view, dirty));
    },
    unsaved: (): boolean => dirty.size > 0,
    saved(sent: ViewState): void {
      for (const field of [...dirty]) if (current()[field] === sent[field]) dirty.delete(field);
    },
  };
}

/** Positions live on this client only (ui-risks Р10). */
function scrollMemory(storage: ScrollStorage | undefined) {
  const scroll: Record<string, number> = { ...storage?.load() };
  return {
    scrollOf: (key: string): number => scroll[key] ?? 0,
    rememberScroll(key: string, top: number): void {
      if (scroll[key] === top) return;
      scroll[key] = top;
      storage?.save(scroll);
    },
  };
}

export function createUiStore(options: { readonly scrollStorage?: ScrollStorage } = {}) {
  let state: UiState = { view: EMPTY_VIEW, selectedTaskId: null, connection: null, saveFailed: false, revision: null, reconnects: 0, runCreationAsked: 0, diagnosticsAsked: 0, launchSettingsAsked: false, search: "" };
  const listeners = new Set<() => void>();
  /** Presses on a task, the chosen one included: a narrow panel shows the task again. */
  let picks = 0;

  const set = (patch: Partial<UiState>): void => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  /** Sets one value; the same value notifies nobody. */
  const put = <K extends keyof UiState>(key: K, value: UiState[K]): void => {
    if (state[key] !== value) set({ [key]: value });
  };

  return {
    get: (): UiState => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    selectTask(selectedTaskId: string | null): void {
      if (selectedTaskId !== null) picks += 1;
      set({ selectedTaskId });
    },
    picks: (): number => picks,
    askRunCreation: (): void => set({ runCreationAsked: state.runCreationAsked + 1 }),
    askDiagnostics: (): void => set({ diagnosticsAsked: state.diagnosticsAsked + 1 }),
    askLaunchSettings: (): void => set({ launchSettingsAsked: true }),
    openedLaunchSettings: (): void => set({ launchSettingsAsked: false }),
    setConnection: (connection: ConnectionInfo | null): void => put("connection", connection),
    setSaveFailed: (saveFailed: boolean): void => put("saveFailed", saveFailed),
    /** One update, so no area sees the new revision without the reconnection that brought it. */
    setRevision(revision: number, reconnected: boolean): void {
      if (reconnected) set({ revision, reconnects: state.reconnects + 1 });
      else put("revision", revision);
    },
    setSearch: (search: string): void => put("search", search),
    // The chosen task belongs to the project (D1036): another project — chosen, loaded or updated — takes it off in the
    // same write, so no area reads the new project with the old task. To open a task elsewhere: project first, then task.
    ...viewEditing(() => state.view, (view) => set(view.projectId === state.view.projectId ? { view } : { view, selectedTaskId: null })),
    ...scrollMemory(options.scrollStorage),
  };
}

export type UiStore = ReturnType<typeof createUiStore>;

export function useUiValue<T>(store: UiStore, select: (state: UiState) => T): T {
  const read = () => select(store.get());
  return useSyncExternalStore(store.subscribe, read, read);
}

/**
 * Keeps one store in step with one port. Loads and saves run one after another, so a slow load never races a save.
 * Nothing is saved before a load succeeded: an unread server value must not be overwritten.
 */
export function createViewPersistence(store: UiStore, port: ViewStatePort) {
  let rev: number | null = null;
  let queue: Promise<void> = Promise.resolve();
  let users = 0;
  let stopEdits: (() => void) | undefined;

  const load = async (): Promise<void> => {
    const snapshot = await port.load();
    if (snapshot.rev !== rev) store.hydrate(snapshot.view);
    rev = snapshot.rev;
  };
  const save = async (): Promise<void> => {
    while (store.unsaved()) {
      const sent = store.get().view;
      rev = (await port.save(sent)).rev;
      store.saved(sent);
    }
  };
  const run = (reload: boolean): void => {
    queue = queue.then(async () => {
      try {
        if (reload || rev === null) await load();
        await save();
        store.setSaveFailed(false);
      } catch {
        store.setSaveFailed(true);
      }
    });
  };

  const peeked = port.peek?.();
  if (peeked !== undefined) {
    rev = peeked.rev;
    store.hydrate(peeked.view);
  }

  return {
    /** Shared by every tree that shows the store; the returned function releases this one. */
    connect(): () => void {
      users += 1;
      if (users === 1) {
        stopEdits = store.onEdit(() => run(false));
        run(true);
      }
      return () => {
        users -= 1;
        if (users === 0) stopEdits?.();
      };
    },
  };
}

export type ViewPersistence = ReturnType<typeof createViewPersistence>;

const persistences = new WeakMap<UiStore, ViewPersistence>();

/** One persistence per store: the first port wins, so two trees never write the same edit twice. */
export function viewPersistenceOf(store: UiStore, port: ViewStatePort): ViewPersistence {
  const found = persistences.get(store);
  if (found !== undefined) return found;
  const created = createViewPersistence(store, port);
  persistences.set(store, created);
  return created;
}
