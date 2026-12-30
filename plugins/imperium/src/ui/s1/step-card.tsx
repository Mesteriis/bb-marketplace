// The step on a card of the board (P4-14). Only a task that may have a button is read.
import type { StepPort } from "../ports.ts";
import { recheckReport, type ShownAt } from "./accept-dialog.tsx";
import { OwnerUnread, StepBlock } from "./step-block.tsx";
import { stepsOf } from "./step-commands.ts";
import { isFormStep, type FormStep } from "./step-form.tsx";
import { useStepRead, type OwnerRead } from "./step-read.ts";
import { stepCommand, type StepId } from "./step-table.ts";
import { s1T, type S1Translator } from "./text.ts";

/** A window opened from a card stands above the columns, not inside the card. */
export type CardForm = { readonly taskId: string; readonly opener: HTMLButtonElement } & (
  | { readonly kind: FormStep; readonly onSend: (input: unknown) => void }
  /** The acceptance sends what its window shows at the press, not what the card had read. */
  | { readonly kind: "accept"; readonly changed?: boolean; readonly onSend: (at: ShownAt) => void }
);

const READ_PHASES: readonly string[] = ["inbox", "analysis", "ready", "work", "review"];

/** A press of «Принять» on a card only opens the window that shows what is accepted (D1046). */
const sendsFromCard = (step: StepId): boolean => step !== "accept" && !isFormStep(step);

export function StepCard({ shownStep, port, taskId, phase, revision, owner, tabbable, onForm, onSent, onDiagnostics, t = s1T }: {
  readonly shownStep?: "working" | "threadStarted" | "silent" | "threadFailed" | undefined;
  readonly port: StepPort;
  readonly taskId: string;
  /** The phase and revision of the card: a change of either is a new read. */
  readonly phase: string;
  readonly revision: string;
  readonly owner: OwnerRead;
  readonly tabbable: boolean;
  readonly onForm: (form: CardForm) => void;
  /** A command has just been sent from the card. */
  readonly onSent: (taskId: string) => void;
  readonly onDiagnostics: () => void;
  readonly t?: S1Translator;
}) {
  const reading = useStepRead(port, owner.ready && READ_PHASES.includes(phase) ? taskId : null, `${revision}:${phase}:${owner.held}`, owner);
  const tabIndex = tabbable ? 0 : -1;
  // Nothing is read of an accepted task: the phase of the card already says it.
  if (phase === "accepted") return <div data-part="step-block"><p data-part="step-note">{t("s1.step.accepted")}</p></div>;
  if (owner.failed) return <OwnerUnread t={t} tabIndex={tabIndex} onRetry={owner.reload} />;
  if (!owner.ready) return null;
  return (
    <StepBlock shownStep={shownStep} t={t} port={port} reading={reading} tabIndex={tabIndex} sends={sendsFromCard} onDiagnostics={onDiagnostics}
      onStep={(step, button, assignment) => {
        const { target, phase: of } = reading.seen!;
        const { screen } = reading;
        const send = (at: ShownAt, input?: unknown) => {
          // The card may move to another column: the focus goes with the card, not with the button.
          button.closest<HTMLElement>("[data-task-id]")?.focus();
          onSent(taskId);
          const recheck = at.shown && recheckReport(port, at.shown, () =>
            onForm({ kind: "accept", ...opened, changed: true, onSend: send }));
          stepsOf(port).send(stepCommand(step, at.target, input), at.phase, at.screen, false, recheck);
        };
        const here = { target, phase: of, screen };
        const opened = { taskId, opener: button };
        if (assignment) send(here, assignment);
        else if (step === "accept") onForm({ kind: step, ...opened, onSend: send });
        else if (isFormStep(step)) onForm({ kind: step, ...opened, onSend: (input) => send(here, input) });
        else send(here);
      }} />
  );
}
