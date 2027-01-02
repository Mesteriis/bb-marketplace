import { useContext, useEffect, useMemo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { actions, cardReason, errors, launchIssue, refusedStep, returnCauseTitle, stepRefusalTitle, words as w } from "../i18n/ru/pipeline.ts";
import { INTERACTION_CHECK_LIMIT } from "../../core/application/transports/card-interactions.ts";
import { AnswerScope, threadDraftKey, useCardDrafts, type CardDrafts, type SavedAnswer } from "./answer-state.ts";
import type { Card, Draft, RunRow } from "./port.ts";
import { ThreadQuestion, useCardRequests } from "./thread-question.tsx";
import { RetainedAnswers } from "./retained-answer.tsx";
import { StallTitle } from "./stall-title.tsx";
import { RepeatCard } from "./repeat-card.tsx";
import { Thread } from "./manage-menu.tsx";
import type { UseExecutorThread } from "../right-pane/ports.ts";

type CardData = Pick<Card, "cardId" | "waiting" | "rev" | "title" | "no" | "holder" | "round" | "modelOffer" | "modelOfferRefusal">;
type Send = (command: Draft) => Promise<unknown>;
type Props = {
  card: CardData; runId: string; runState?: RunRow["state"]; send?: Send; busy?: boolean;
  useThread?: UseExecutorThread | undefined; onOpenThread?: ((open: () => void) => void) | undefined;
  showThreadWithoutQuestion?: boolean; actions?: ReactNode; focus?: number | boolean; close?: () => void;
};

function specialistReport(params: NonNullable<Card["waiting"]>["params"]) {
  const tried = typeof params?.tried === "string" ? `Причина передачи специалисту: ${params.tried}` : undefined;
  const failure = typeof params?.specialist_failure === "string" ? `Последний отказ: ${params.specialist_failure}` : undefined;
  const fix = typeof params?.specialist_fix === "string" ? `Что сделал специалист: ${params.specialist_fix}` : undefined;
  const regression = typeof params?.specialist_regression === "string" ? `Что проверил специалист: ${params.specialist_regression}` : undefined;
  return { tried, failure, fix, regression };
}

function report(wait: NonNullable<Card["waiting"]>) {
  const { reason, params } = wait;
  const extra = reason === "limit_cards" ? w.raiseLimit : reason === "step_refused" ? refusedStep(params?.code, params)
    : reason === "reconcile_question" ? refusedStep(params?.reason, params) : undefined;
  const { tried, failure, fix, regression } = specialistReport(params);
  const files = Array.isArray(params?.files) ? params.files.join(", ") : params?.files;
  const lines = [params?.detail, params?.specialist, params?.specialist_unavailable, tried, failure, params?.wholeCheckWarning,
    launchIssue(params?.launch_issue), params?.text, params?.note, params?.command, files, fix, regression, extra];
  return [...new Set(lines.filter((line): line is string => typeof line === "string" && !!line.trim()))];
}

type TextProps = { card: CardData; runId: string; busy: boolean; send: Send; keyOfQuestion: string; storage: CardDrafts };

function TextAnswer({ card, runId, busy, send, keyOfQuestion, storage }: TextProps) {
  const { drafts, save } = storage;
  const draft = drafts.get(keyOfQuestion);
  const note = draft?.text ?? "";
  const sending = draft?.phase === "sending";
  const [sent, mark] = useState(false);
  const pending = useRef(false);
  const stale = draft?.kind === "ordinary" && draft.revision !== card.rev;
  const disabled = busy || sending || sent;

  function edit(text: string, revision: number) {
    save(keyOfQuestion, text ? { kind: "ordinary", text, revision, phase: "editing" } : undefined);
  }

  async function submit() {
    if (disabled || pending.current || stale || !note.trim()) return;
    pending.current = true;
    save(keyOfQuestion, { kind: "ordinary", text: note, revision: card.rev, phase: "sending" });
    try {
      if (await send({ name: "pipeline.run.repeat", scope: { campaign: runId }, expectedRev: card.rev,
        payload: { card_id: card.cardId, note: note.trim() } })) {
        save(keyOfQuestion, undefined);
        mark(true);
      } else save(keyOfQuestion, { kind: "ordinary", text: note, revision: card.rev, phase: "unsent" });
    } catch {
      save(keyOfQuestion, { kind: "ordinary", text: note, revision: card.rev, phase: "unknown" });
    } finally {
      pending.current = false;
    }
  }

  return <form className="if-prompt" aria-busy={sending} onSubmit={event => { event.preventDefault(); void submit(); }}>
    <label>Ваш ответ<textarea rows={3} maxLength={4000} value={note} disabled={disabled}
      onChange={event => edit(event.target.value, draft?.kind === "ordinary" ? draft.revision : card.rev)}/></label>
    {stale && <p role="alert">{w.cardChanged} <button type="button" disabled={disabled} onClick={() => edit(note, card.rev)}>{errors.confirm}</button></p>}
    <TextStatus phase={draft?.phase} sent={sent}/>
    <button className="ip-primary" disabled={disabled || stale || !note.trim()}>Ответить</button>
  </form>;
}

function TextStatus({ phase, sent }: { phase?: SavedAnswer["phase"]; sent: boolean }) {
  if (phase === "unsent") return <p role="alert">Не удалось отправить ответ.</p>;
  if (phase === "unknown") return <p role="alert">Не удалось подтвердить отправку вашего ответа.</p>;
  if (phase === "sending") return <p role="status">Отправляется…</p>;
  if (sent) return <p role="status">Ответ отправлен.</p>;
  return null;
}

function useQuestionFocus(focus: Props["focus"]) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!focus || !node) return;
    const field = () => node.querySelector<HTMLElement>("textarea:not([disabled],[readonly])")
      ?? node.querySelector<HTMLElement>("input:not([disabled]), [data-question-action]:not([disabled])")
      ?? (node.hasAttribute("data-question-loading") ? null : node.querySelector<HTMLElement>("[data-question-thread] button"));
    let initial: HTMLElement | null = null;
    queueMicrotask(() => {
      if (!node.isConnected) return;
      initial = field();
      (initial ?? node).focus();
    });
    const observer = new MutationObserver(() => {
      if (!initial && document.activeElement === node) { initial = field(); initial?.focus(); }
    });
    observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-question-loading"] });
    return () => observer.disconnect();
  }, [focus]);
  return ref;
}

function canRepeat(runState: Props["runState"], actions: NonNullable<Card["waiting"]>["actions"]) {
  return actions.includes("repeat") && runState !== "stopped" && runState !== "done";
}

export function QuestionAnswer(props: Props) {
  const { runId, card } = props;
  return <CardQuestion key={JSON.stringify([runId, card.cardId])} {...props}/>;
}

function usePreviousThread(wait: Card["waiting"]) {
  const native = wait?.reason === "permission_pending";
  const previous = useRef(false);
  useLayoutEffect(() => { if (wait) previous.current = native; }, [wait, native]);
  return native || (!wait && previous.current);
}

function useThreadQuestion(props: Props, { drafts, save }: CardDrafts) {
  const scope = useContext(AnswerScope);
  const { card, runId, showThreadWithoutQuestion } = props;
  const threadId = card.holder?.threadRef?.threadId;
  const waiting = card.waiting?.reason === "permission_pending";
  const recent = usePreviousThread(card.waiting);
  const probe = recent || (!card.waiting && !!showThreadWithoutQuestion && !!threadId);
  const source = { runId, cardId: card.cardId, threadId, rev: card.rev, port: scope?.port, waiting };
  const checking = useMemo(() => Array.from(drafts.values()).flatMap(draft =>
    draft.kind === "thread" && draft.threadId === threadId && draft.phase === "unknown" ? [draft.requestId] : []
  ).slice(0, INTERACTION_CHECK_LIMIT), [drafts, threadId]);
  const read = useCardRequests(source, probe || !!checking.length, checking);
  useEffect(() => {
    for (const row of read.requests ?? []) {
      if (row.kind !== "answered") continue;
      const key = threadDraftKey(threadId, row.id);
      const draft = drafts.get(key);
      if (draft?.phase === "unknown") save(key, { ...draft, phase: "verified" });
    }
  }, [read.requests, drafts, save, threadId]);
  const expired = probe && read.requests?.some(row => row.kind === "expired");
  return { ...source, ...read, expired, visible: recent || expired || !!checking.length, busy: props.busy ?? scope?.busy ?? false };
}

function CardQuestion(props: Props) {
  const ref = useQuestionFocus(props.focus);
  const { card, runId, close } = props;
  const wait = card.waiting;
  const thread = <QuestionThread card={card} useThread={props.useThread} onOpenThread={props.onOpenThread}/>;
  const storage = useCardDrafts(runId, card.cardId);
  const threadQuestion = useThreadQuestion(props, storage);
  if (!wait && !threadQuestion.visible && !storage.drafts.size) return props.showThreadWithoutQuestion ? thread : null;
  const keyOfQuestion = JSON.stringify([wait?.reason, wait?.since, wait?.params, card.holder?.threadRef]);
  return <section className="ip-wait ip-question" ref={ref} tabIndex={-1} aria-label="Вопрос и ответ"
    data-question-loading={threadQuestion.waiting && threadQuestion.requests === undefined ? "" : undefined} onKeyDown={event => {
      if (event.key === "Escape" && close) { event.stopPropagation(); close(); }
    }}>
    <h4>Вопрос и ответ</h4>
    {!threadQuestion.expired && <QuestionReason wait={wait}/>}
    {threadQuestion.visible ? <ThreadQuestion key={threadQuestion.threadId} {...threadQuestion} storage={storage}/>
      : <OrdinaryAnswer props={props} storage={storage} keyOfQuestion={keyOfQuestion}/>}
    <div className="ip-actions" data-question-thread="">{thread}</div>
    {props.actions}
  </section>;
}

function QuestionThread({ card, useThread, onOpenThread }: Pick<Props, "card" | "useThread" | "onOpenThread">) {
  if (!useThread) return null;
  const specialist = card.waiting?.params?.specialist_thread;
  if (typeof specialist === "string" && specialist !== "") {
    return <Thread useThread={useThread} id={specialist} label="Открыть тред специалиста" onOpen={onOpenThread}/>;
  }
  const id = card.holder?.threadRef?.threadId;
  return id ? <Thread useThread={useThread} id={id} onOpen={onOpenThread}/> : null;
}

function QuestionReason({ wait }: { wait: Card["waiting"] }) {
  if (!wait) return <p role="status">{w.answered}</p>;
  if (wait.reason === "run_stalled") return <b><StallTitle wait={wait}/></b>;
  const refusal = wait.reason === "step_refused" ? stepRefusalTitle(wait.params?.code) : undefined;
  const cause = wait.reason === "returns_exceeded" || wait.reason === "plan_rejected" || wait.reason === "conflict_unresolved"
    ? returnCauseTitle(wait.params?.cause) : undefined;
  const summary = typeof wait.params?.authorReport === "string" ? wait.params.authorReport : undefined;
  return <>
    <b>{refusal ?? (launchIssue(wait.params?.launch_issue) ? w.launchUnconfirmed : cardReason(wait.reason))}</b>
    {cause && <strong>{cause}</strong>}
    {report(wait).map((text, i) => <p key={i} className="ip-question-text">{text}</p>)}
    {summary && <div><strong>{w.authorReport}</strong><p className="ip-question-text">{summary}</p></div>}
  </>;
}

const PROTECTED_ANSWERS = [["allow_protected", "allow"], ["return_protected", "return"]] as const;

function ProtectedAnswer({ card, runId, busy, send }: { card: CardData; runId: string; busy: boolean; send: Send }) {
  return <div className="ip-actions">
    {PROTECTED_ANSWERS.filter(([action]) => card.waiting?.actions.includes(action)).map(([action, choice]) =>
      <button key={action} disabled={busy} onClick={() => void send({
        name: "pipeline.run.repeat", scope: { campaign: runId }, expectedRev: card.rev,
        payload: { card_id: card.cardId, protected_action: choice },
      })}>{actions[action]}</button>)}
  </div>;
}

function OrdinaryAnswer({ props, storage, keyOfQuestion }: { props: Props; storage: CardDrafts; keyOfQuestion: string }) {
  const scope = useContext(AnswerScope);
  const { card, runId, runState } = props;
  const busy = props.busy ?? scope?.busy ?? false;
  const send = props.send ?? scope?.send;
  if (card.waiting?.reason === "protected_paths") {
    return send && runState !== "stopped" && runState !== "done" ? <ProtectedAnswer {...{ card, runId, busy, send }}/> : null;
  }
  const repeat = card.waiting && send && canRepeat(runState, card.waiting.actions);
  const asIs = card.waiting?.actions.includes("show_as_is");
  return <>
    {repeat && !asIs && card.waiting?.reason !== "run_stalled" && <TextAnswer key={keyOfQuestion} card={card} runId={runId} busy={busy} send={send} keyOfQuestion={keyOfQuestion} storage={storage}/>}
    <RetainedAnswers drafts={storage.drafts} exclude={repeat ? [keyOfQuestion] : []}/>
    {repeat && <div className="ip-actions">
      <RepeatCard card={card} runId={runId} busy={busy} send={send}/>
      {asIs && <button disabled={busy} onClick={() => void send({
        name: "pipeline.run.repeat", scope: { campaign: runId }, expectedRev: card.rev, payload: { card_id: card.cardId, show_as_is: true },
      })}>{actions.show_as_is}</button>}
    </div>}
  </>;
}
