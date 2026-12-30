// T1554, D1189: «Задача Империума» в поле ввода чата. Форма и цепочка — те же, что у «Новой задачи»; чат ничего не
// отправляет, набранное в нём убирается только после успеха.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { boardT, type BoardTranslator } from "../board/card.tsx";
import { WINDOW_STYLE } from "../board/dialog.tsx";
import { OpenInImperium, QuickBody } from "../board/quick-form.tsx";
import { OwnerPanel } from "../owner/owner-panel.tsx";
import type { OwnerDesk } from "../owner/desk.ts";
import { useOwnerStatus } from "../owner/use-owner-status.ts";
import type { OwnerPorts, QuickPorts } from "../ports.ts";
import { quickStartOf, unpicked, type QuickStart, type QuickState, type TaskRef } from "../s1/quick-start.ts";
import type { HoldDesk } from "./held-desk.ts";

/** What the window takes from the chat input it was opened in. */
export interface ChatDraft {
  /** Stable identity of the input. */
  readonly key: string;
  readonly text: string;
  /** The BB project of the chat; null: none is chosen. */
  readonly projectId: string | null;
  readonly attachments: number;
  /** Empties the input if it still holds `taken`. */
  clear(taken: string): void;
}

/** The part of the plugin the popup stands on; it lives as long as the plugin. */
export interface ChatTaskSource {
  readonly ports: QuickPorts;
  readonly owner: OwnerPorts;
  readonly desk: OwnerDesk;
  readonly hold: HoldDesk;
}

const STYLE = `
[data-part="window"][data-popup] { box-sizing: border-box; width: min(420px, 90vw); margin: 0; padding: 12px; color: var(--foreground); font-size: 13px; overflow-wrap: anywhere; }
[data-part="window"][data-popup] button[data-part="link"] { padding: 0; border: 0; text-decoration: underline; }
`;

/** The session is held while the window is open, and on while the chain it started goes. */
function useHeldDesk(hold: HoldDesk, quick: QuickStart): void {
  useEffect(() => {
    const release = hold();
    return () => {
      if (quick.state().kind !== "running") return release();
      const stop = quick.subscribe(() => {
        if (quick.state().kind === "running") return;
        stop();
        release();
      });
    };
  }, [hold, quick]);
}

/** A run on its way is not touched; another project of the chat does not undo what has made its task. */
function outdated(quick: QuickStart, renewed: boolean, moved: boolean): boolean {
  const state = quick.state();
  if (state.kind === "running") return false;
  const made = state.kind === "done" || (state.kind === "stopped" && state.created !== null);
  return renewed || (moved && !made);
}

/**
 * The draft belongs to the chat input and its text (D1209): another text is another draft, another project of the chat forgets
 * what was picked, an empty input replaces nothing. Returns the text of the input the draft is of.
 */
function take(quick: QuickStart, { text, projectId }: ChatDraft): string {
  const before = quick.draft();
  const renewed = text.trim() !== "" && text !== before.from;
  const moved = projectId !== null && before.chat !== undefined && projectId !== before.chat;
  const chat = projectId === null ? {} : { chat: projectId };
  if (outdated(quick, renewed, moved)) {
    // The run that stopped was for the old words.
    quick.drop();
    quick.replace(renewed ? { text, from: text, ...chat } : { ...unpicked(quick.draft()), ...chat });
  } else if (before.chat === undefined) quick.keep(chat);
  return quick.draft().from ?? text;
}

/** The task of this text is made already: the way to it, and a new one only by the owner's press. */
function Existing({ t, task, onOpenTask, onNew, onClose }: {
  readonly t: BoardTranslator;
  readonly task: TaskRef;
  readonly onOpenTask: (task: TaskRef) => void;
  readonly onNew: () => void;
  readonly onClose: () => void;
}) {
  return (
    <>
      <p data-part="existing" role="status">
        {t("board.quick.existing")} <OpenInImperium t={t} task={task} onOpenTask={onOpenTask} />
      </p>
      <div data-part="actions">
        <button type="button" onClick={onNew}>{t("board.form.create")}</button>
        <button type="button" onClick={onClose}>{t("board.quick.close")}</button>
      </div>
    </>
  );
}

function Created({ t, state, onOpenTask, onClose }: {
  readonly t: BoardTranslator;
  readonly state: Extract<QuickState, { kind: "done" }>;
  readonly onOpenTask: (task: TaskRef) => void;
  readonly onClose: () => void;
}) {
  return (
    <>
      <p role="status">{t(state.input.launch ? "board.quick.createdLaunched" : "board.create.done")}</p>
      <div data-part="actions">
        <OpenInImperium t={t} task={state.task} onOpenTask={onOpenTask} />
        <button type="button" onClick={onClose}>{t("board.quick.close")}</button>
      </div>
    </>
  );
}

export function ChatTask({ source: { ports, owner, desk, hold }, chat, onClose, onOpenTask, t = boardT }: {
  readonly source: ChatTaskSource;
  readonly chat: ChatDraft;
  readonly onClose: () => void;
  readonly onOpenTask: (task: TaskRef) => void;
  readonly t?: BoardTranslator;
}) {
  const quick = quickStartOf(ports, chat.key);
  const [taken] = useState(() => take(quick, chat));
  const [, setNew] = useState(0);
  const state = useSyncExternalStore(quick.subscribe, quick.state);
  const status = useOwnerStatus(owner.setup);
  const frame = useRef<HTMLDivElement>(null);
  useHeldDesk(hold, quick);
  useEffect(() => frame.current?.querySelector("textarea")?.focus(), []);
  // What was shown as done is not shown again; what finished behind a closed window still is.
  useEffect(() => () => {
    if (quick.state().kind === "done") quick.drop();
  }, [quick]);
  const existing = state.kind === "idle" ? quick.draft().task : undefined;
  const anew = () => {
    // Nothing of the old words is offered: a second task of them is not made by a mere press.
    const { task: _made, text: _words, ...kept } = unpicked(quick.draft());
    quick.replace(kept);
    setNew((n) => n + 1);
  };
  const form = () => (
    <>
      {chat.attachments === 0 ? null : <p data-part="attachments">{t("board.quick.attachments")}</p>}
      <QuickBody t={t} ports={ports} quick={quick} prefer={{ chat: chat.projectId }} onClose={onClose} onOpenTask={onOpenTask}
        onDone={() => chat.clear(taken)} />
    </>
  );
  return (
    <div ref={frame} data-part="window" data-popup>
      <style>{WINDOW_STYLE + STYLE}</style>
      <h4>{t("board.form.create")}</h4>
      <OwnerPanel desk={desk} status={status} />
      {existing !== undefined ? <Existing t={t} task={existing} onOpenTask={onOpenTask} onNew={anew} onClose={onClose} />
        : state.kind === "done" ? <Created t={t} state={state} onOpenTask={onOpenTask} onClose={onClose} /> : form()}
    </div>
  );
}
