import { z } from "zod";
import { intakePipelineMessage } from "../../core/planning/intake/intake.ts";
import {
  changeCursors, changeRoot, cursorFor, intakeBindings, rememberChangeRoot, writeChangeCursor, type ChangeCursor,
} from "../../core/storage/pipeline-change-cursor.ts";
import { insertPipelineChange } from "../../core/storage/pipeline-changes.ts";
import { appendEvent } from "../../core/storage/journal.ts";
import { touchRun } from "../../core/storage/pipeline-seq.ts";
import { OWNER_ID } from "./owner-subject.ts";
import type { Tx, UnitOfWork } from "../../core/storage/unit-of-work.ts";

const REQUEST = "client/turn/requested";
const PAGE = 100;
const HOST_MS = 15_000;
const RETIRE_MS = 600_000;
const Position = z.object({ threadId: z.string(), seq: z.int().positive(), createdAt: z.int().nonnegative(), type: z.string(), data: z.unknown() });
type Position = z.output<typeof Position>;
const Part = z.object({ type: z.literal("text"), text: z.string(), visibility: z.literal("agent-only").optional() });
const Message = z.object({
  source: z.literal("tell"), initiator: z.literal("user"), requestId: z.string().min(1), retryOfRequestId: z.string().min(1).optional(),
  senderThreadId: z.null(), senderUserId: z.nullish(z.never()), originPluginId: z.nullish(z.never()), systemMessageKind: z.nullish(z.never()), systemMessageSubject: z.nullish(z.never()),
  input: z.array(z.unknown()),
});

interface Deps {
  readonly uow: UnitOfWork;
  readonly nodeId: string;
  readonly now: () => number;
  readonly signal: AbortSignal;
  readonly retryLater?: (runId: string, ms: number) => void;
  readonly changed?: (runId: string) => void;
  readonly list: (args: {
    threadId: string; types: [typeof REQUEST]; afterSeq?: number; beforeSeq?: number; order: "asc" | "desc"; limit: number; signal: AbortSignal;
  }) => Promise<readonly unknown[]>;
}

function content(parts: readonly unknown[]): string {
  return parts.flatMap((part) => {
    const value = Part.safeParse(part).data;
    return value !== undefined && value.visibility === undefined ? [value.text] : [];
  }).join("\n");
}

function receive(tx: Tx, deps: Deps, runId: string, row: Position, now: number): boolean {
  const message = Message.safeParse(row.data).data;
  if (row.type !== REQUEST || message === undefined) return false;
  const { requestId, retryOfRequestId } = message;
  const { threadId, seq, createdAt: sourceTs } = row;
  if (changeRoot(tx, runId, threadId, requestId) !== undefined) return false;
  if (retryOfRequestId !== undefined) {
    const root = changeRoot(tx, runId, threadId, retryOfRequestId);
    if (root !== undefined) rememberChangeRoot(tx, runId, threadId, requestId, root, now);
    return false;
  }
  const decision = intakePipelineMessage({
    initiator: "user", origin: null, originPluginId: null, senderThreadId: null, nodeId: deps.nodeId,
    threadId, messageId: requestId, createdAt: sourceTs, text: content(message.input),
  }, tx, runId);
  if (!decision.register) return false;
  const { commandId, text } = decision.draft;
  const source = { kind: "thread" as const, nodeId: deps.nodeId, threadId, seq, requestId };
  const change = insertPipelineChange(tx, { runId, commandId, text, sourceTs, source, actor: OWNER_ID, now });
  rememberChangeRoot(tx, runId, threadId, requestId, requestId, now);
  if (change === undefined) return false;
  appendEvent(tx, {
    id: change.id, originNodeId: deps.nodeId, sourceTs, receivedTs: now, confidence: "observed",
    actor: { kind: "user", id: OWNER_ID }, action: "change.received", correlationId: commandId, result: "ok",
    entityRefs: [{ type: "change_request", id: change.id, rev: change.rev }],
    payload: { run_id: runId, kind: change.kind, state: change.state },
  });
  return true;
}

function receivePage(tx: Tx, deps: Deps, runId: string, cursor: ChangeCursor, rows: Position[], now: number) {
  let last = cursor.afterSeq ?? 0;
  let changed = false;
  for (const row of rows) {
    if (row.threadId !== cursor.threadId || row.seq <= last) continue;
    last = row.seq;
    if (cursor.through !== null && row.createdAt > cursor.through) continue;
    if (receive(tx, deps, runId, row, now)) changed = true;
  }
  return { last, changed };
}

const retiredDuringRead = (started: ChangeCursor, current: ChangeCursor) =>
  current.through !== null && current.through !== started.through;

function applyPage(tx: Tx, deps: Deps, runId: string, cursor: ChangeCursor, rows: Position[]) {
  const current = cursorFor(tx, runId, cursor.threadId);
  if (!current || current.afterSeq !== cursor.afterSeq) return { more: false, changed: false };
  const now = deps.now();
  const { last, changed } = receivePage(tx, deps, runId, current, rows, now);
  const full = rows.length === PAGE;
  if (full && last === current.afterSeq) throw new Error("Курсор чтения сообщений не продвинулся.");
  const more = full || retiredDuringRead(cursor, current);
  writeChangeCursor(tx, runId, { ...current, afterSeq: last, failed: false, failures: 0, retryAt: 0 }, now, current.through !== null && !more);
  if (changed) touchRun(tx, runId);
  return { more, changed: changed || current.failed };
}

function initialCursor(deps: Deps, runId: string, threadId: string): ChangeCursor | undefined {
  const prior = deps.uow.read((reader) => cursorFor(reader, runId, threadId));
  if (!prior || prior.afterSeq !== null || prior.since !== undefined) return prior;
  const now = deps.now();
  const first = { ...prior, since: prior.through ?? now };
  const saved = deps.uow.run((tx) => writeChangeCursor(tx, runId, first, now));
  if (!saved.ok) throw new Error(saved.error.code);
  return first;
}

function listPage(deps: Deps, cursor: ChangeCursor, options: { afterSeq?: number; beforeSeq?: number; order: "asc" | "desc"; limit: number }) {
  const budget = cursor.through === null ? HOST_MS : Math.min(HOST_MS, cursor.through + RETIRE_MS - deps.now());
  if (budget <= 0) throw new Error("Срок чтения прежнего главного треда истёк.");
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(budget)]);
  return deps.list({ ...options, threadId: cursor.threadId, types: [REQUEST], signal }).then((rows) => z.array(Position).parse(rows));
}

/** Позиция первого чтения закреплена до обращения к BB. После сбоя ищем её среди событий по времени. */
async function baseline(deps: Deps, cursor: ChangeCursor) {
  const page = await listPage(deps, cursor, { order: "desc", limit: 1 });
  const latest = page[0];
  if (!latest || latest.createdAt <= cursor.since!) return { afterSeq: latest?.seq ?? 0, catchUp: false };
  let beforeSeq = latest.seq;
  while (!deps.signal.aborted) {
    const rows = await listPage(deps, cursor, { beforeSeq, order: "desc", limit: PAGE });
    const old = rows.find((row) => row.createdAt <= cursor.since!);
    if (old || rows.length < PAGE) return { afterSeq: old?.seq ?? 0, catchUp: true };
    const next = rows.at(-1)!.seq;
    if (next >= beforeSeq) throw new Error("Граница чтения сообщений не продвинулась.");
    beforeSeq = next;
  }
  throw deps.signal.reason;
}

async function startFromBaseline(deps: Deps, runId: string, cursor: ChangeCursor): Promise<boolean> {
  const { afterSeq, catchUp } = await baseline(deps, cursor);
  deps.signal.throwIfAborted();
  const saved = deps.uow.run((tx) => {
    const current = cursorFor(tx, runId, cursor.threadId);
    if (!current || current.afterSeq !== null) return false;
    const more = catchUp || retiredDuringRead(cursor, current);
    writeChangeCursor(tx, runId, { ...current, afterSeq, failed: false, failures: 0, retryAt: 0 }, deps.now(), current.through !== null && !more);
    return more;
  });
  if (!saved.ok) throw new Error(saved.error.code);
  if (cursor.failed) deps.changed?.(runId);
  return saved.value;
}

async function readPage(deps: Deps, runId: string, cursor: ChangeCursor, afterSeq: number): Promise<boolean> {
  const page = await listPage(deps, cursor, { afterSeq, order: "asc", limit: PAGE });
  deps.signal.throwIfAborted();
  const saved = deps.uow.run((tx) => applyPage(tx, deps, runId, cursor, page));
  if (!saved.ok) throw new Error(saved.error.code);
  if (saved.value.changed) deps.changed?.(runId);
  return saved.value.more;
}

async function readThread(deps: Deps, runId: string, threadId: string): Promise<boolean> {
  while (!deps.signal.aborted) {
    const cursor = initialCursor(deps, runId, threadId);
    if (!cursor) return true;
    try {
      const more = cursor.afterSeq === null ? await startFromBaseline(deps, runId, cursor) : await readPage(deps, runId, cursor, cursor.afterSeq);
      if (!more) return true;
    } catch {
      if (!deps.signal.aborted) noteFailure(deps, runId, cursor);
      return false;
    }
  }
  return false;
}

function noteFailure(deps: Deps, runId: string, cursor: ChangeCursor): void {
  const saved = deps.uow.run((tx) => {
    const current = cursorFor(tx, runId, cursor.threadId);
    if (!current || current.afterSeq !== cursor.afterSeq || current.retryAt !== cursor.retryAt) return false;
    const failures = Math.min(5, (current.failures ?? 0) + 1);
    const now = deps.now();
    const retryAt = now + Math.min(60_000, 5_000 * 2 ** (failures - 1));
    writeChangeCursor(tx, runId, { ...current, failed: true, failures, retryAt }, now);
    return !current.failed;
  });
  if (saved.ok && saved.value) deps.changed?.(runId);
}

function expired(deps: Deps, runId: string, cursor: ChangeCursor, through: number): boolean {
  if (deps.now() - through < RETIRE_MS) return false;
  const updated = deps.uow.run((tx) => {
    writeChangeCursor(tx, runId, { ...cursor, abandoned: true, failed: true }, deps.now());
  });
  if (updated.ok) deps.changed?.(runId);
  return updated.ok;
}

function deferCursor(deps: Deps, runId: string, cursor: ChangeCursor | undefined): void {
  if (deps.signal.aborted || cursor?.retryAt === undefined) return;
  const cutoff = cursor.through === null ? Infinity : cursor.through + RETIRE_MS;
  deps.retryLater?.(runId, Math.max(0, Math.min(cursor.retryAt, cutoff) - deps.now()));
}

async function readCampaign(deps: Deps, runId: string): Promise<void> {
  for (const cursor of deps.uow.read((reader) => changeCursors(reader, runId))) {
    if (deps.signal.aborted) return;
    if (cursor.through !== null && expired(deps, runId, cursor, cursor.through)) continue;
    if ((cursor.retryAt ?? 0) > deps.now()) return deferCursor(deps, runId, cursor);
    if (await readThread(deps, runId, cursor.threadId)) continue;
    deferCursor(deps, runId, deps.uow.read(reader => cursorFor(reader, runId, cursor.threadId)));
    return;
  }
}

/** Читаем только заявки, которым назначено восстановление или пришло событие главного треда. */
export function startChangeIntake(deps: Deps): (runId?: string) => Promise<void> {
  const pending = new Set<string>();
  let running: Promise<void> | undefined;
  async function pass(): Promise<void> {
    for (const runId of pending) {
      pending.delete(runId);
      await readCampaign(deps, runId);
    }
  }
  return (runId) => {
    if (runId !== undefined) pending.add(runId);
    else for (const binding of deps.uow.read(intakeBindings)) pending.add(binding.campaign_id);
    running ??= pass().finally(() => { running = undefined; });
    return running;
  };
}
