import { useEffect, useRef, useState } from "react";
import type { CardInteraction, ExecutorQuestion, InteractionAnswerResult, InteractionResponse } from "../../core/application/transports/card-interactions.ts";
import { readWithin } from "./live.ts";
import { emptyAnswers, threadDraftKey, type Answers, type CardDrafts, type SavedAnswer } from "./answer-state.ts";
import { RetainedAnswers } from "./retained-answer.tsx";
import type { PipelinePort } from "./port.ts";

type Value = Answers[string];
type LiveRequest = Extract<CardInteraction, { kind: "user_question" | "approval" | "form" }>;
const empty: Value = { selected: [] };

type Props = {
  runId: string; cardId: string; threadId?: string | undefined; rev: number; port?: PipelinePort; busy: boolean; waiting: boolean; storage: CardDrafts;
};

type RequestSource = Pick<Props, "port" | "runId" | "cardId" | "threadId" | "rev" | "waiting">;

export function useCardRequests(source: RequestSource, enabled: boolean, checking: string[]) {
  const { port, runId, cardId, threadId, rev, waiting } = source;
  const key = JSON.stringify([runId, cardId, threadId]);
  const checks = JSON.stringify(checking);
  const [snapshot, set] = useState<{ key: string; requests: CardInteraction[] | null }>();
  const [retry, refresh] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const ids = JSON.parse(checks) as string[];
    if (!port?.cardInteractions) {
      set({ key, requests: null });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const value = await readWithin(port!.cardInteractions!(runId, cardId, ids.length ? ids : undefined), signal);
        if (!signal.aborted) set({ key, requests: value });
      } catch {
        if (!signal.aborted) set({ key, requests: null });
      } finally {
        if (!signal.aborted && (waiting || ids.length)) timer = setTimeout(read, 5000);
      }
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [enabled, port, key, runId, cardId, rev, retry, waiting, checks]);
  return { requests: snapshot?.key === key ? snapshot.requests : undefined, reload: () => refresh(n => n + 1) };
}

function Fields({ question: q, value, disabled, update }: {
  question: ExecutorQuestion; value: Value; disabled: boolean; update: (value: Value) => void;
}) {
  const toggle = (choice: string, checked: boolean) => {
    const selected = q.multiSelect ? value.selected.filter(one => one !== choice) : [];
    if (checked) selected.push(choice);
    update({ ...value, selected });
  };
  return <fieldset disabled={disabled}>
    <legend>{q.prompt}</legend>
    {q.options?.map(option => <label key={option.value}>
      <input type="checkbox" checked={value.selected.includes(option.value)}
        onChange={event => toggle(option.value, event.target.checked)} />
      {option.label}{option.description && <small>{option.description}</small>}
    </label>)}
    {q.allowFreeText && <label>Ваш ответ<textarea rows={3} maxLength={4000} value={value.free_text ?? ""}
      onChange={event => update({ ...value, free_text: event.target.value })}/></label>}
  </fieldset>;
}

function draftText(questions: ExecutorQuestion[], answers: Answers) {
  return questions.flatMap(question => {
    const answer = answers[question.id];
    if (!answer) return [];
    const selected = question.options?.filter(option => answer.selected.includes(option.value)).map(option => option.label) ?? [];
    return answer.free_text ? [...selected, answer.free_text] : selected;
  }).join("\n");
}

function UserQuestion({ request, storage, draftKey, threadId, send, disabled }: {
  request: Extract<LiveRequest, { kind: "user_question" }>; storage: CardDrafts; draftKey: string; threadId?: string | undefined;
  send: (response: InteractionResponse) => Promise<void>; disabled: boolean;
}) {
  const saved = storage.drafts.get(draftKey);
  const answers = saved?.kind === "thread" ? saved.answers : emptyAnswers();
  const value = (id: string) => Object.hasOwn(answers, id) ? answers[id]! : empty;
  const filled = (question: ExecutorQuestion) => !!(value(question.id).selected.length || value(question.id).free_text?.trim());
  const ready = request.questions.every(q => !q.required || filled(q)) && request.questions.some(filled);
  function edit(id: string, answer: Value) {
    const next = Object.assign(emptyAnswers(), answers, { [id]: answer });
    const phase = saved?.phase === "unknown" ? "unknown" : "editing";
    storage.save(draftKey, { kind: "thread", threadId, requestId: request.id, answers: next, text: draftText(request.questions, next), phase });
  }
  function submit() {
    const payload = Object.fromEntries(request.questions.filter(filled).map(({ id }) => [id, value(id)]));
    void send({ kind: "user_answer", answers: payload });
  }
  return <form className="if-prompt" onSubmit={event => { event.preventDefault(); if (ready && !disabled) submit(); }}>
    {request.questions.map(q => <Fields key={q.id} question={q} value={value(q.id)} disabled={disabled}
      update={answer => edit(q.id, answer)}/>)}
    <button className="ip-primary" disabled={disabled || !ready}>Ответить</button>
  </form>;
}

type Outcome = "sent" | "earlier" | "unknown";
type Finish = (id: string, outcome: Outcome) => void;

function confirmedOutcome(alreadyAnswered: boolean, previous: string | undefined): Outcome {
  if (!alreadyAnswered) return "sent";
  return previous === "unknown" ? "unknown" : "earlier";
}

function replyError(code: string) {
  if (code === "interaction_not_pending") return "Вопрос изменился. Ваш ответ не отправлен.";
  if (code === "interaction_busy") return "BB ещё обрабатывает запрос. Попробуйте снова.";
  if (code === "outcome_unknown") return "Проверяем, дошёл ли ответ.";
  return "Не удалось отправить ответ.";
}

function Request({ request, props, finish, reload }: {
  request: LiveRequest; props: Props; finish: Finish; reload: () => void;
}) {
  const { port, runId, cardId, rev, storage } = props;
  const sending = useRef(false);
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const key = threadDraftKey(props.threadId, request.id);
  const draft = storage.drafts.get(key);
  const disabled = busy || props.busy || draft?.phase === "sending" || !port?.answerInteraction;
  function remember(phase: SavedAnswer["phase"]) {
    if (draft) storage.save(key, { ...draft, phase });
    else if (phase === "unknown") storage.save(key, {
      kind: "thread", threadId: props.threadId, requestId: request.id, text: "", answers: emptyAnswers(), phase,
    });
  }

  function applyResult(result: InteractionAnswerResult) {
    if (result.ok) {
      const outcome = confirmedOutcome(result.already_answered, draft?.phase);
      if (outcome === "sent") storage.save(key, undefined);
      else remember(outcome === "earlier" ? "unsent" : "verified");
      finish(request.id, outcome);
      return;
    }
    const { code } = result;
    const uncertain = code === "outcome_unknown" || draft?.phase === "unknown";
    remember(uncertain ? "unknown" : "unsent");
    fail(replyError(uncertain ? "outcome_unknown" : code));
    if (uncertain || code === "interaction_not_pending") reload();
  }

  async function send(response: InteractionResponse) {
    if (disabled || sending.current) return;
    sending.current = true;
    lock(true);
    fail("");
    remember("sending");
    try {
      const result = await port!.answerInteraction!({ scope: { campaign: runId }, expected_rev: rev,
        payload: { card_id: cardId, interaction_id: request.id, response } });
      applyResult(result);
    } catch {
      remember("unknown");
      fail(replyError("outcome_unknown"));
    } finally {
      sending.current = false;
      lock(false);
    }
  }

  return <div aria-busy={busy}>
    {request.kind === "form" && <p>{request.title}</p>}
    {request.kind === "user_question" && <UserQuestion request={request} storage={storage} draftKey={key} threadId={props.threadId} disabled={disabled} send={send}/>}
    {request.kind === "approval" && <>
      <b>{request.subject}</b>
      {request.details.map((line, i) => <p className="ip-question-text" key={i}>{line}</p>)}
      <div className="ip-actions">
        {request.decisions.map(decision => <button key={decision} data-question-action="" disabled={disabled} onClick={() => void send({ kind: "approval", decision })}>
          {decision === "allow_once" ? "Разрешить" : "Отклонить"}
        </button>)}
      </div>
    </>}
    {busy && <p role="status">Отправляется…</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function isLive(row: CardInteraction): row is LiveRequest {
  return row.kind === "user_question" || row.kind === "approval" || row.kind === "form";
}

const outcomes: Record<Outcome, string> = {
  sent: "Ответ отправлен.",
  earlier: "На вопрос уже ответили. Ваш ответ не отправлен.",
  unknown: "На вопрос ответили. Отправка вашего ответа не подтверждена.",
};

function RequestStatus({ rows, outcome, waiting }: { rows: CardInteraction[]; outcome?: Outcome; waiting: boolean }) {
  if (rows.some(row => row.kind === "expired")) return <p role="status">Срок вопроса истёк.</p>;
  if (rows.some(row => row.kind === "resolving")) return <p role="status">BB ещё обрабатывает запрос.</p>;
  if (outcome) return <p role="status">{outcomes[outcome]}</p>;
  if (waiting && !rows.length) return <p role="status">В треде нет ожидающих запросов.</p>;
  return null;
}

export function ThreadQuestion(props: Props & ReturnType<typeof useCardRequests>) {
  const { requests, reload } = props;
  const [completed, remember] = useState<{ ids: string[]; outcome?: Outcome }>({ ids: [] });
  const rows = requests?.filter(request => !completed.ids.includes(request.id)) ?? [];
  const pending = props.waiting ? rows.filter(isLive) : [];
  function finish(id: string, outcome: Outcome) {
    remember(old => ({ ids: [...old.ids, id], outcome }));
    reload();
  }
  return <>
    {requests === undefined && props.waiting && <p role="status">Читаем запросы треда…</p>}
    {requests === null && props.waiting && <p role="alert">Не удалось прочитать запросы треда.</p>}
    {requests && <RequestStatus rows={rows} waiting={props.waiting} outcome={completed.outcome}/>}
    {pending.map(request => <Request key={request.id} request={request} props={props} reload={reload} finish={finish}/>)}
    <RetainedAnswers drafts={props.storage.drafts} exclude={pending.map(request => threadDraftKey(props.threadId, request.id))}/>
  </>;
}
