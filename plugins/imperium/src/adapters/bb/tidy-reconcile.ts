import { z } from "zod";
import { createOutboxRepository } from "../../core/storage/outbox.ts";
import { TIDY_BATCH, TIDY_MINUTE, TIDY_PREDICATE, TIDY_RANGE } from "../../core/storage/tidy-intent.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { classifyHostError } from "./dto-mapping.ts";

type BB = TransportsContext["bb"];
type Thread = Awaited<ReturnType<BB["sdk"]["threads"]["get"]>>;

export async function tidyThread(bb: BB, threadId: string, signal: AbortSignal): Promise<Thread | null> {
  try {
    return await bb.sdk.threads.get({ threadId, signal });
  } catch (error) {
    if (classifyHostError(error, { mutating: false, op: "thread" }).reason === "thread_not_found") return null;
    throw error;
  }
}

const Payload = z.object({ threadId: z.string().min(1), campaignId: z.string().min(1) });
const State = z.object({ id: z.string(), archivedAt: z.number().nullable(), deletedAt: z.number().nullable() });

async function readArchiveState(bb: BB, payload: string): Promise<string | undefined> {
  const { threadId } = Payload.parse(JSON.parse(payload));
  const result = await tidyThread(bb, threadId, AbortSignal.timeout(5_000));
  if (result === null) return "cleanup_thread_gone";
  const state = State.parse(result);
  if (state.id !== threadId) return undefined;
  if (state.deletedAt !== null) return "cleanup_thread_gone";
  return state.archivedAt !== null ? "cleanup_thread_archived" : "cleanup_thread_open";
}

/** И открытый, и архивный тред закрывают неизвестное намерение. Отказ чтения откладывает только чтение. */
export async function reconcileTidy(bb: BB, uow: TransportsContext["storage"]["uow"], now: () => number): Promise<void> {
  const rows = uow.read((reader) => reader.all<{ id: string; payload: string }>(
    `SELECT id, payload_json AS payload FROM outbox WHERE state = 'unknown' AND next_at <= ? AND ${TIDY_PREDICATE}
     ORDER BY next_at, id LIMIT ?`, [now(), ...TIDY_RANGE, TIDY_BATCH],
  ));
  const outbox = createOutboxRepository(uow);
  await Promise.all(rows.map(async ({ id, payload }) => {
    const reconciliation = await readArchiveState(bb, payload).catch(() => undefined);
    const at = now();
    const saved = reconciliation === undefined
      ? uow.run((tx) => tx.run("UPDATE outbox SET next_at = ? WHERE id = ? AND state = 'unknown'", [at + TIDY_MINUTE, id]))
      : outbox.markDone(id, { now: at, reconciliation });
    if (!saved.ok) throw new Error(saved.error.code);
  }));
}
