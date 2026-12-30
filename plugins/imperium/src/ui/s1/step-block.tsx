// The button of the next step of a task and what is said around it (P4-14). The same block stands on the card of the
// board and in the panel «Задача»; the server decides, and success is told only after its answer.
import { useSyncExternalStore } from "react";
import { ownerDesk } from "../owner/desk.ts";
import type { SyntheticEvent } from "react";
import { afterColon, catalogueText, refusalReason } from "../refusal-text.ts";
import type { NotSentReason, StepOutcome } from "./step-commands.ts";
import type { StepReading } from "./step-read.ts";
import { stepCommand, type Step, type StepId } from "./step-table.ts";
import { criteriaReason, type CheckReport, type TaskSeen } from "./task-facts.ts";
import type { S1Translator } from "./text.ts";
import type { NewerRevision, StepPort } from "../ports.ts";
import { rosterT } from "../roster/text.ts";
import { ExecutorAdvice, executorAdvice } from "./executor-advice.tsx";
import { OpenQuestion, WaitingLine } from "../board/waiting.tsx";
import { PreviousThread } from "./previous-thread.tsx";
import { ManualRecovery } from "./manual-recovery.tsx";

const SAID = { sending: "s1.step.sending", sent: "s1.step.sent", pending: "s1.step.pending", conflict: "s1.step.conflict" } as const;

/** The most precise words of a refusal: of its reason when the catalogue has them, else of its code. */
function refusalWords(t: S1Translator, outcome: Extract<StepOutcome, { kind: "refused" }>): string {
  // The attempt the stop named is no longer the current one.
  if (outcome.command === "request_stop" && outcome.error?.code === "scope_mismatch") return t("s1.stop.replaced");
  if (outcome.error?.code === "executor_not_attested") return executorAdvice(outcome.error.params["provider"]);
  const reason = String(outcome.error?.params["reason"] ?? "");
  // A previous thread is named by the words of its reason (T1560).
  const thread = outcome.error?.params["thread"];
  const text = catalogueText(t, `s1.step.reason.${reason}`, thread === undefined ? {} : { thread: String(thread) }) ?? catalogueText(t, `permission.reason.${reason}`);
  return text === undefined ? refusalReason(t, outcome.error, t("s1.refused.unknown")) : afterColon(text);
}

/** Why nothing was sent, in the words of the owner's panel where it has them. */
function notSentWords(t: S1Translator, reason: NotSentReason): string {
  if (reason === "cancelled" || reason === "changed") return t(`s1.step.notSent.${reason}`);
  return catalogueText(t, `owner.reason.${reason}`) ?? catalogueText(t, `owner.refused.${reason}`) ?? "";
}

/** `repeats`: the next press would send the very same request. */
function Outcome({ t, outcome, repeats }: { readonly t: S1Translator; readonly outcome: StepOutcome; readonly repeats: boolean }) {
  if (outcome.kind === "refused") return <p role="alert">{t("s1.refused", { reason: refusalWords(t, outcome) })}</p>;
  if (outcome.kind === "notSent") return <p role="alert">{t("s1.step.notSent", { reason: notSentWords(t, outcome.reason) })}</p>;
  if (outcome.kind === "unconfirmed") return <p role="status">{t(repeats ? "s1.step.unconfirmed" : "s1.step.lost")}</p>;
  return <p role={outcome.kind === "conflict" ? "alert" : "status"}>{t(SAID[outcome.kind])}</p>;
}

/**
 * An outcome belongs to the phase it was made in; one on its way or unknown is told wherever the task is now. «Sent» is
 * told only while the same button, attempt and state are shown: the new state says it, and the next button must not look
 * pressed.
 */
function ofNow(outcome: StepOutcome, { seen, screen }: StepReading): boolean {
  if (outcome.kind === "sending" || outcome.kind === "unconfirmed") return true;
  // How a stop goes is said by its state (D1047): a repeated refusal reads the same, and «sent» would hang under it.
  if (outcome.command === "request_stop" && (outcome.kind === "sent" || outcome.kind === "pending")) return false;
  if (outcome.kind === "sent" || outcome.kind === "pending") return outcome.screen === screen;
  return outcome.phase === seen?.phase;
}

/** The kinds of a step that are said in fixed words. */
const NOTES = {
  silent: "s1.step.silent", threadFailed: "s1.step.threadFailed",
  working: "s1.step.working", threadStarted: "s1.step.threadStarted", launchSent: "s1.step.launchSent", launchHeld: "s1.step.launchHeld", held: "s1.step.held",
  ended: "s1.step.ended", spawnLost: "s1.step.spawnLost", host: "s1.step.host", gateUnknown: "s1.gate.none",
} as const;

function closedGate(t: S1Translator, reason: string | null): string {
  const text = reason === null ? undefined : catalogueText(t, `error.${reason}`);
  return t("s1.gate.closed", { reason: text === undefined ? t("s1.gate.unnamed") : afterColon(text) });
}

/** Blocked until a decision this window cannot take: reading again opens nothing (T1565). */
const undecidable = (step: Step, seen: TaskSeen | undefined): boolean => step.kind === "gate" && step.reason === "task_blocked"
  && seen?.blockReason === "decision_pending" && !(seen.attempt === "lost" && seen.stopAsked === true);

/** What stands in place of the button. */
function note(t: S1Translator, step: Step, seen: TaskSeen | undefined): string | null {
  // A lost attempt has its own two ways out, told beside; any other is named here (T1565).
  if (step.kind === "gate") return undecidable(step, seen) && seen?.attempt !== "lost" ? t("s1.gate.decision") : closedGate(t, step.reason);
  // The previous thread is told by its own block, with its buttons (D1212).
  return step.kind === "button" || step.kind === "none" || step.kind === "previousWorking" ? null : t(NOTES[step.kind]);
}

/** How a stop of the attempt stands, in the words of the run sheet (D1047); null: no stop is in question. */
function stopWords(t: S1Translator, { attempt: state, stopAsked, stopRefused, stopProven }: TaskSeen): string | null {
  // A lost attempt asked to stop is told as one being stopped (T1565).
  const attempt = state === "lost" && stopAsked === true ? "stop_requested" : state;
  if (attempt === "stopped") return t(stopProven ? "s1.stop.stopped" : "s1.stop.unproven");
  if (attempt === "unknown") return t("s1.stop.unknown");
  return attempt === "stop_requested" ? t(stopRefused ? "s1.stop.refused" : "s1.stop.requested") : null;
}

/** How the task was accepted: with a check behind it or without one (D1184). */
const acceptedWords = (t: S1Translator, { acceptedUnchecked }: TaskSeen): string =>
  t(acceptedUnchecked ? "s1.step.acceptedUnchecked" : "s1.step.accepted");

/** The state of the attempt: of its stop, or — when the executor is not at work on the task (D1046) — of itself. */
function attemptNote(t: S1Translator, step: Step, seen: TaskSeen | undefined): string | null {
  if (seen === undefined) return null;
  if (seen.phase === "accepted") return acceptedWords(t, seen);
  const stop = stopWords(t, seen);
  if (stop !== null) return stop;
  // What the step itself says of a live attempt is not repeated by its state.
  if (seen.phase !== "work" || step.kind === "working" || step.kind === "threadStarted") return null;
  if (seen.withdrawn) return t("s1.step.withdrawn");
  const state = seen.attempt ?? "none";
  return t("s1.step.attempt", { state: catalogueText(t, `status.execution.${state}`) ?? state });
}

/** Why acceptance cannot pass yet; a run that did not finish is told by its report, not as «never run». */
function reasonOf(seen: TaskSeen): ReturnType<typeof criteriaReason> {
  const why = criteriaReason(seen.criteria);
  return why === "unchecked" && seen.check !== "none" ? null : why;
}

/** The result of the failed or interrupted run and the command of each check that did not pass (D1042). */
function Report({ t, report }: { readonly t: S1Translator; readonly report: CheckReport }) {
  return (
    <div data-part="check-report">
      <p>{t(report.complete ? "s1.check.failed" : "s1.check.interrupted", { run: report.runNo })}</p>
      <ul>
        {report.items.map((item) => (
          <li key={item.criterionId}>
            <code>{item.command ?? item.criterionId}</code>
            {item.reason === null ? null : ` — ${catalogueText(t, `s1.check.reason.${item.reason}`) ?? item.reason}`}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Keys and clicks of the block are its own: the card around it must not open or move. */
const own = (event: SyntheticEvent) => event.stopPropagation();

/** The owner state was not read: without it there is no button, and that is said. */
export function OwnerUnread({ t, tabIndex, onRetry }: { readonly t: S1Translator; readonly tabIndex?: number; readonly onRetry: () => void }) {
  return (
    <div data-part="step-block" onClick={own} onKeyDown={own}>
      <p role="alert">{t("s1.step.ownerUnread")} <button type="button" tabIndex={tabIndex} onClick={onRetry}>{t("common.retry")}</button></p>
    </div>
  );
}

interface Assignment {
  readonly profile_revision_id: string;
  readonly assignee_node_id: string;
  readonly assignee_host_id?: string;
}

export interface StepBlockProps {
  readonly t: S1Translator;
  readonly reading: StepReading;
  readonly shownStep?: "working" | "threadStarted" | "silent" | "threadFailed" | undefined;
  readonly tabIndex?: number;
  /** A press of this button sends its command: false for one that opens a form or the task. */
  readonly sends: (step: StepId) => boolean;
  readonly onStep: (step: StepId, button: HTMLButtonElement, assignment?: Assignment) => void;
  /** Shows «Диагностика», where the hold is released. */
  readonly onDiagnostics: () => void;
  /** Cancels a task whose previous thread is not stopped (D1212). */
  readonly port: StepPort;
}

/** The button, and the failed read that takes its place. */
function Action({ t, reading, tabIndex, onStep }: StepBlockProps) {
  const { step, busy, failed, reload } = reading;
  const task = step.kind === "button" && step.id === "accept" ? reading.seen?.target.id : undefined;
  const waiting = useSyncExternalStore(ownerDesk.subscribe, () => !!task && ownerDesk.waitingFor(task), () => false);
  if (failed) return <p role="alert">{t("s1.step.unread")} <button type="button" tabIndex={tabIndex} onClick={reload}>{t("common.retry")}</button></p>;
  if (step.kind !== "button") return null;
  return (
    <button type="button" data-part="step" data-primary tabIndex={tabIndex} aria-disabled={busy && !waiting}
      onClick={(event) => {
        if (task && ownerDesk.waitingFor(task)) ownerDesk.reopen(task);
        else if (!busy) onStep(step.id, event.currentTarget);
      }}>
      {t(`s1.step.${step.id}`)}
    </button>
  );
}

/** «Задать критерий» beside the step on analysis while the task has none: it is optional (D1187). */
function OptionalCriterion({ t, reading: { step, seen, busy, failed }, tabIndex, onStep }: StepBlockProps) {
  if (failed || step.kind !== "button" || seen?.phase !== "analysis" || seen.hasCriteria) return null;
  return (
    <button type="button" data-part="step-optional" tabIndex={tabIndex} aria-disabled={busy}
      onClick={(event) => { if (!busy) onStep("criterion", event.currentTarget); }}>
      {t("s1.step.criterion")}
    </button>
  );
}

/** «Stopped» without the host's word: the owner stops the thread himself, and it is named (D1121). */
function stopAdvice(t: S1Translator, seen: TaskSeen | undefined): string | null {
  if (seen?.attempt !== "stopped" || seen.stopProven) return null;
  return seen.threadId === null ? t("s1.stop.adviceUnnamed") : t("s1.stop.advice", { thread: seen.threadId });
}

/** What is said of the attempt itself, with what the owner may do about it. */
function AttemptNotes({ t, step, seen }: { readonly t: S1Translator; readonly step: Step; readonly seen: TaskSeen | undefined }) {
  const attempt = attemptNote(t, step, seen);
  const advice = stopAdvice(t, seen);
  // A lost thread may still work: both ways out are named (T1565).
  const lost = seen?.attempt === "lost" && seen.stopAsked !== true;
  return (
    <>
      {attempt === null ? null : <p data-part="step-note">{attempt}</p>}
      {advice === null ? null : <p data-part="step-note" role="alert">{advice}</p>}
      {lost ? <p data-part="step-note" role="alert">{t("s1.stop.lost")}</p> : null}
    </>
  );
}

function PinnedVersion({ newer, busy, onStep, tabIndex }: {
  newer: NewerRevision;
  busy: boolean;
  onStep: StepBlockProps["onStep"];
  tabIndex: number | undefined;
}) {
  return <>
    <p data-part="step-note">{rosterT("roster.model.pinned")}</p>
    {newer.canReassign && <p data-part="step-note">{rosterT("roster.model.reviewReset")}</p>}
    {newer.canReassign
      ? <button type="button" data-part="step" data-primary tabIndex={tabIndex} aria-disabled={busy} onClick={event => {
          if (!busy) onStep("assign", event.currentTarget, {
            profile_revision_id: newer.revisionId,
            assignee_node_id: newer.nodeId,
            ...(newer.hostId ? { assignee_host_id: newer.hostId } : {}),
          });
        }}>{rosterT("roster.model.replace")}</button>
      : <p data-part="step-note">{rosterT("roster.model.started")}</p>}
  </>;
}

/** What stands instead of the button. */
function Words({ t, reading, tabIndex, onDiagnostics, port, shownStep, onStep }: StepBlockProps) {
  const { step, seen, reload } = reading;
  if (step.kind === "gate" && step.reason === "executor_not_attested") return <>
    <AttemptNotes t={t} step={step} seen={seen} />
    {step.newer
      ? <PinnedVersion newer={step.newer} busy={reading.busy || reading.failed || !seen} onStep={onStep} tabIndex={tabIndex} />
      : <ExecutorAdvice {...step} tabIndex={tabIndex} />}
  </>;
  if (seen?.attempt === "awaiting_input" && step.kind === "working") return <>
    {shownStep === undefined && seen.waiting && <WaitingLine waiting={seen.waiting} />}
    <OpenQuestion id={seen.threadId} tabIndex={tabIndex} />
  </>;
  const said = step.kind === shownStep ? null : note(t, step, seen);
  // A closed or missing admission is read again only on demand (D1046).
  const retry = step.kind === "gate"
    ? step.reason !== "frozen" && !undecidable(step, seen)
    : step.kind === "gateUnknown" || step.kind === "previousWorking";
  return (
    <>
      <AttemptNotes t={t} step={step} seen={seen} />
      {said === null ? null : <p data-part="step-note">{said}</p>}
      {step.kind === "previousWorking" && seen !== undefined ? <PreviousThread t={t} port={port} seen={seen} tabIndex={tabIndex} /> : null}
      {retry ? <button type="button" tabIndex={tabIndex} onClick={reload}>{t("common.retry")}</button> : null}
      {step.kind === "held" ? <button type="button" tabIndex={tabIndex} onClick={onDiagnostics}>{t("s1.step.openDiagnostics")}</button> : null}
    </>
  );
}

/** Why acceptance cannot pass yet, and what the run that did not pass said. */
function Review({ t, reading: { step, seen } }: StepBlockProps) {
  if (seen?.phase !== "review") return null;
  const why = step.kind === "button" ? reasonOf(seen) : null;
  return (
    <>
      {why === null ? null : <p data-part="step-reason" data-why={why}>{t(`s1.criteria.reason.${why}`)}</p>}
      {seen.check === "unsuccessful" && seen.report !== null ? <Report t={t} report={seen.report} /> : null}
    </>
  );
}

/** Would the next press send the request whose answer was lost? Only then is a repeat promised. */
function repeatsLost({ reading: { step, seen, outcome, busy }, sends }: StepBlockProps): boolean {
  if (busy || step.kind !== "button" || seen === undefined || !sends(step.id)) return false;
  return outcome?.draft === JSON.stringify(stepCommand(step.id, seen.target));
}

export function StepBlock(props: StepBlockProps) {
  const { t, reading, port, tabIndex } = props;
  const { outcome, step } = reading;
  return (
    <div data-part="step-block" onClick={own} onKeyDown={own}>
      <Action {...props} />
      <OptionalCriterion {...props} />
      <Words {...props} />
      {step.kind === "silent" || step.kind === "threadFailed" ? <ManualRecovery t={t} port={port} reading={reading} tabIndex={tabIndex} /> : null}
      <Review {...props} />
      {outcome === undefined || !ofNow(outcome, reading) ? null : <Outcome t={t} outcome={outcome} repeats={repeatsLost(props)} />}
    </div>
  );
}
