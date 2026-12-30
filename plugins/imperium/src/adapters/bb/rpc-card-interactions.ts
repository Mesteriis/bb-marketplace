import { ownerPanelAllowed } from "./panel-permissions.ts";
import { randomUUID } from "node:crypto";
import {
  CardInteractionAnswer, CardInteractionView, type CardInteraction, type ExecutorQuestion, type InteractionAnswer, type InteractionAnswerResult, type InteractionResponse,
} from "../../core/application/transports/card-interactions.ts";
import { ASKING, readRunView } from "../../core/application/view/pipeline-read.ts";
import { touchRun } from "../../core/orchestration/pipeline/store.ts";
import { appendEvent } from "../../core/storage/journal.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { cleanOf, interactionExpired, ACTIVITY_CHANNEL } from "./executor-attention.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { safeLog } from "./events.ts";
import { classifyHostError } from "./dto-mapping.ts";
import { panelEvidence, type RpcMethod } from "./panel.ts";

import {
  getInteraction, listInteractions, resolveCardInteraction, type ThreadInteraction as Interaction,
  type ThreadInteractionResolution as Resolution,
} from "./threads.ts";

type Approval = Extract<Interaction["payload"], { kind: "approval" }>;
type Permissions = Extract<Approval["subject"], { kind: "permission_grant" }>["permissions"];
type Permit = (reader: SqlReader, projectId: string) => boolean;
const invalid = { ok: false, code: "invalid_payload" };
const stale = { ok: false, code: "interaction_not_pending" } as const;
const unavailable = { ok: false, code: "host_unavailable" };
const already = { ok: true, already_answered: true } as const;
const busy = { ok: false, code: "interaction_busy" } as const;
const unknown = { ok: false, code: "outcome_unknown" } as const;
const RESOLVE_MS = 2500;

function permissionDetails(permission: Permissions): string[] {
  return [
    ...(permission.fileSystem?.read ?? []).map(path => "Чтение · " + path),
    ...(permission.fileSystem?.write ?? []).map(path => "Запись · " + path),
    ...(permission.network?.enabled === true ? ["Доступ к сети"] : []),
  ];
}

const SUBJECTS = {
  command: "Запуск команды", file_change: "Изменение файлов", permission_grant: "Выдача разрешений",
  plan: "Утверждение плана", tool_use: "Запуск инструмента",
};

function details(subject: Approval["subject"]): readonly (string | null | undefined)[] {
  switch (subject.kind) {
    case "command": return [subject.command, subject.cwd];
    case "file_change": return [subject.writeScope];
    case "permission_grant": return [subject.toolName, ...permissionDetails(subject.permissions)];
    case "plan": return [subject.plan];
    case "tool_use": return [subject.tool, subject.presentation?.title, subject.presentation?.detail];
  }
}

const CLAUDE_QUESTION_ID = /^toolu_[\da-f]{32}:question-\d+(?::option-\d+)?$/i;

function questionView(
  questions: ExecutorQuestion[], text: (value: string) => string, claudeCode: boolean,
): ExecutorQuestion[] | undefined {
  // BB связывает ответ с этими идентификаторами побайтно. Произвольные значения других форм проверяем как текст.
  const safeId = (value: string) => (claudeCode && CLAUDE_QUESTION_ID.test(value)) || text(value) === value;
  if (questions.some(q => !safeId(q.id) || q.options?.some(o => !safeId(o.value)))) return;
  return questions.map(({ id, prompt, required, allowFreeText, multiSelect, options }) => ({
    id, prompt: text(prompt), required, allowFreeText, multiSelect,
    ...(options === undefined ? {} : { options: options.map(({ value, label, description }) => ({
      value, label: text(label), ...(description === undefined ? {} : { description: text(description) }),
    })) }),
  }));
}

function describe(request: Interaction, clean: ReturnType<typeof cleanOf>): CardInteraction {
  const { id, payload } = request;
  const text = (value: string) => clean({ text: value }).text;
  if (payload.kind === "user_question") {
    const claudeCode = "providerId" in request && request.providerId === "claude-code";
    const questions = questionView(payload.questions, text, claudeCode);
    return questions === undefined ? { id, kind: "form", title: "Вопрос исполнителя" } : { id, kind: "user_question", questions };
  }
  if (payload.kind === "approval") {
    const subject = SUBJECTS[payload.subject.kind];
    const decisions = payload.availableDecisions.filter(value => value !== "allow_for_session");
    return { id, kind: "approval", subject, decisions, details: [...new Set([payload.reason, ...details(payload.subject)])]
      .filter((line): line is string => !!line).map(text) };
  }
  return { id, kind: "form", title: text(payload.title) };
}

type Answered = Extract<InteractionResponse, { kind: "user_answer" }>["answers"][string];

function validAnswer(question: ExecutorQuestion, answer: Answered): boolean {
  const { selected, free_text } = answer;
  if (!question.allowFreeText && free_text !== undefined) return false;
  if (!question.multiSelect && selected.length > 1) return false;
  if (new Set(selected).size !== selected.length) return false;
  return selected.every(value => question.options?.some(option => option.value === value));
}

function userResolution(questions: ExecutorQuestion[], answers: Record<string, Answered>): Resolution | undefined {
  const allKnown = Object.keys(answers).every(id => questions.some(q => q.id === id));
  if (!allKnown) return;
  const accepted: [string, { selected: string[]; freeText?: string }][] = [];
  for (const question of questions) {
    const answer = Object.hasOwn(answers, question.id) ? answers[question.id] : undefined;
    const filled = !!(answer?.selected.length || answer?.free_text?.trim());
    if (question.required && !filled) return;
    if (answer === undefined) continue;
    if (!validAnswer(question, answer)) return;
    accepted.push([question.id, { selected: answer.selected, ...(answer.free_text ? { freeText: answer.free_text } : {}) }]);
  }
  return { kind: "user_answer", answers: Object.fromEntries(accepted) };
}

function resolveWith(request: Interaction, answer: InteractionResponse): Resolution | undefined {
  const { payload } = request;
  if (payload.kind === "user_question" && answer.kind === "user_answer") return userResolution(payload.questions, answer.answers);
  if (payload.kind !== "approval" || answer.kind !== "approval" || !payload.availableDecisions.includes(answer.decision)) return;
  if (answer.decision === "deny") return { decision: "deny" };
  return { decision: "allow_once", grantedPermissions: payload.subject.kind === "permission_grant" ? payload.subject.permissions : null };
}

function canAnswer(context: TransportsContext, reader: SqlReader, campaign: string, project: string) {
  return ownerPanelAllowed(context, reader, "pipeline.run.repeat", "campaign.create", { campaign, project });
}

function targetOf(context: TransportsContext, runId: string, cardId: string, allowed: Permit, write: boolean) {
  return context.storage.uow.read(reader => {
    const view = readRunView(reader, runId, project => write ? canAnswer(context, reader, runId, project) : allowed(reader, project), context.clock.now());
    if (!view) return;
    const card = view.cards.find(card => card.cardId === cardId);
    if (!card) return;
    const holder = card.holder?.threadRef;
    const threadId = holder?.nodeId === context.nodeId ? holder.threadId : undefined;
    return { threadId, rev: card.rev, active: ASKING.has(view.run.state), waiting: card.waiting?.reason === "permission_pending" };
  });
}

const cancelled = (context: TransportsContext, signal?: AbortSignal) => signal?.aborted || context.stopping();

function matches(current: ReturnType<typeof targetOf>, threadId: string, revision: number) {
  return current?.threadId === threadId && current.active && current.waiting && current.rev === revision;
}

function signalAnswer(context: TransportsContext, owner: string, input: InteractionAnswer, sent: boolean) {
  const { scope: { campaign }, payload: { card_id, response }, expected_rev } = input;
  const now = context.clock.now();
  const id = randomUUID();
  const stored = context.storage.uow.run(tx => {
    if (sent) appendEvent(tx, {
      id, correlationId: id, originNodeId: context.nodeId, sourceTs: now, receivedTs: now, confidence: "observed",
      actor: { kind: "user", id: owner }, action: "pipeline.run.answer_interaction",
      entityRefs: [{ type: "task", id: card_id, rev: expected_rev }], result: "ok", payload: { kind: response.kind },
    });
    // Надзор сам сверит запросы. Смена номера изменения заявки будит его ближайшим тактом.
    touchRun(tx, campaign);
  });
  if (!stored.ok) safeLog((line) => context.bb.log.warn(line))("Не удалось записать факт ответа на запрос треда.");
  context.bb.realtime.publish(ACTIVITY_CHANNEL, { taskId: card_id });
}

function visibleRequests(requests: Interaction[], threadId: string, waiting: boolean, clean: ReturnType<typeof cleanOf>): CardInteraction[] {
  const local = requests.filter(row => row.threadId === threadId && row.id);
  const now = Date.now();
  const open = local.filter(row => ["pending", "resolving"].includes(row.status) && !interactionExpired(row, now));
  if (open.length) return waiting ? open.map(row => row.status === "resolving"
    ? { id: row.id, kind: "resolving" } : describe(row, clean)) : [];
  const latest = local.sort((a, b) => b.createdAt - a.createdAt)[0];
  return latest && ["pending", "resolving"].includes(latest.status) && interactionExpired(latest, now)
    ? [{ id: latest.id, kind: "expired" }] : [];
}

function sameRequest(row: Interaction | undefined, threadId: string, id: string): row is Interaction {
  return row?.id === id && row.threadId === threadId;
}

async function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return;
  let abort!: () => void;
  const stopped = new Promise<undefined>(done => {
    abort = () => done(undefined);
    signal.addEventListener("abort", abort, { once: true });
  });
  return Promise.race([work, stopped]).finally(() => signal.removeEventListener("abort", abort));
}

function terminalReply(row: Interaction | null | undefined): InteractionAnswerResult | undefined {
  if (row === undefined) return unknown;
  if (row?.status === "resolved") return already;
  if (!row || row.status === "interrupted" || interactionExpired(row)) return stale;
  if (row.status === "resolving") return busy;
  return undefined;
}

export function cardInteractionRpc(context: TransportsContext, allowed: Permit): Record<"view.card_interactions" | "pipeline.run.answer_interaction", RpcMethod> {
  const { sdk } = context.bb;
  // Неизвестный исход удерживает только этот запрос, пока SDK ещё может его выполнить.
  const flights = new Set<string>();
  const answering = new Map<string, Promise<InteractionAnswerResult>>();
  const lookup = (runId: string, cardId: string, write = false) => targetOf(context, runId, cardId, allowed, write);

  const list = (threadId: string) => {
    const signal = AbortSignal.timeout(3000);
    return untilAbort(listInteractions(sdk, threadId, signal).catch(() => undefined), signal);
  };
  async function get(threadId: string, interactionId: string) {
    const signal = AbortSignal.timeout(3000);
    const read = getInteraction(sdk, { threadId, interactionId, signal })
      .then(row => sameRequest(row, threadId, interactionId) ? row : null)
      .catch(error => classifyHostError(error, { mutating: false, op: "thread" }).reason === "thread_not_found" ? null : undefined);
    return untilAbort(read, signal);
  }

  return {
    "view.card_interactions": async input => {
      const parsed = CardInteractionView.safeParse(input);
      if (!parsed.success) return invalid;
      const { runId, cardId, checking = [] } = parsed.data;
      const target = lookup(runId, cardId);
      if (!target) return { ok: false, code: "not_found" };
      if (!target.threadId) return target.waiting ? unavailable : { ok: true, value: [] };
      const requests = await list(target.threadId);
      if (!requests) return unavailable;
      const answered = await checkAnswers(requests, target.threadId, checking);
      const current = lookup(runId, cardId);
      if (current?.threadId !== target.threadId) return stale;
      const visible = visibleRequests(requests, target.threadId, current.waiting, cleanOf(context));
      return { ok: true, value: [...visible.filter(row => !answered.some(one => one.id === row.id)), ...answered] };
    },
    "pipeline.run.answer_interaction": async (input, signal) => {
      const parsed = CardInteractionAnswer.safeParse(input);
      if (!parsed.success) return invalid;
      const { scope: { campaign }, payload: { card_id } } = parsed.data;
      const owner = context.boundary?.panelOwner(panelEvidence(context));
      const target = lookup(campaign, card_id, true);
      if (!owner || !target) return { ok: false, code: "not_found" };
      if (!target.active || !target.threadId) return stale;
      return coordinateAnswer(target.threadId, owner, parsed.data, signal);
    },
  };

  async function checkAnswers(requests: Interaction[], threadId: string, ids: string[]): Promise<CardInteraction[]> {
    const checked = await Promise.all([...new Set(ids)].map(async id => {
      const inList = requests.some(row => sameRequest(row, threadId, id) && row.status === "resolved");
      const confirmed = inList || (await get(threadId, id))?.status === "resolved";
      return confirmed ? [{ id, kind: "answered" as const }] : [];
    }));
    return checked.flat();
  }

  async function coordinateAnswer(threadId: string, owner: string, input: InteractionAnswer, signal?: AbortSignal) {
    const key = JSON.stringify([threadId, input.payload.interaction_id]);
    const running = answering.get(key);
    if (running) {
      const result = await (signal ? untilAbort(running, signal) : running);
      return result?.ok ? already : result ?? unknown;
    }
    // Захватываем запрос до чтения pending: снимок BB может прийти уже после первой отправки.
    const work = Promise.resolve().then(() => answer(threadId, owner, input, signal)).finally(() => answering.delete(key));
    answering.set(key, work);
    return work;
  }

  async function answer(threadId: string, owner: string, input: InteractionAnswer, signal?: AbortSignal): Promise<InteractionAnswerResult> {
    const { scope: { campaign }, payload: { card_id, interaction_id, response }, expected_rev } = input;
    const requests = await list(threadId);
    if (!requests) return unknown;
    const request = requests.find(row => sameRequest(row, threadId, interaction_id));
    if (!request) return terminalReply(await get(threadId, interaction_id)) ?? stale;
    const terminal = terminalReply(request);
    if (terminal) return terminal;
    if (!matches(lookup(campaign, card_id, true), threadId, expected_rev)) return stale;
    if (cancelled(context, signal)) return stale;
    const resolution = resolveWith(request, response);
    if (!resolution) return { ok: false, code: "interaction_unsupported" };
    return send(threadId, owner, input, resolution, signal);
  }

  async function send(threadId: string, owner: string, input: InteractionAnswer, resolution: Resolution, signal?: AbortSignal): Promise<InteractionAnswerResult> {
    const interactionId = input.payload.interaction_id;
    const key = JSON.stringify([threadId, interactionId]);
    if (flights.has(key)) return busy;
    flights.add(key);
    const limit = AbortSignal.timeout(RESOLVE_MS);
    const deadline = signal ? AbortSignal.any([signal, limit]) : limit;
    const work = Promise.resolve().then(() => cancelled(context, deadline) ? undefined
      : resolveCardInteraction(sdk, { threadId, interactionId, resolution }))
      .then(row => {
        if (!sameRequest(row, threadId, interactionId) || row.status !== "resolved") return false;
        if (!context.stopping()) signalAnswer(context, owner, input, true);
        return true;
      }).catch(() => false).finally(() => flights.delete(key));
    if (await untilAbort(work, deadline)) return { ok: true, already_answered: false };
    const seen = (await list(threadId))?.find(row => sameRequest(row, threadId, interactionId));
    // Список подтверждает состояние запроса, но не автора ответа после обрыва связи.
    if (seen?.status === "resolved" && !context.stopping()) signalAnswer(context, owner, input, false);
    return seen?.status === "interrupted" ? stale : unknown;
  }
}
