// The window of the acceptance from a card (D1046, D1142): what is accepted stands where «Принять» was pressed, is read
// anew while the window is open, and a press sends only what is on the screen.
import { useRef, type FormEvent } from "react";
import { AcceptTask, AcceptWindow } from "../owner/accept-window.tsx";
import { boardT } from "../board/card.tsx";
import { useConfirmMode } from "../owner/confirm-mode.ts";
import type { Recheck } from "../owner/command-sender.ts";
import { taskSeen, type TaskSeen } from "./task-facts.ts";
import type { StepPort } from "../ports.ts";
import { shownOf, useAcceptCheck, type AcceptCheck } from "./accept-check.ts";
import { useStepRead, type OwnerRead, type StepReading } from "./step-read.ts";
import { Claims, Criteria } from "./step-facts.tsx";
import type { StepTarget } from "./step-table.ts";
import type { S1Translator } from "./text.ts";

/** The task as it was on the screen when the command was pressed. */
export interface ShownAt {
  readonly shown?: TaskSeen;
  readonly target: StepTarget;
  readonly phase: string;
  readonly screen: string;
}

export function recheckReport(port: StepPort, shown: TaskSeen, reopen: () => void): Recheck {
  const snapshot = shownOf(shown);
  return async signal => {
    const fresh = taskSeen(await port.task(shown.target.id));
    if (signal.aborted || !fresh) return "unread";
    if (shownOf(fresh) === snapshot) return "same";
    reopen();
    return "changed";
  };
}

const offered = ({ step }: StepReading): boolean => step.kind === "button" && step.id === "accept";

/** What is said above the facts: why nothing was or can be sent, or that they are not the ones first shown. */
function warningOf(reading: StepReading, stopped: AcceptCheck["stopped"], moved: boolean) {
  if (stopped === "unread") return "s1.accept.unread";
  if (reading.seen === undefined) return null;
  if (!offered(reading)) return "s1.accept.closed";
  return moved || stopped === "changed" ? "s1.accept.changed" : null;
}

function Facts({ t, reading }: { readonly t: S1Translator; readonly reading: StepReading }) {
  const { seen, failed, reload } = reading;
  if (seen !== undefined) {
    return (
      <>
        <Claims t={t} seen={seen} />
        <Criteria t={t} seen={seen} inlineEmpty />
      </>
    );
  }
  if (!failed) return <p role="status">{t("common.loading")}</p>;
  return <p role="alert">{t("s1.step.unread")} <button type="button" onClick={reload}>{t("common.retry")}</button></p>;
}

export function AcceptDialog({ t, port, taskId, revision, owner, onSend, onClose, changed }: {
  readonly changed?: boolean | undefined;
  readonly t: S1Translator;
  readonly port: StepPort;
  readonly taskId: string;
  /** The key of the reads of the board: a change of it is a new read. */
  readonly revision: string;
  readonly owner: OwnerRead;
  readonly onSend: (at: ShownAt) => void;
  readonly onClose: () => void;
}) {
  const reading = useStepRead(port, taskId, `${revision}:${owner.held}`, owner);
  const mode = useConfirmMode();
  const accept = useAcceptCheck(port, taskId, reading.reload);
  const first = useRef<string | null>(null);
  const { seen, screen } = reading;
  if (seen !== undefined) first.current ??= shownOf(seen);
  const warning = warningOf(reading, accept.stopped, seen !== undefined && shownOf(seen) !== first.current);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (seen === undefined || !offered(reading) || reading.busy || accept.reading) return;
    accept.confirm(seen, () => onSend({ shown: seen, target: seen.target, phase: seen.phase, screen }));
  };
  return (
    <AcceptWindow title={boardT("board.confirm.ask")} onClose={onClose}>
      {seen && <AcceptTask title={seen.title} project={port.projectName?.(taskId)} />}
      <form onSubmit={onSubmit}>
        {changed && <p role="alert">{boardT("board.confirm.reportChanged")}</p>}
        {warning === null ? null : <p role="alert">{t(warning)}</p>}
        <Facts t={t} reading={reading} />
        {mode === "touchid" && <p>{boardT("board.confirm.location")}</p>}
        <div data-part="actions">
          <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
          {offered(reading) ? <button type="submit" aria-disabled={reading.busy || accept.reading}>{t("s1.step.accept")}</button> : null}
        </div>
      </form>
    </AcceptWindow>
  );
}
