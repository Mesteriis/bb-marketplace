// «Создать» (T067, P4-05): a control for the header of the tab; P4-05b mounts it there. No port, no right or no
// campaign to create in: no button.
import { useCallback, useEffect, useRef, useState } from "react";
import type { BoardActionsPort, BoardAllowed, CreateTarget } from "../ports.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import { blocks, commandsOf, CREATE, isCreation, type Ledger, type Tracked } from "./board-commands.ts";
import { boardT, type BoardTranslator } from "./card.tsx";
import { QuickForm } from "./quick-form.tsx";
import { TaskForm, type WorkTypeChoice } from "./task-form.tsx";

/**
 * Where the user may create a task now; empty: nowhere. Asked again with every new revision of the data. A read that
 * fails or gives no list keeps what was known: a window open over it holds typed text.
 */
export function useTargets(port: BoardActionsPort | undefined, store: UiStore): readonly CreateTarget[] {
  const revision = useUiValue(store, (s) => s.revision);
  const [targets, setTargets] = useState<readonly CreateTarget[]>([]);
  useEffect(() => {
    if (port === undefined) return setTargets([]);
    let asked = true;
    // A throw of the port is a refusal like a rejected promise.
    Promise.all([new Promise<BoardAllowed>((resolve) => resolve(port.allowed())), new Promise<readonly CreateTarget[]>((resolve) => resolve(port.createTargets()))]).then(
      ([allowed, list]) => { if (asked && Array.isArray(list) && typeof allowed?.create === "boolean") setTargets(allowed.create ? list : []); },
      () => {},
    );
    return () => { asked = false; };
  }, [port, revision]);
  return targets;
}

/** May the user create at all; the quick window needs no campaign to exist (T1550). */
function useMayCreate(port: BoardActionsPort | undefined, store: UiStore): boolean {
  const revision = useUiValue(store, (s) => s.revision);
  const [may, setMay] = useState(false);
  useEffect(() => {
    if (port?.quick === undefined) return setMay(false);
    let asked = true;
    new Promise<BoardAllowed>((resolve) => resolve(port.allowed())).then((allowed) => { if (asked) setMay(allowed?.create === true); }, () => {});
    return () => { asked = false; };
  }, [port, revision]);
  return may;
}

/** Is there anything to offer: the quick window needs no campaign to exist, the old form does. */
const offered = (port: BoardActionsPort | undefined, may: boolean, targets: readonly CreateTarget[]): boolean =>
  port?.quick === undefined ? targets.length > 0 : may;

/** What a new window starts from: a creation still on its way, else the last one that was lost. */
function savedOf({ moves, problems }: Ledger): Tracked | undefined {
  const flying = moves.get(CREATE);
  if (blocks(flying)) return flying;
  return [...problems].filter(([key, problem]) => isCreation(key) && problem.verdict === "unconfirmed").at(-1)?.[1];
}

const NOTICE_MS = 5_000;

/** «Задача создана» stands until the next action of the owner, at most a few seconds (D1155). */
function useFading(shown: boolean, set: (shown: boolean) => void): void {
  useEffect(() => {
    if (!shown) return;
    const hide = () => set(false);
    const timer = setTimeout(hide, NOTICE_MS);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", hide, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", hide, true);
    };
  }, [shown, set]);
}

export const createButtonStyle = `
[data-part="create"] { position: relative; display: inline-flex; align-items: center; gap: 8px; font-size: 14px; }
[data-part="create"] [data-part="window"] { position: absolute; top: 100%; right: 0; z-index: 50; width: min(420px, 90vw); }
[data-part="create"] > button { min-height: 28px; font: inherit; color: var(--primary-foreground); background: var(--primary); border: 1px solid var(--border); border-radius: 7px; padding: 3px 12px; font-weight: 600; cursor: pointer; }
[data-part="create"] > button:focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: 1px; }
`;

export function CreateButton({ label, actions, store, workTypes, t = boardT }: {
  readonly label?: string;
  readonly actions?: BoardActionsPort | undefined;
  readonly store: UiStore;
  readonly workTypes?: readonly WorkTypeChoice[] | undefined;
  readonly t?: BoardTranslator;
}) {
  const targets = useTargets(actions, store);
  const projectId = useUiValue(store, (s) => s.view.projectId);
  /** null: closed; else the window with what it started from. */
  const [open, setOpen] = useState<{ readonly saved: Tracked | undefined } | null>(null);
  const commands = commandsOf(actions);
  const shown = open !== null;
  useEffect(() => (shown ? commands.showCreation() : undefined), [commands, shown]);
  /** What is said after the window: null — nothing. */
  const [done, setDone] = useState<"created" | "launched" | null>(null);
  useFading(done !== null, useCallback((shown: boolean) => { if (!shown) setDone(null); }, []));
  const may = useMayCreate(actions, store);
  const button = useRef<HTMLButtonElement>(null);
  // An open window stays with what was typed in it, also when there is nowhere to send it now.
  const quick = actions?.quick;
  if (open === null && !offered(actions, may, targets)) return null;
  const close = () => {
    setOpen(null);
    button.current?.focus();
  };
  return (
    <span data-part="create">
      <style>{createButtonStyle}</style>
      <button ref={button} type="button" onClick={() => { setDone(null); setOpen({ saved: savedOf(commands.state()) }); }}>{label ?? t("board.create")}</button>
      {done === null ? null : <span data-part="notice" role="status">{t(done === "launched" ? "board.quick.launched" : "board.create.done")}</span>}
      {open === null ? null : quick !== undefined ? (
        <QuickForm t={t} ports={quick} prefer={{ board: projectId }} onClose={close} onDone={(launched) => { setDone(launched ? "launched" : "created"); close(); }} />
      ) : (
        <TaskForm t={t} store={store} commands={commands} subject={{ kind: "create", targets, projectId, saved: open.saved }} workTypes={workTypes}
          onClose={close} onDone={() => { setDone("created"); close(); }} />
      )}
    </span>
  );
}
