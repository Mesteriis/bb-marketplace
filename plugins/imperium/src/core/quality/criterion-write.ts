// P7-05b. Команда удостоверяет автора, полномочия, Decision и полноту локального журнала.
// Единственный источник удалённых версий — события удаления в той же БД.
import { z } from "zod";
import { appendEvent, type EventInput } from "../storage/journal.ts";
import { storageFail, type StorageResult } from "../storage/sql-port.ts";
import { InvalidArgument, type Tx, type UnitOfWork } from "../storage/unit-of-work.ts";
import { applyCriterionChange, type ChangeContext, type CriteriaChangeResult, type Criterion, type CriterionChange } from "./criteria.ts";
import { dataObject, qfail, type QResult } from "./evidence.ts";
import { cleanerOf } from "../storage/sanitizer.ts";

export interface CriterionWrite extends Omit<ChangeContext, "retired"> {
  readonly task_id: string;
  readonly change: CriterionChange;
  readonly event: Pick<EventInput, "id" | "originNodeId" | "sourceTs" | "receivedTs" | "correlationId">;
}

type Outcome = QResult<CriteriaChangeResult> | StorageResult<CriteriaChangeResult>;
type Row = Omit<Criterion, "mandatory"> & { mandatory: number; rev: number };

const entry = z.object({
  task_id: z.string().refine(s => s.trim() !== ""), id: z.string().refine(s => s.trim() !== ""), version: z.number().int().positive(),
  decision_id: z.string().refine(s => s.trim() !== "").nullable(),
  obligation_kind: z.enum(["М", "К", "С", "Р"]).optional(),
});

type Entry = z.infer<typeof entry>;
type LastEvent = { action: string; data: Entry };

function consistent(previous: LastEvent | undefined, action: string, data: Entry): boolean {
  if (action === "criterion.remove" && !data.decision_id) return false;
  if (!previous) return action !== "criterion.add" || data.version === 1;
  if ((previous.action === "criterion.remove") !== (action === "criterion.add")) return false;
  return action === "criterion.remove" ? data.version === previous.data.version : data.version === previous.data.version + 1;
}

const eventTask = entry.pick({ task_id: true });

function history(tx: Tx, task: string) {
  const retired: Entry[] = [];
  const latest = new Map<string, LastEvent>();
  const rows = tx.all<{ action: string; payload_json: string }>(
    "SELECT action,payload_json FROM event WHERE action IN ('criterion.add','criterion.edit','criterion.remove') AND result='ok' ORDER BY rowid",
  );
  for (const { action, payload_json } of rows) {
    let payload: unknown;
    try { payload = JSON.parse(payload_json); }
    catch { return undefined; }
    const owner = eventTask.safeParse(payload);
    if (!owner.success) return undefined;
    if (owner.data.task_id !== task) continue;
    const result = entry.safeParse(payload);
    if (!result.success) return undefined;
    const data = result.data;
    if (!consistent(latest.get(data.id), action, data)) return undefined;
    latest.set(data.id, { action, data });
    if (action === "criterion.remove") retired.push(data);
  }
  return { retired, latest };
}

function persist(tx: Tx, input: CriterionWrite, c: Criterion, rev: number): void {
  const now = input.event.receivedTs;
  if (input.change.op === "add") {
    const inserted = tx.run(
      "INSERT INTO criterion(id,task_id,text,version,mandatory,changed_by,created_at,updated_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)",
      [c.id, c.task_id, c.text, c.version, Number(c.mandatory), c.changed_by, now, now, input.actor.id],
    );
    if (inserted.changes !== 1) throw new InvalidArgument("Критерий не записан.", "conflict");
  } else if (input.change.op === "edit") {
    tx.updateByRev({ table: "criterion", key: { column: "id", value: c.id }, rev,
      set: { text: c.text, version: c.version, mandatory: Number(c.mandatory), changed_by: c.changed_by, updated_at: now } });
  } else {
    const removed = tx.run("DELETE FROM criterion WHERE task_id=? AND id=? AND version=? AND rev=?", [c.task_id, c.id, c.version, rev]);
    if (removed.changes !== 1) throw new InvalidArgument("Критерий уже изменён.", "conflict");
  }
}

function journal(tx: Tx, input: CriterionWrite, c: Criterion) {
  const { id, originNodeId, sourceTs, receivedTs, correlationId } = input.event;
  appendEvent(tx, {
    id, originNodeId, sourceTs, receivedTs, correlationId, confidence: "observed",
    actor: { kind: "identity", id: input.actor.id }, action: "criterion." + input.change.op, result: "ok",
    entityRefs: [{ type: "criterion", id: c.id, rev: c.version }],
    payload: { ...c, decision_id: input.decision?.id ?? null },
  });
}

const unavailable = () => qfail("snapshot_unavailable", "Нет согласованного снимка критериев задачи.");

function lockedSnapshot(tx: Tx, task: string) {
  // BEGIN у порта отложенный. Оператор записи берёт блокировку даже при пустой таблице.
  tx.run("UPDATE criterion SET rev=rev WHERE 0");
  const rows = tx.all<Row>("SELECT id,task_id,text,version,mandatory,changed_by,rev FROM criterion WHERE task_id=?", [task]);
  const snapshot = history(tx, task);
  if (!snapshot) return undefined;
  const { retired, latest } = snapshot;
  const active = new Map(rows.map(row => [row.id, row.version]));
  for (const [id, event] of latest) {
    const expected = event.action === "criterion.remove" ? undefined : event.data.version;
    if (active.get(id) !== expected) return undefined;
  }
  const list = rows.map(({ rev, mandatory, ...rest }) => {
    const kind = latest.get(rest.id)?.data.obligation_kind;
    return { ...rest, mandatory: mandatory === 1, ...(kind ? { obligation_kind: kind } : {}) };
  });
  return { rows, retired, list };
}

/** Текст критерия перед записью (P7-08b): класс «текст». Остальное в изменении не трогается — его проверяет ядро критериев. */
function withCleanText(tx: Tx, change: CriterionChange): CriterionChange {
  const clean = cleanerOf(tx);
  if (clean === undefined) return change;
  if (change?.op === "add" && typeof change.criterion?.text === "string") return { ...change, criterion: { ...change.criterion, text: clean.text(change.criterion.text) } };
  return change?.op === "edit" && typeof change.text === "string" ? { ...change, text: clean.text(change.text) } : change;
}

function writeLocked(tx: Tx, input: CriterionWrite): Outcome {
  const snapshot = lockedSnapshot(tx, input.task_id);
  if (!snapshot) return unavailable();
  const { rows, retired, list } = snapshot;
  const change = withCleanText(tx, input.change);
  const result = applyCriterionChange(list, change, { ...input, retired });
  if (change?.op === "add" && rows.some(r => r.id === change.criterion?.id)) {
    return storageFail("conflict", "Критерий уже создан.");
  }
  if (!result.ok) return result;
  const id = change.op === "add" ? change.criterion.id : change.id;
  const criterion = result.value.removed?.criterion ?? result.value.criteria.find(c => c.id === id);
  if (!criterion || criterion.task_id !== input.task_id) return unavailable();
  persist(tx, input, criterion, rows.find(r => r.id === id)?.rev ?? 0);
  journal(tx, input, criterion);
  return result;
}

const envelope = z.object({
  task_id: entry.shape.task_id,
  decision: z.object({
    id: entry.shape.id, action: z.enum(["remove", "weaken"]),
    criterion_id: entry.shape.id, criterion_version: entry.shape.version,
  }).optional(),
  event: z.object({
    id: entry.shape.id, originNodeId: entry.shape.id, correlationId: entry.shape.id,
    sourceTs: z.number().int().nonnegative(), receivedTs: z.number().int().nonnegative(),
  }),
});

const acceptable = (input: CriterionWrite): boolean => dataObject(input) && envelope.safeParse(input).success;

/**
 * Та же запись внутри транзакции вызывающего (P7-14): строка критерия и событие фиксируются либо откатываются вместе с ней.
 * Второго места записи критерия нет.
 */
export function writeCriterionChangeTx(tx: Tx, input: CriterionWrite): Outcome {
  return acceptable(input) ? writeLocked(tx, input) : unavailable();
}

export function writeCriterionChange(unit: UnitOfWork, input: CriterionWrite): Outcome {
  if (!acceptable(input)) return unavailable();
  let run: UnitOfWork["run"];
  try { run = unit.run.bind(unit); }
  catch { return unavailable(); }
  const result = run(tx => writeLocked(tx, input));
  return result.ok ? result.value : result;
}
