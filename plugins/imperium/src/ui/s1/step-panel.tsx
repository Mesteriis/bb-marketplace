// The step and the criteria of the selected task in the panel «Задача» (P4-14, D741). The panel computes no state of a
// criterion and decides no acceptance: it shows what the read says.
import { useState } from "react";
import { rejectDraft, ReturnToWork } from "../board/return-action.tsx";
import type { StepPort } from "../ports.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import { useConfirmPhrased } from "../owner/confirm-mode.ts";
import { useAcceptCheck, type AcceptCheck } from "./accept-check.ts";
import { AcceptDialog, recheckReport, type ShownAt } from "./accept-dialog.tsx";
import { StopButton } from "./stop-button.tsx";
import { OwnerUnread, StepBlock } from "./step-block.tsx";
import { stepsOf } from "./step-commands.ts";
import { isFormStep, StepForm, type FormStep } from "./step-form.tsx";
import { useOwnerReady, useStepRead, type OwnerRead, type StepReading } from "./step-read.ts";
import { stepCommand, type StepId, type StepTarget } from "./step-table.ts";
import { Claims, Criteria } from "./step-facts.tsx";
import type { TaskSeen } from "./task-facts.ts";
import { s1T, type S1Translator } from "./text.ts";

interface Opened {
  readonly changed?: boolean;
  readonly kind: FormStep | "accept";
  readonly opener: HTMLButtonElement;
  /** The task as the owner saw it when he opened the form: its revision goes with the command. */
  readonly target: StepTarget;
  readonly phase: string;
  readonly screen: string;
}

/** The window over the panel: the form of a step, or the confirmation of the acceptance. */
function OpenedWindow({ t, port, taskId, revision, owner, form, onClose, send }: {
  readonly t: S1Translator;
  readonly port: StepPort;
  readonly taskId: string;
  readonly revision: string;
  readonly owner: OwnerRead;
  readonly form: Opened | null;
  readonly onClose: () => void;
  readonly send: (step: StepId, at: ShownAt, input?: unknown) => void;
}) {
  if (form === null) return null;
  const { kind } = form;
  return kind === "accept"
    ? <AcceptDialog changed={form.changed} t={t} port={port} taskId={taskId} revision={revision} owner={owner} onClose={onClose} onSend={(at) => { send(kind, at); onClose(); }} />
    : <StepForm t={t} port={port} kind={kind} taskId={taskId} onClose={onClose} onSend={(input) => { send(kind, form, input); onClose(); }} />;
}

/** Why the last press of «Принять» sent nothing; said only while the task still waits for it. */
function AcceptWarning({ t, stopped, seen }: { readonly t: S1Translator; readonly stopped: AcceptCheck["stopped"]; readonly seen: TaskSeen | undefined }) {
  return stopped === null || seen?.phase !== "review" ? null : <p role="alert">{t(`s1.accept.${stopped}`)}</p>;
}

/** «Вернуть на доработку» under «Принять» (T1552): only while the task waits for the acceptance. */
function Rework({ port, taskId, reading, ready }: { readonly port: StepPort; readonly taskId: string; readonly reading: StepReading; readonly ready: boolean }) {
  const { seen, busy, screen } = reading;
  if (!ready || seen?.phase !== "review") return null;
  const { target, phase } = seen;
  return <ReturnToWork taskId={taskId} busy={busy} onSend={(note) => stepsOf(port).send(rejectDraft(target, note), phase, screen)} />;
}

/** What is confirmed and accepted: the criteria and, on review, what the executor says. */
function Facts({ t, seen, compact }: { readonly compact: boolean; readonly t: S1Translator; readonly seen: TaskSeen }) {
  return (
    <>
      <Criteria t={t} seen={seen} compact={compact} />
      {seen.phase === "review" ? <Claims t={t} seen={seen} /> : null}
    </>
  );
}

function OfTask({ store, port, taskId, t, compact }: { readonly compact: boolean; readonly store: UiStore; readonly port: StepPort; readonly taskId: string; readonly t: S1Translator }) {
  const key = useUiValue(store, (s) => `${s.revision}:${s.reconnects}`);
  const owner = useOwnerReady(port, key);
  const reading = useStepRead(port, taskId, `${key}:${owner.held}`, owner);
  const [form, setForm] = useState<Opened | null>(null);
  const accept = useAcceptCheck(port, taskId, reading.reload);
  const phrased = useConfirmPhrased();
  const send = (step: StepId, at: ShownAt, input?: unknown, guarded?: boolean, opener = form?.opener) => {
    const { target, phase, screen, shown } = at;
    const recheck = shown && opener ? recheckReport(port, shown, () =>
      setForm({ kind: "accept", opener, target, phase, screen, changed: true })) : undefined;
    stepsOf(port).send(stepCommand(step, target, input), phase, screen, guarded, recheck);
  };
  const close = () => {
    form?.opener.focus();
    setForm(null);
  };
  const { seen } = reading;
  return (
    <>
      {owner.failed ? <OwnerUnread t={t} onRetry={owner.reload} /> : null}
      <StepBlock t={t} port={port} reading={{ ...reading, busy: reading.busy || accept.reading }} sends={(step) => !isFormStep(step)} onDiagnostics={store.askDiagnostics}
        onStep={(step, opener, assignment) => {
          const at = { target: seen!.target, phase: seen!.phase, screen: reading.screen };
          if (assignment) return send(step, at, assignment);
          // Unless the phrase window is known to stand between the press and the acceptance, it gets one of its own (D1181, D1193).
          if (isFormStep(step) || (step === "accept" && !phrased)) setForm({ kind: step, opener, ...at });
          else if (step === "accept") accept.confirm(seen!, () => send(step, { ...at, shown: seen! }, undefined, true, opener));
          else send(step, at);
        }} />
      <AcceptWarning t={t} stopped={accept.stopped} seen={seen} />
      <Rework port={port} taskId={taskId} reading={reading} ready={owner.ready} />
      {reading.step.kind !== "silent" && reading.step.kind !== "threadFailed" && <StopButton t={t} port={port} reading={reading} />}
      <OpenedWindow t={t} port={port} taskId={taskId} revision={key} owner={owner} form={form} onClose={close} send={send} />
      {seen === undefined ? null : <Facts t={t} seen={seen} compact={compact} />}
    </>
  );
}

export function StepPanel({ store, port, t = s1T, compact = false }: { readonly compact?: boolean; readonly store: UiStore; readonly port: StepPort; readonly t?: S1Translator }) {
  const taskId = useUiValue(store, (s) => s.selectedTaskId);
  // Another task is another panel: an open form of one never goes to the other.
  return taskId === null ? null : <OfTask compact={compact} key={taskId} store={store} port={port} taskId={taskId} t={t} />;
}
