// T1574: тред текущей попытки через SDK — идёт ли ход и какие вопросы не отвечены — и сигнал открытому окну.
import { z } from "zod";
import { createSanitizer } from "../../core/context/sanitizer.ts";
import {
  currentThreadById, type ExecutorSeen, type ExecutorThread, type Waiting, type WaitingKind, type WaitingSubject,
} from "../../core/application/view/executor-seen.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import { manualAttention } from "../../core/storage/reminders.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { listInteractions } from "./threads.ts";

/** Канал сигнала окну: `{ taskId }` — перечитать доску и задачу. */
export const ACTIVITY_CHANNEL = "attempt-activity";

const REASON_LIMIT = 200;
const READ_MS = 3000;
/** Отдельного события «вопрос закрыт» у BB нет: ответ виден по событиям треда. */
const WATCHED = ["interaction.pending", "thread.active", "thread.idle", "thread.failed", "experimental_thread.events"] as const;

const SUBJECTS: Readonly<Record<string, WaitingSubject>> = {
  command: "command", file_change: "file_change", permission_grant: "permission", plan: "plan", tool_use: "tool",
};

const Pending = z.object({
  status: z.enum(["pending", "resolving"]),
  expiresAt: z.number().nullish().catch(undefined),
  createdAt: z.number(),
  payload: z.object({
    kind: z.string(),
    reason: z.string().nullish().catch(undefined),
    title: z.string().optional().catch(undefined),
    subject: z.object({ kind: z.string(), command: z.string().optional().catch(undefined) }).optional().catch(undefined),
    questions: z.array(z.object({ prompt: z.string() })).optional().catch(undefined),
  }),
});
type Payload = z.output<typeof Pending>["payload"];

const KINDS: Readonly<Record<string, WaitingKind>> = { approval: "approval", user_question: "question" };

/** Причина, повторяющая команду, не показывается вовсе: тело команды наружу не идёт. */
function saidOf({ kind, reason, title, subject, questions }: Payload): string | undefined {
  if (kind === "user_question") return questions?.[0]?.prompt;
  if (kind !== "approval") return title;
  const command = subject?.command?.trim();
  return command && reason?.includes(command) ? undefined : (reason ?? undefined);
}

function shortened(text: string | undefined): string | undefined {
  const line = text?.replace(/\s+/g, " ").trim();
  if (!line) return undefined;
  return line.length <= REASON_LIMIT ? line : `${line.slice(0, REASON_LIMIT - 1)}…`;
}

function described(payload: Payload, count: number): Waiting {
  const subject = payload.kind === "approval" ? SUBJECTS[payload.subject?.kind ?? ""] : undefined;
  return { count, kind: KINDS[payload.kind] ?? "form", ...(subject === undefined ? {} : { subject }) };
}

export function interactionExpired({ expiresAt }: { expiresAt?: number | null | undefined }, now = Date.now()) {
  return expiresAt != null && expiresAt <= now;
}

function unanswered(interactions: unknown) {
  const now = Date.now();
  return Array.isArray(interactions) ? interactions.flatMap(item => Pending.safeParse(item).data ?? [])
    .filter(item => !interactionExpired(item, now)) : [];
}

/** Надзор ждёт завершения разрешения, даже если на запрос уже нельзя ответить повторно. */
export const hasOutstandingInteraction = (interactions: unknown) => unanswered(interactions).length > 0;

/** `clean` очищает от известных значений до обрезки: половина значения уже не узнаётся. */
export function waitingOf(interactions: unknown, clean: <T>(value: T) => T): Waiting | undefined {
  const pending = unanswered(interactions).filter(item => item.status === "pending").sort((a, b) => a.createdAt - b.createdAt);
  const [first] = pending;
  if (first === undefined) return undefined;
  const reason = shortened(clean({ reason: saidOf(first.payload) }).reason);
  return { ...described(first.payload, pending.length), ...(reason === undefined ? {} : { reason }) };
}

const byShape = createSanitizer(() => null).record;

export const cleanOf = (context: TransportsContext): (<T>(value: T) => T) => {
  const cleaner = cleanerOf(context.storage.uow);
  return cleaner === undefined ? byShape : (value) => cleaner.record(value);
};

/** Несостоявшееся чтение ничего не говорит о треде: остаётся записанное состояние. */
const tried = async <T>(read: () => Promise<T>): Promise<T | undefined> => {
  try {
    return await read();
  } catch {
    return undefined;
  }
};

/** `status` — уже известный из события; без него тред читается. */
async function seenOf(context: TransportsContext, threadId: string, status?: string): Promise<ExecutorSeen> {
  const signal = AbortSignal.timeout(READ_MS);
  const [known, interactions] = await Promise.all([
    status ?? tried(async () => (await context.bb.sdk.threads.get({ threadId, signal })).status),
    tried(() => listInteractions(context.bb.sdk, threadId, signal)),
  ]);
  const waiting = waitingOf(interactions, cleanOf(context));
  return { working: known === "active", ...(waiting === undefined ? {} : { waiting }) };
}

/** По идентификатору попытки; читаются только названные треды. */
export async function readExecutors(context: TransportsContext, threads: readonly ExecutorThread[]): Promise<ReadonlyMap<string, ExecutorSeen>> {
  return new Map(await Promise.all(threads.map(async ({ attemptId, threadId }) => {
    const seen = await seenOf(context, threadId);
    const attention = context.storage.uow.read((reader) => manualAttention(reader, attemptId));
    return [attemptId, { ...seen, ...(attention === undefined ? {} : { attention }) }] as const;
  })));
}

/** Тред, как его несёт событие хоста. */
interface Signalled {
  readonly id: string;
  readonly status?: string;
}

/**
 * Событие треда текущей попытки: сигнал окну — только когда изменилось, работает ли исполнитель и чего он ждёт. Подписка —
 * с первого вызова: пока окно не читало доску, будить нечего, а порядок старта она не меняет.
 */
export function executorWatch(context: TransportsContext): () => void {
  let watching = false;
  return () => {
    if (!watching) subscribe(context);
    watching = true;
  };
}

function subscribe(context: TransportsContext): void {
  const said = new Map<string, string>();
  const queued = new Map<string, Promise<void>>();

  async function check({ id: threadId, status }: Signalled): Promise<void> {
    if (context.stopping()) return;
    const current = context.storage.uow.read((reader) => currentThreadById(reader, context.nodeId, threadId));
    if (current === undefined) return;
    const summary = JSON.stringify(await seenOf(context, threadId, status));
    if (context.stopping() || said.get(current.attemptId) === summary) return;
    said.set(current.attemptId, summary);
    context.bb.realtime.publish(ACTIVITY_CHANNEL, { taskId: current.taskId });
  }

  /** Проверки одного треда идут по очереди: запоздавшее чтение не должно затереть более новое. */
  const inTurn = (thread: Signalled): Promise<void> => {
    const next = (queued.get(thread.id) ?? Promise.resolve()).then(() => tried(() => check(thread)));
    queued.set(thread.id, next);
    return next;
  };

  for (const name of WATCHED) {
    try {
      // Событие не той формы молча пропускается: обработчик не бросает.
      context.bb.events.on(name, (payload: { thread?: Signalled }) => (payload.thread === undefined ? undefined : inTurn(payload.thread)));
    } catch {
      // Хост не принял событие: окно узнает при следующем чтении доски.
    }
  }
}
