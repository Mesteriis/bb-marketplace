// P4-14 (D929): раунды сверки, ждущие владельца, — одно чтение рядом с писателем (`openReconcileRound`, `registry.ts`).
// Как раунд и вопрос лежат в базе, знает только эта папка: чтения панели получают готовые записи. Строку `question`
// сверка пишет без события, поэтому она читается напрямую, а не из проекции очереди.
import { z } from "zod";
import { canonicalJson } from "../../storage/hash-chain.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

export interface OpenRound {
  readonly originNodeId: string;
  /** `event.seq` открытия — номер раунда для ответа владельца. */
  readonly seq: number;
  readonly intentId: string;
  readonly intentKind: "spawn" | "send";
  readonly attemptId: string | null;
  readonly projectId: string | null;
  /** Без удалённых тредов: привязать их нельзя. */
  readonly candidates: readonly { readonly nodeId: string; readonly threadId: string }[];
  /** Открытый вопрос раунда; `projectId` — проект его кампании. */
  readonly question: { readonly text: string; readonly taskIds: readonly string[]; readonly projectId: string | null } | null;
}

export type OpenRounds = { readonly ok: true; readonly rounds: readonly OpenRound[] } | { readonly ok: false };

/** Поля, которые читаются; добавленные писателем позже не мешают. */
const Opened = z.object({
  intent_id: z.string().min(1),
  kind: z.enum(["spawn", "send"]),
  attempt_id: z.string().nullable(),
  question_id: z.string().nullable(),
  scope: z.object({ project_id: z.string().optional() }),
  candidates: z.array(z.object({ node_id: z.string(), thread_id: z.string(), deleted: z.boolean() })),
});
const Resolved = z.object({ opened_seq: z.number().int() });

interface Row {
  readonly seq: number;
  readonly origin_node_id: string;
  readonly action: string;
  readonly payload_json: string | null;
}

interface Round {
  readonly origin: string;
  readonly seq: number;
  readonly body: z.output<typeof Opened>;
}

const parsed = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? "") as unknown;
  } catch {
    return undefined;
  }
};

/** Раунды каждого намерения по порядку и решённые раунды; `undefined` — тело события не по форме. */
function fold(events: readonly Row[]): { readonly intents: readonly (readonly Round[])[]; readonly resolved: ReadonlySet<string> } | undefined {
  const intents = new Map<string, Round[]>();
  const resolved = new Set<string>();
  for (const { seq, origin_node_id: origin, action, payload_json } of events) {
    if (action === "reconcile.resolve") {
      const body = Resolved.safeParse(parsed(payload_json));
      if (!body.success) return undefined;
      resolved.add(canonicalJson([origin, body.data.opened_seq]));
    } else {
      const body = Opened.safeParse(parsed(payload_json));
      if (!body.success) return undefined;
      const key = canonicalJson([origin, body.data.intent_id]);
      const rounds = intents.get(key) ?? [];
      rounds.push({ origin, seq, body: body.data });
      intents.set(key, rounds);
    }
  }
  return { intents: [...intents.values()], resolved };
}

const taskIdsOf = (blocks: string | null): readonly string[] => {
  const list = parsed(blocks);
  return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
};

/** `closed` — вопрос раунда уже закрыт, и раунд владельца не ждёт. Нет строки — раунд виден без вопроса. */
function questionOf(reader: SqlReader, id: string | null): OpenRound["question"] | "closed" {
  if (id === null) return null;
  const row = reader.get<{ text: string; status: string; blocks_json: string | null; project_id: string | null }>(
    "SELECT q.text, q.status, q.blocks_json, c.project_id FROM question q LEFT JOIN campaign c ON c.id = q.campaign_id WHERE q.id = ?",
    [id],
  );
  if (row === undefined) return null;
  return row.status === "open" ? { text: row.text, taskIds: taskIdsOf(row.blocks_json), projectId: row.project_id } : "closed";
}

/** Открытый вопрос одного из прежних нерешённых раундов, начиная с более позднего. */
function earlierQuestion(reader: SqlReader, earlier: readonly Round[]): OpenRound["question"] {
  for (const { body } of [...earlier].reverse()) {
    const question = questionOf(reader, body.question_id);
    if (question !== null && question !== "closed") return question;
  }
  return null;
}

/**
 * Что ждёт владельца по намерению: последний раунд — ответ принимается по его номеру (P3D-03b). Вопрос последнего раунда
 * закрыт — раунд остаётся с прежним открытым вопросом: закрытие одного не отвечает на другой (D979).
 */
function waitingOf(reader: SqlReader, rounds: readonly Round[], resolved: ReadonlySet<string>): OpenRound[] {
  const open = (round: Round): boolean => !resolved.has(canonicalJson([round.origin, round.seq]));
  const { origin, seq, body } = rounds.at(-1)!;
  if (!open(rounds.at(-1)!)) return [];
  let question = questionOf(reader, body.question_id);
  if (question === "closed") {
    question = earlierQuestion(reader, rounds.slice(0, -1).filter(open));
    if (question === null) return [];
  }
  return [{
    originNodeId: origin, seq, intentId: body.intent_id, intentKind: body.kind, attemptId: body.attempt_id,
    projectId: body.scope.project_id ?? null,
    candidates: body.candidates.filter((c) => !c.deleted).map((c) => ({ nodeId: c.node_id, threadId: c.thread_id })),
    question,
  }];
}

export function openRounds(reader: SqlReader): OpenRounds {
  const state = fold(reader.all<Row>(
    "SELECT seq, origin_node_id, action, payload_json FROM event WHERE action IN ('reconcile.opened', 'reconcile.resolve') ORDER BY seq",
  ));
  if (state === undefined) return { ok: false };
  return { ok: true, rounds: state.intents.flatMap((rounds) => waitingOf(reader, rounds, state.resolved)).sort((a, b) => a.seq - b.seq) };
}
