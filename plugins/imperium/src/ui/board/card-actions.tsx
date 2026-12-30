// What the board does with its cards when the actions port is wired (P4-05): the overlays of the commands, the
// menu and the keys M and A, the windows and what is said after. Without the port it gives nothing to draw.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { BoardActionsPort, BoardAllowed, BoardSnapshot, BoardTask } from "../ports.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import { AssignDialog } from "./assign-dialog.tsx";
import { useTargets } from "./create-button.tsx";
import { blocks, commandsOf, CREATE, type BoardCommands, type Ledger, type Tracked } from "./board-commands.ts";
import type { BoardTranslator, CardControls } from "./card.tsx";
import { CancelNotices, inProgress, useCancellations } from "./cancellations.tsx";
import { manageActions, type ManageAction } from "./manage-items.ts";
import { CardMenu, type MenuItem } from "./move-menu.tsx";
import { Reports } from "./outcome.tsx";
import { held, shownRow } from "./optimistic-move.ts";
import { isClosed } from "./stage-config.ts";
import { ConfirmWindow } from "../s1/confirm-window.tsx";
import { s1T } from "../s1/text.ts";
import { ReturnWindow } from "./return-action.tsx";
import { TaskForm, type WorkTypeChoice } from "./task-form.tsx";

const NONE: BoardAllowed = { create: false, update: false, transition: false, assign: false, manage: false };

function useAllowed(port: BoardActionsPort | undefined): BoardAllowed {
  const [allowed, setAllowed] = useState(NONE);
  useEffect(() => {
    if (port === undefined) return setAllowed(NONE);
    let asked = true;
    new Promise<BoardAllowed>((resolve) => resolve(port.allowed())).then(
      (answer) => { if (asked) setAllowed({ ...NONE, ...answer }); },
      () => { if (asked) setAllowed(NONE); },
    );
    return () => { asked = false; };
  }, [port]);
  return allowed;
}

/** The snapshot with the overlays of the commands on it; itself when there are none. */
function overlaid(data: BoardSnapshot, ledger: Ledger): BoardSnapshot {
  if (![...ledger.moves.values()].some(held)) return data;
  return {
    ...data,
    tasks: data.tasks.map((task) => {
      const move = ledger.moves.get(task.taskId);
      return move === undefined ? task : shownRow(move, task);
    }),
  };
}

const MARKS = { sending: "board.flight.sending", done: "board.flight.saving", pending: "board.flight.pending", unconfirmed: "board.flight.unconfirmed", refused: undefined, conflict: undefined } as const;

/** Every accepted snapshot goes to the commands; a conflict asks for a new one. */
function useReconciled(commands: BoardCommands, ledger: Ledger, data: BoardSnapshot, readAt: number, store: UiStore, reload: () => void): void {
  const reconnects = useUiValue(store, (s) => s.reconnects);
  useEffect(() => {
    // Zero: nothing has been read yet.
    if (readAt > 0) commands.see(data, readAt, reconnects);
  }, [commands, data, readAt]);
  const conflicts = useRef(ledger.conflicts);
  useEffect(() => {
    if (conflicts.current === ledger.conflicts) return;
    conflicts.current = ledger.conflicts;
    reload();
  }, [ledger.conflicts]);
}

type OpenWindow =
  | {
    readonly kind: "edit" | "assign" | "return" | Irreversible;
    readonly opened: BoardTask;
    /** Opened from the menu of the card, not by a key. */
    readonly fromMenu: boolean;
  }
  /** The form of a new task, opened from the message about one that did not succeed (`key`). */
  | { readonly kind: "create"; readonly key: string; readonly saved: Tracked };

/** Which window is open and where the focus goes when it closes. */
function useCardWindow(focus: (taskId: string) => void) {
  const [shown, setShown] = useState<OpenWindow | null>(null);
  /** The card whose menu button, or the message whose button, takes the focus back. */
  const [returning, setReturning] = useState<string | null>(null);
  /** Back to where the window was opened from; after «ok» to the card, which now carries the state. */
  const close = (done: boolean) => {
    if (shown?.kind === "create") {
      if (!done) setReturning(shown.key);
    } else if (shown !== null) {
      focus(shown.opened.taskId);
      if (!done && shown.fromMenu) setReturning(shown.opened.taskId);
    }
    setShown(null);
  };
  /** The card of the open window; none for the form of a new task. */
  const card = shown === null || shown.kind === "create" ? null : shown.opened.taskId;
  return { shown, card, returning, returned: () => setReturning(null), open: setShown, cancel: () => close(false), finish: () => close(true) };
}

type CardWindow = ReturnType<typeof useCardWindow>;

type WindowKind = "edit" | "assign" | "return";

/** The daily actions that cannot be taken back: they always ask one «Подтвердить» (T1552-r1, D1228). */
type Irreversible = Exclude<ManageAction, "return">;

/** The daily action that goes at once as one command; return asks for a note first, cancel has its own road. */
const COMMANDS = { archive: "task.archive" } as const;

function itemsOf(t: BoardTranslator, allowed: BoardAllowed, task: BoardTask, canCancel: boolean, run: {
  readonly open: (kind: WindowKind) => void;
  readonly manage: (action: Irreversible) => void;
}): MenuItem[] {
  const others: MenuItem[] = [];
  if (allowed.assign) others.push({ id: "assign", label: t("board.menu.assign"), run: () => run.open("assign") });
  if (allowed.update && !isClosed(task.phase)) others.push({ id: "edit", label: t("board.menu.edit"), run: () => run.open("edit") });
  for (const action of allowed.manage === true ? manageActions(task, canCancel) : []) {
    const go = action === "return" ? () => run.open("return") : () => run.manage(action);
    others.push({ id: action, label: t(`board.menu.${action}`), run: go });
  }
  return others;
}

/** M or A, also by the place of the key, so another layout works; a key with a modifier is not the board's. */
function letterOf(event: KeyboardEvent): "m" | "a" | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  if (event.code === "KeyM" || event.key.toLowerCase() === "m") return "m";
  return event.code === "KeyA" || event.key.toLowerCase() === "a" ? "a" : null;
}

/** The mark of a card whose command still has its overlay. */
const markOf = (t: BoardTranslator, move: Tracked | undefined): string | undefined => {
  const key = move !== undefined && held(move) ? MARKS[move.verdict] : undefined;
  return key === undefined ? undefined : t(key);
};

/** The form of a new task on the board itself: the header's button may not be there. */
function Creation({ t, store, port, commands, saved, workTypes, onClose, onDone }: {
  readonly t: BoardTranslator;
  readonly store: UiStore;
  readonly port: BoardActionsPort;
  readonly commands: BoardCommands;
  readonly saved: Tracked;
  readonly workTypes?: readonly WorkTypeChoice[] | undefined;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const targets = useTargets(port, store);
  const projectId = useUiValue(store, (s) => s.view.projectId);
  useEffect(() => commands.showCreation(), [commands]);
  return <TaskForm t={t} store={store} commands={commands} subject={{ kind: "create", targets, projectId, saved }} workTypes={workTypes} onClose={onClose} onDone={onDone} />;
}

function Dialog({ t, store, port, commands, data, card, workTypes, onConfirm }: {
  readonly t: BoardTranslator;
  readonly store: UiStore;
  readonly port: BoardActionsPort;
  readonly commands: BoardCommands;
  readonly data: BoardSnapshot;
  readonly card: CardWindow;
  readonly workTypes?: readonly WorkTypeChoice[] | undefined;
  readonly onConfirm: (task: BoardTask, action: Irreversible) => void;
}) {
  const shown = card.shown;
  if (shown === null) return null;
  if (shown.kind === "create") {
    // What was sent from here answers the message it was opened from, also when the values were changed.
    const done = () => {
      commands.close(shown.key);
      card.finish();
    };
    return <Creation key={shown.key} t={t} store={store} port={port} commands={commands} saved={shown.saved} workTypes={workTypes} onClose={card.cancel} onDone={done} />;
  }
  const { kind, opened } = shown;
  const current = data.tasks.find((task) => task.taskId === opened.taskId) ?? opened;
  if (kind === "cancel" || kind === "archive") {
    const confirm = () => {
      card.finish();
      onConfirm(current, kind);
    };
    return <ConfirmWindow t={s1T} title={t(`board.confirm.${kind}`)} onClose={card.cancel} onConfirm={confirm} />;
  }
  if (kind === "return") {
    const send = (comment: string) => {
      const { connection: link, reconnects } = store.get();
      const command = { name: "review.reject" as const, scope: { task: current.taskId }, expectedRev: current.rev, payload: { comment } };
      commands.send({ key: current.taskId, command, row: current, link, reconnects });
      card.finish();
    };
    return <ReturnWindow key={opened.taskId} t={t} taskId={opened.taskId} onSend={send} onClose={card.cancel} />;
  }
  if (kind === "assign") {
    // Another task is another window: nothing typed or chosen for one goes to the other.
    return <AssignDialog key={opened.taskId} t={t} store={store} port={port} commands={commands} opened={opened} current={current} nodes={data.nodes} onClose={card.cancel} onDone={card.finish} />;
  }
  return <TaskForm key={opened.taskId} t={t} store={store} commands={commands} subject={{ kind: "edit", opened, current }} workTypes={workTypes} onClose={card.cancel} onDone={card.finish} />;
}

export interface CardActionsInput {
  readonly port: BoardActionsPort | undefined;
  readonly store: UiStore;
  readonly data: BoardSnapshot;
  /** When the snapshot was asked for; zero: there is none yet. */
  readonly readAt: number;
  readonly t: BoardTranslator;
  readonly reload: () => void;
  /** Puts the focus on a card. */
  readonly focus: (taskId: string) => void;
  readonly workTypes?: readonly WorkTypeChoice[] | undefined;
}

export function useCardActions({ port, store, data, readAt, t, reload, focus, workTypes }: CardActionsInput) {
  const commands = commandsOf(port);
  const ledger = useSyncExternalStore(commands.subscribe, commands.state);
  const allowed = useAllowed(port);
  useReconciled(commands, ledger, data, readAt, store, reload);
  const shown = useMemo(() => overlaid(data, ledger), [data, ledger]);
  const [menu, setMenu] = useState<string | null>(null);
  const card = useCardWindow(focus);
  const cancels = useCancellations(port);
  const busy = (taskId: string) => blocks(ledger.moves.get(taskId)) || inProgress(cancels.state.get(taskId));
  /** Actions start from the row the server has, not from what is drawn over it: that is what a repeat must say again. */
  const rowOf = (task: BoardTask): BoardTask => data.tasks.find((row) => row.taskId === task.taskId) ?? task;

  const run = (task: BoardTask, action: Irreversible) => {
    if (action === "cancel") return cancels.start(task.taskId);
    const { connection: link, reconnects } = store.get();
    const command = { name: COMMANDS[action], scope: { task: task.taskId }, expectedRev: task.rev, payload: {} };
    commands.send({ key: task.taskId, command, row: task, link, reconnects });
  };
  /** The card asks first in every mode: the mode itself may not be read yet. */
  const manage = (task: BoardTask, action: Irreversible) => {
    setMenu(null);
    card.open({ kind: action, opened: task, fromMenu: true });
  };
  const open = (kind: WindowKind, task: BoardTask, fromMenu: boolean) => {
    setMenu(null);
    card.open({ kind, opened: rowOf(task), fromMenu });
  };
  const items = (task: BoardTask) => itemsOf(t, allowed, rowOf(task), port?.cancel !== undefined, {
    manage: (action) => manage(rowOf(task), action),
    open: (kind) => open(kind, task, true),
  });
  /** A lost creation goes again with what was typed, so with the same id. */
  const retryCreation = ({ command: { name, scope, payload } }: Tracked) => {
    if (busy(CREATE)) return undefined;
    return () => {
      const { connection: link, reconnects } = store.get();
      commands.send({ key: CREATE, command: { name, scope, payload }, row: null, link, reconnects });
    };
  };
  const retryOf = (_key: string, problem: Tracked) => {
    if (problem.verdict !== "unconfirmed") return undefined;
    return problem.command.name === "task.create" ? retryCreation(problem) : undefined;
  };

  const reopenOf = (key: string, problem: Tracked) => {
    if (!allowed.create || problem.verdict !== "refused") return undefined;
    return {
      open: () => {
        setMenu(null);
        card.open({ kind: "create", key, saved: problem });
      },
      takeFocus: card.returning === key,
      onFocused: card.returned,
    };
  };

  const controls = (task: BoardTask, tabbable: boolean): CardControls | undefined => {
    if (port === undefined) return undefined;
    const { taskId } = task;
    const others = items(task);
    const disabled = busy(taskId);
    const close = (back: boolean) => {
      setMenu((old) => (old === taskId ? null : old));
      if (back) focus(taskId);
    };
    return {
      mark: markOf(t, ledger.moves.get(taskId)),
      menu: others.length === 0 ? null : (
        <CardMenu t={t} title={task.title.split("\n", 1)[0]!} tabbable={tabbable} open={menu === taskId && !disabled} disabled={disabled} others={others}
          takeFocus={card.returning === taskId} onFocused={card.returned} onClose={close}
          onToggle={() => { if (!disabled) setMenu(menu === taskId ? null : taskId); }} />
      ),
    };
  };

  /** M opens the menu of the card, A the choice of an assignee. */
  const onKeyDown = (event: KeyboardEvent): boolean => {
    const letter = letterOf(event);
    const taskId = (event.target as HTMLElement).dataset["taskId"];
    const task = shown.tasks.find((row) => row.taskId === taskId);
    if (letter === null || task === undefined || busy(task.taskId)) return false;
    const others = items(task);
    if (letter === "m" && others.length > 0) setMenu(task.taskId);
    else if (letter === "a" && allowed.assign) open("assign", task, false);
    else return false;
    event.preventDefault();
    return true;
  };

  return {
    data: shown,
    controls,
    onKeyDown,
    notice: (
      <>
        <CancelNotices t={t} state={cancels.state} onClose={cancels.close} />
        <Reports t={t} ledger={ledger} commands={commands} open={card.card} retryOf={retryOf} reopenOf={reopenOf} />
      </>
    ),
    dialog: port === undefined ? null : <Dialog t={t} store={store} port={port} commands={commands} data={data} card={card} workTypes={workTypes} onConfirm={run} />,
  };
}
