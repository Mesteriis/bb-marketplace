// ADR-0006 D122. Весь журнал контроллера в снимке транзакции, без лимита выдачи view.history.
import { TASK_PHASES, transitionTask } from "../../domain/index.ts";
import { z } from "zod";
import { appendEvent, type EventInput } from "../../storage/journal.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { checkedHistory } from "./author-history.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { readExecutionLinks } from "./execution-links.ts";
import { nonEmpty, readTask, type AuthorIdentity } from "./shared.ts";

const author = z.object({ actor_id: nonEmpty, attempt_id: nonEmpty.optional(), profile_id: nonEmpty.optional() });
const binding = z.object({ task_id: nonEmpty, assignment_id: nonEmpty, attempt_id: nonEmpty, actor_id: nonEmpty });
type Binding = z.infer<typeof binding>;
interface Attempt { attempt_no: number; attempt_id: string | null; assignment_id: string | null; profile_id: string | null }

type AssignmentEvent = Pick<EventInput, "id" | "originNodeId" | "sourceTs" | "receivedTs" | "actor" | "correlationId">;

/** Только для доверенного резолвера контроллера, в Tx закрепления. actor команды может быть координатором. */
export function recordExecutor(tx: Tx, event: AssignmentEvent, link: Binding) {
  const payload = binding.parse(link);
  const task = readTask(tx, payload.task_id);
  const attempt = attemptExecutors(tx, payload.task_id).find(a => a.attempt_id === payload.attempt_id);
  if (!task || attempt?.assignment_id !== payload.assignment_id || !attempt.profile_id?.trim()) {
    throw new Error("Не подтверждена связь исполнителя с назначением задачи");
  }
  return appendEvent(tx, {
    id: event.id, originNodeId: event.originNodeId, sourceTs: event.sourceTs, receivedTs: event.receivedTs,
    actor: event.actor, correlationId: event.correlationId, action: "executor.assigned", result: "ok", confidence: "observed",
    entityRefs: [{ type: "task", id: task.id, rev: task.rev }], payload,
  });
}

function attemptExecutors(reader: SqlReader, taskId: string) {
  return reader.all<Attempt & { profile_revision_id: unknown; revision_id: unknown }>(`
    SELECT a.attempt_no, a.id AS attempt_id, s.id AS assignment_id,
           s.profile_revision_id, r.id AS revision_id, r.profile_id
    FROM execution_attempt a
    LEFT JOIN assignment s ON s.id = a.assignment_id AND s.task_id = a.task_id
    LEFT JOIN agent_profile_revision r ON r.id = s.profile_revision_id
    WHERE a.task_id = ?`, [taskId]).map(attempt => {
    // Неполная связь оставляет попытку в снимке без подтверждённого профиля.
    if (!nonEmpty.safeParse(attempt.profile_revision_id).success || !nonEmpty.safeParse(attempt.revision_id).success) {
      return { ...attempt, profile_id: null };
    }
    return attempt;
  });
}

/** Производный идентификатор (D367) постоянным не является: связь с ним не называет исполнителя (D417). */
const derived = (actorId: string): boolean => actorId.startsWith("attempt:") || actorId.startsWith("thread:");

function executors(attempts: Attempt[], bindings: Binding[]): AuthorIdentity[] | undefined {
  const links = new Map(attempts.map(a => [a.attempt_id, a]));
  const covered = new Set<string>();
  const authors: AuthorIdentity[] = [];
  for (const b of bindings) {
    if (links.get(b.attempt_id)?.assignment_id !== b.assignment_id || derived(b.actor_id)) return undefined;
    covered.add(b.attempt_id);
    authors.push({ actor_id: b.actor_id, attempt_id: b.attempt_id });
  }
  for (const a of attempts) {
    if (!a.assignment_id || !a.attempt_id?.trim()) return undefined;
    if (!covered.has(a.attempt_id) || !a.profile_id?.trim()) return undefined;
    authors.push({ attempt_id: a.attempt_id, profile_id: a.profile_id });
  }
  return authors;
}

type Entry = NonNullable<ReturnType<typeof checkedHistory>>[number];

const actorSchema = z.object({ id: nonEmpty, kind: z.enum(["agent", "user"]), attempt_id: nonEmpty.optional() });

function eventAuthor(row: Entry, payload: Record<string, unknown>, taskId: string) {
  const identity = author.parse(payload.author);
  const actor = actorSchema.parse(JSON.parse(row.actor_json));
  if (identity.actor_id !== actor.id || actor.attempt_id !== identity.attempt_id) return undefined;
  if (actor.kind === "agent" && (!identity.profile_id || !identity.attempt_id)) return undefined;
  if (row.action === "result.report" &&
      (payload.task_id !== taskId || !identity.attempt_id || payload.attempt_id !== identity.attempt_id)) return undefined;
  return identity;
}

const stepActor = z.object({ kind: z.literal("automation"), id: z.literal("pipeline") });
const rework = z.object({
  previous_attempt_id: nonEmpty.nullable(), new_attempt_id: nonEmpty,
  previous_assignment_id: nonEmpty.optional(), assignment_id: nonEmpty.optional(),
});

function validRework(payload: Record<string, unknown>, attempts: Map<string | null, Attempt>, replacement = false) {
  const link = rework.parse(payload);
  const next = attempts.get(link.new_attempt_id);
  if (!next) return false;
  if (link.previous_attempt_id === null) return true;
  const prev = attempts.get(link.previous_attempt_id);
  if (!prev || next.attempt_no <= prev.attempt_no) return false;
  if (next.assignment_id === prev.assignment_id) return true;
  return replacement && link.previous_assignment_id === prev.assignment_id && link.assignment_id === next.assignment_id;
}

const transition = z.object({ from: z.enum(TASK_PHASES), to: z.enum(TASK_PHASES) });
/**
 * Имена событий, которыми задача меняет фазу. Приёмка до P7-06b писалась переходом, после — `task.accept`: читаются обе
 * формы. У отдельных операций направление одно, иное — подмена.
 */
const MOVES: Readonly<Record<string, { readonly from?: string; readonly to?: string }>> = {
  "task.transition": {}, "task.accept": { from: "review", to: "accepted" }, "review.request": { from: "work", to: "review" },
  "review.reject": { from: "review", to: "work" },
};
const isMove = (action: string): boolean => Object.hasOwn(MOVES, action);

/** Возврат без сдачи меняет попытку, сохраняя фазу work. Старые записи имеют ту же форму. */
function unreportedReturn(row: Entry, from: string, to: string): boolean {
  if (row.action !== "review.reject" || from !== "work" || to !== "work") return false;
  return actorSchema.parse(JSON.parse(row.actor_json)).kind === "user";
}

function eventPayload(row: Entry) {
  const payload = z.record(z.string(), z.unknown()).parse(JSON.parse(row.payload_json));
  if (isMove(row.action)) {
    const { from, to } = transition.parse(payload);
    const fixed = MOVES[row.action]!;
    if (!unreportedReturn(row, from, to) && (!transitionTask(from, to).ok || (fixed.from ?? from) !== from || (fixed.to ?? to) !== to)) {
      throw new Error("Недостоверный переход");
    }
  }
  return payload;
}

function otherTransition(row: Entry, payload: Record<string, unknown>, known: Map<string | null, Attempt>) {
  if (payload.from === "work" && payload.to === "work") return typeof payload.previous_attempt_id === "string" && validRework(payload, known);
  if (payload.from === "review" && payload.to === "work") {
    const replacement = row.action === "review.reject" && stepActor.safeParse(JSON.parse(row.actor_json)).success;
    return validRework(payload, known, replacement);
  }
  return true;
}

/** Перевод на проверку шагом конвейера (К6, T1575) любой из двух операций — сдача без автора: код результата не делал. */
const stepped = (row: Entry): boolean => (row.action === "task.transition" || row.action === "review.request")
  && eventPayload(row).to === "review" && stepActor.safeParse(JSON.parse(row.actor_json)).success;

function collect(all: Entry[], taskId: string, attempts: Attempt[]) {
  const rows = all.filter((row) => !stepped(row));
  const sent: AuthorIdentity[] = [];
  const reported: AuthorIdentity[] = [];
  const bindings: Binding[] = [];
  const known = new Map(attempts.map(a => [a.attempt_id, a]));
  for (const row of rows) {
    const payload = eventPayload(row);
    if (row.action === "executor.assigned") {
      const b = binding.parse(payload);
      if (b.task_id !== taskId) return undefined;
      bindings.push(b);
      continue;
    }
    if (isMove(row.action) && payload.to !== "review") {
      if (!otherTransition(row, payload, known)) return undefined;
      continue;
    }
    const identity = eventAuthor(row, payload, taskId);
    if (!identity) return undefined;
    if (row.action === "result.report") reported.push(identity);
    else sent.push(identity);
  }
  return { sent, reported, bindings, handed: rows.length < all.length || sent.length > 0 };
}

function knownAttempts(attempts: Attempt[], authors: AuthorIdentity[]) {
  const known = new Set(attempts.map(a => a.attempt_id));
  return authors.every(a => a.attempt_id === undefined || known.has(a.attempt_id));
}

function coveredAuthors(reader: SqlReader, taskId: string, controller: string) {
  const task = readTask(reader, taskId);
  if (!task || !task.current_attempt_id || !readExecutionLinks(reader, task)) return undefined;
  const attempts = attemptExecutors(reader, taskId);
  const rows = checkedHistory(reader, taskId, controller);
  const facts = rows && collect(rows, taskId, attempts);
  if (!facts?.handed) return undefined;
  const workers = executors(attempts, facts.bindings);
  if (!workers) return undefined;
  const { sent, reported } = facts;
  const authors = [...sent, ...reported, ...workers];
  if (!knownAttempts(attempts, authors)) return undefined;
  return authors;
}

export function resultAuthors(reader: SqlReader, taskId: string, controller?: string): AuthorIdentity[] | undefined {
  try {
    return coveredAuthors(reader, nonEmpty.parse(taskId), nonEmpty.parse(controller));
  } catch {
    // T879 N01/N12: оборванное чтение и неразбираемый снимок не дают частичного права.
    return undefined;
  }
}
