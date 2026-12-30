// What is said about the fate of a command (P4-05, the outcome table), on the board and inside a window.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ResultError } from "../../core/application/result.ts";
import type { BoardCommand } from "../ports.ts";
import { afterColon, refusalReason } from "../refusal-text.ts";
import { blocks, CREATE, isCreation, type BoardCommands, type Ledger, type Request, type Tracked } from "./board-commands.ts";
import type { BoardTextKey, BoardTranslator } from "./card.tsx";
import { columnOf, columnTitleKey } from "./stage-config.ts";

/** The words for a refusal, ready to go on after a colon. */
function reasonOf(t: BoardTranslator, error: ResultError | undefined): string {
  // The catalogue of the server has no words for it: the form's own are used.
  if (error?.code === "work_type_unknown") return afterColon(t("board.form.workTypeUnknown"));
  return refusalReason(t, error, t("board.refused.unknown"));
}

function refusalText(t: BoardTranslator, { command, overlay, error }: Tracked): string {
  const reason = reasonOf(t, error);
  const row = overlay.confirmed.value;
  if (command.name !== "task.transition" || row === null) return t("board.refused.other", { reason });
  return t("board.refused.move", { reason, stage: t(columnTitleKey(columnOf(row.phase))) });
}

const WORDS = { sending: "board.flight.sending", done: "board.flight.done", pending: "board.flight.pending", conflict: "board.conflict", unconfirmed: "board.flight.unconfirmed" } as const;

export function Outcome({ t, move }: { readonly t: BoardTranslator; readonly move: Tracked }) {
  if (move.verdict !== "refused") return <p>{t(WORDS[move.verdict])}</p>;
  const detail = move.error?.original_detail;
  return (
    <>
      <p>{refusalText(t, move)}</p>
      {move.command.payload["to"] === "accepted" ? <p>{t("board.refused.accept")}</p> : null}
      {detail === undefined ? null : <details><summary>{t("board.refused.details")}</summary><pre>{detail}</pre></details>}
    </>
  );
}

export const roleOf = (move: Tracked): "alert" | "status" => (move.verdict === "refused" || move.verdict === "conflict" ? "alert" : "status");

/** «Закрыть»: for the message of one card its name says which. */
function Close({ t, taskId, onClose }: { readonly t: BoardTranslator; readonly taskId?: string; readonly onClose: () => void }) {
  return <button type="button" aria-label={taskId === undefined ? undefined : t("board.notice.close", { id: taskId })} onClick={onClose}>{t("common.close")}</button>;
}

const About = ({ t, taskId }: { readonly t: BoardTranslator; readonly taskId: string }) => <p><b>{t("board.notice.task", { id: taskId })}</b></p>;

/** What did not succeed with one card: the refusal of its command, the reason of a drop that was not taken, or both. */
function CardNotice({ t, taskId, problem, retry, onClose }: {
  readonly t: BoardTranslator;
  readonly taskId: string;
  readonly problem: Tracked | undefined;
  readonly retry: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  return (
    <div data-part="notice" role={problem === undefined ? "alert" : roleOf(problem)}>
      <About t={t} taskId={taskId} />
      {problem === undefined ? null : <Outcome t={t} move={problem} />}
      {retry === undefined ? null : <button type="button" onClick={retry}>{t("common.retry")}</button>}
      <Close t={t} taskId={taskId} onClose={onClose} />
    </div>
  );
}

const titleOf = (move: Tracked): string => move.command.payload["title"] ?? "";

const NewTask = ({ t, move }: { readonly t: BoardTranslator; readonly move: Tracked }) => <p><b>{t("board.notice.created", { title: titleOf(move) })}</b></p>;

interface Reopen {
  readonly open: () => void;
  /** The window opened from here has closed: the button takes the focus back. */
  readonly takeFocus: boolean;
  readonly onFocused: () => void;
}

/** A creation that did not succeed while no window showed it: lost, or refused. */
function CreationNotice({ t, problem, retry, reopen, onClose }: {
  readonly t: BoardTranslator;
  readonly problem: Tracked;
  readonly retry: (() => void) | undefined;
  /** Opens the form with what was typed; absent when the user may not create. */
  readonly reopen: Reopen | undefined;
  readonly onClose: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const takeFocus = reopen?.takeFocus === true;
  useEffect(() => {
    if (!takeFocus) return;
    button.current?.focus();
    reopen!.onFocused();
  }, [takeFocus]);
  const title = titleOf(problem);
  return (
    <div data-part="notice" role={roleOf(problem)}>
      {problem.verdict === "unconfirmed" ? <p>{t("board.create.unconfirmed", { title })}</p> : <><NewTask t={t} move={problem} /><Outcome t={t} move={problem} /></>}
      {retry === undefined ? null : <button type="button" onClick={retry}>{t("common.retry")}</button>}
      {reopen === undefined ? null : <button ref={button} type="button" onClick={reopen.open}>{t("board.create.reopen")}</button>}
      <button type="button" aria-label={t("board.create.close", { title })} onClick={onClose}>{t("common.close")}</button>
    </div>
  );
}

/** The one line about the last success or acceptance. */
function StatusLine({ t, taskId, move, onClose }: { readonly t: BoardTranslator; readonly taskId: string; readonly move: Tracked | undefined; readonly onClose: () => void }) {
  if (move === undefined || (move.verdict !== "done" && move.verdict !== "pending")) return null;
  return (
    <div data-part="notice" role="status">
      {isCreation(taskId) ? <NewTask t={t} move={move} /> : <About t={t} taskId={taskId} />}
      <Outcome t={t} move={move} />
      <Close t={t} onClose={onClose} />
    </div>
  );
}

/**
 * What is said on the board. A failure stays per card until the owner closes it or the same wish succeeds; a success
 * is one line. What an open window is about is told there.
 */
export function Reports({ t, ledger, commands, open, retryOf, reopenOf }: {
  readonly t: BoardTranslator;
  readonly ledger: Ledger;
  readonly commands: BoardCommands;
  /** The card of the open window. */
  readonly open: string | null;
  /** Sends a move again as it was, when that is still possible. */
  readonly retryOf: (taskId: string, move: Tracked) => (() => void) | undefined;
  readonly reopenOf: (key: string, problem: Tracked) => Reopen | undefined;
}) {
  const onBoard = (key: string) => key !== open && !(isCreation(key) && ledger.creating > 0);
  const cards = [...ledger.problems.keys()].filter(onBoard);
  const last = ledger.last !== null && onBoard(ledger.last) ? ledger.last : null;
  return (
    <>
      {ledger.offline ? <div data-part="notice" role="alert"><p>{t("board.offline")}</p><Close t={t} onClose={commands.hush} /></div> : null}
      {cards.map((key) => {
        const problem = ledger.problems.get(key);
        if (isCreation(key)) return <CreationNotice key={key} t={t} problem={problem!} retry={retryOf(key, problem!)} reopen={reopenOf(key, problem!)} onClose={() => commands.close(key)} />;
        return <CardNotice key={key} t={t} taskId={key} problem={problem}
          retry={problem === undefined ? undefined : retryOf(key, problem)} onClose={() => commands.close(key)} />;
      })}
      {last === null ? null : <StatusLine t={t} taskId={last} move={ledger.moves.get(last)} onClose={commands.hush} />}
    </>
  );
}

/** How the command of a window fares; an unknown kind of work is told at its field instead. */
export function FormReport({ t, shown, offline }: { readonly t: BoardTranslator; readonly shown: Tracked | undefined; readonly offline: boolean }) {
  if (offline) return <div data-part="outcome" role="alert"><p>{t("board.offline")}</p></div>;
  if (shown === undefined || shown.error?.code === "work_type_unknown") return null;
  return <div data-part="outcome" role={roleOf(shown)}><Outcome t={t} move={shown} /></div>;
}

/**
 * What one window knows of its command: the one it sent or waits for, or one that still keeps it from sending.
 * `awaited`: the command on its way when the window opened.
 */
export function useSubmission(commands: BoardCommands, key: string, onDone: () => void, awaited: BoardCommand | null = null) {
  const ledger = useSyncExternalStore(commands.subscribe, commands.state);
  const [sent, setSent] = useState(awaited);
  const [offline, setOffline] = useState(false);
  const move = ledger.moves.get(key);
  const mine = move !== undefined && move.command === sent ? move : undefined;
  const done = mine?.verdict === "done";
  useEffect(() => {
    if (done) onDone();
  }, [done]);
  const refused = key === CREATE && mine?.verdict === "refused" ? mine.command : undefined;
  useEffect(() => {
    if (refused !== undefined) commands.heard(refused);
  }, [refused]);
  return {
    mine,
    shown: mine ?? (blocks(move) ? move : undefined),
    busy: blocks(move),
    offline,
    /** Called only when nothing keeps the command from going: then a refusal to send is the lost link. */
    send(request: Request) {
      const gone = commands.send(request);
      if (gone !== null) setSent(gone);
      setOffline(gone === null);
    },
  };
}
