// Хранение пакетов контекста в context_bundle и context_bundle_entry (P7-01b; T1131 пп. 3–4, D460).
// Три функции над транзакцией вызывающего: запись, чтение, устаревание. Отказ — значение результата; ошибки SQL и
// конфликт ревизии не перехватываются (их обрабатывает единица работы). Запись и событие — в одной функции (правило А).
import { appendEvent, type EventActor, type EventInput } from "../../storage/journal.ts";
import type { SqlReader, SqlValue } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { Bundle, BundleItem } from "./build.ts";
import { CATEGORIES, validateItem } from "./items.ts";
import { computeManifestHash } from "./manifest-hash.ts";
import { markStale, type ContractChange } from "./stale.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";

export type StoreError = "bundle_not_found" | "task_not_found" | "scope_mismatch" | "empty_bundle" | "manifest_mismatch";

export type StoreResult<T> = { ok: true; value: T } | { ok: false; error: StoreError };

export interface StoredBundle {
  id: string;
  rev: number;
  assignmentId: string | null;
  bundle: Bundle;
}

/** Доверенные поля события от вызывающего. */
export interface EventStamp {
  actor: EventActor;
  originNodeId: string;
  sourceTs: number;
  receivedTs: number;
  correlationId: string;
  newEventId: () => string;
}

export interface WriteDeps {
  newId: () => string;
  event: EventStamp;
}

// Колонка строки пункта ↔ поле пункта. Всё, что входит в manifest_hash, хранится.
const ITEM_COLUMNS = [
  ["source_id", "id"], ["kind", "kind"], ["category", "category"], ["source_uri", "sourceUri"], ["version", "version"],
  ["commit", "commit"], ["hash", "hash"], ["revision", "revision"], ["scope", "scope"], ["author", "author"],
  ["access", "access"], ["size_bytes", "sizeBytes"], ["knowledge_status", "knowledgeStatus"], ["summarizes", "summarizes"],
  ["included", "included"],
] as const;

type Row = Record<string, SqlValue>;

interface HeadRow {
  task_id: string;
  assignment_id: string | null;
  contract_rev_id: string | null;
  manifest_hash: string | null;
  size_bytes: number | null;
  state: Bundle["state"];
  rev: number;
}

interface TaskRow {
  project_id: string;
  rev: number;
}

const refuse = <T>(error: StoreError): StoreResult<T> => ({ ok: false, error });

const readTask = (reader: SqlReader, id: string): TaskRow | undefined =>
  reader.get<TaskRow>("SELECT project_id, rev FROM task WHERE id = ?", [id]);

const assignedElsewhere = (reader: SqlReader, assignmentId: string | null, taskId: string): boolean =>
  assignmentId !== null &&
  reader.get<{ task_id: string }>("SELECT task_id FROM assignment WHERE id = ?", [assignmentId])?.task_id !== taskId;

// Одиночный суррогат база заменяет на U+FFFD: такой пункт записался бы, а прочитаться уже не смог.
const storable = (value: unknown): boolean => typeof value !== "string" || !/\p{Surrogate}/u.test(value);

const passesItemCheck = ({ included: _included, ...item }: BundleItem): boolean =>
  validateItem(item).ok && Object.values(item).every(storable);

const inlineSum = (items: readonly BundleItem[]): number =>
  items.reduce((sum, item) => sum + (item.included === "inline" ? item.sizeBytes : 0), 0);

/** Три сверки пакета: пункты проходят проверку P7-01, хэш и inline-размер равны шапке. */
const manifestHolds = (items: readonly BundleItem[], manifestHash: string | null, inlineBytes: number | null): boolean =>
  items.every(passesItemCheck) && computeManifestHash(items) === manifestHash && inlineSum(items) === inlineBytes;

const itemValues = (item: BundleItem): SqlValue[] => ITEM_COLUMNS.map(([, field]) => item[field] ?? null);

const rowItem = (row: Row): BundleItem =>
  Object.fromEntries(
    ITEM_COLUMNS.filter(([column]) => row[column] !== null).map(([column, field]) => [field, row[column]]),
  ) as unknown as BundleItem;

const ENTRY_COLUMNS = ["id", "bundle_id", ...ITEM_COLUMNS.map(([column]) => `"${column}"`), "created_at", "updated_at", "created_by"];
const ENTRY_MARKS = ENTRY_COLUMNS.map(() => "?").join(", ");

function eventOf(action: string, stored: StoredBundle, taskRev: number, stamp: EventStamp): EventInput {
  const { actor, originNodeId, sourceTs, receivedTs, correlationId } = stamp;
  return {
    id: stamp.newEventId(), actor, originNodeId, sourceTs, receivedTs, correlationId, confidence: "observed", action, result: "ok",
    entityRefs: [{ type: "task", id: stored.bundle.taskId, rev: taskRev }, { type: "context_bundle", id: stored.id, rev: stored.rev }],
  };
}

export function writeBundle(
  tx: Tx,
  input: { bundle: Bundle; assignmentId: string | null },
  deps: WriteDeps,
): StoreResult<StoredBundle> {
  const { bundle, assignmentId } = input;
  if (bundle.items.length === 0) return refuse("empty_bundle");
  const task = readTask(tx, bundle.taskId);
  if (!task) return refuse("task_not_found");
  if (task.project_id !== bundle.projectId || assignedElsewhere(tx, assignmentId, bundle.taskId)) return refuse("scope_mismatch");
  if (!bundle.contractRevId || !manifestHolds(bundle.items, bundle.manifestHash, bundle.inlineBytes)) {
    return refuse("manifest_mismatch");
  }
  // Манифест пакета считается по пунктам: они не переписываются, а отклоняются (P7-08b).
  cleanerOf(tx)?.guard(bundle.items);
  const stored: StoredBundle = { id: deps.newId(), rev: 1, assignmentId, bundle };
  const audit = [deps.event.receivedTs, deps.event.receivedTs, deps.event.actor.id];
  tx.run(
    "INSERT INTO context_bundle (id, task_id, assignment_id, contract_rev_id, manifest_hash, size_bytes, state, rev, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [stored.id, bundle.taskId, assignmentId, bundle.contractRevId, bundle.manifestHash, bundle.inlineBytes, bundle.state, stored.rev, ...audit],
  );
  for (const item of bundle.items) {
    tx.run(`INSERT INTO context_bundle_entry (${ENTRY_COLUMNS.join(", ")}) VALUES (${ENTRY_MARKS})`, [
      deps.newId(), stored.id, ...itemValues(item), ...audit,
    ]);
  }
  appendEvent(tx, eventOf("context_bundle.created", stored, task.rev, deps.event));
  return { ok: true, value: stored };
}

// Порядок сборки: категория по CATEGORIES, затем id сравнением строк JS; порядок строк в базе не важен.
const byPlacement = (a: BundleItem, b: BundleItem): number =>
  CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function readBundle(reader: SqlReader, id: string): StoreResult<StoredBundle> {
  const head = reader.get<HeadRow>(
    "SELECT task_id, assignment_id, contract_rev_id, manifest_hash, size_bytes, state, rev FROM context_bundle WHERE id = ?",
    [id],
  );
  if (!head) return refuse("bundle_not_found");
  const task = readTask(reader, head.task_id);
  if (!task) return refuse("task_not_found");
  const items = reader.all<Row>("SELECT * FROM context_bundle_entry WHERE bundle_id = ?", [id]).map(rowItem);
  const { contract_rev_id: contractRevId, manifest_hash: manifestHash, size_bytes: inlineBytes } = head;
  if (items.length === 0 || !contractRevId || !manifestHolds(items, manifestHash, inlineBytes)) return refuse("manifest_mismatch");
  const bundle: Bundle = {
    projectId: task.project_id,
    taskId: head.task_id,
    contractRevId,
    state: head.state,
    manifestHash: manifestHash as string,
    inlineBytes: inlineBytes as number,
    items: items.sort(byPlacement),
    excluded: [],
  };
  return { ok: true, value: { id, rev: head.rev, assignmentId: head.assignment_id, bundle } };
}

export function staleBundles(
  tx: Tx,
  input: { wrappers: readonly StoredBundle[]; change: ContractChange },
  stamp: EventStamp,
): StoreResult<{ wrappers: StoredBundle[]; staleTaskIds: string[] }> {
  const marked = markStale(input.wrappers.map((w) => w.bundle), input.change);
  const moves = input.wrappers.map((wrapper, at) => {
    const bundle = marked.bundles[at] as Bundle;
    const moving = wrapper.bundle.state === "current" && bundle.state === "stale";
    return { next: { ...wrapper, bundle, rev: moving ? wrapper.rev + 1 : wrapper.rev }, expected: wrapper.rev, moving };
  });
  // Задачи всех переводимых обёрток проверяются до первой записи: отказ значением не откатывает уже сделанное.
  const planned = moves.filter((move) => move.moving).map((move) => ({ ...move, task: readTask(tx, move.next.bundle.taskId) }));
  if (planned.some((move) => !move.task)) return refuse("task_not_found");
  for (const { next, expected, task } of planned) {
    tx.updateByRev({
      table: "context_bundle",
      key: { column: "id", value: next.id },
      rev: expected,
      set: { state: "stale", updated_at: stamp.receivedTs },
    });
    appendEvent(tx, eventOf("context_bundle.stale", next, (task as TaskRow).rev, stamp));
  }
  return { ok: true, value: { wrappers: moves.map((move) => move.next), staleTaskIds: marked.staleTaskIds } };
}

/** Выбор пакетов ограничен карточками текущей заявки, перечисленными в проверенном предложении. */
export function staleChangeBundles(tx: Tx, input: { runId: string; bundleIds: readonly string[]; after: string }, stamp: EventStamp): boolean {
  const bundles = tx.all<{ id: string }>(`SELECT b.id FROM context_bundle b JOIN task t ON t.id = b.task_id
    WHERE t.campaign_id = ? AND b.state = 'current' AND b.id IN (SELECT value FROM json_each(?))`, [input.runId, JSON.stringify(input.bundleIds)]);
  const wrappers: StoredBundle[] = [];
  for (const { id } of bundles) {
    const row = readBundle(tx, id);
    if (!row.ok) return false;
    wrappers.push(row.value);
  }
  return staleBundles(tx, { wrappers, change: { contractId: input.runId,
    replacedRevIds: [...new Set(wrappers.map(row => row.bundle.contractRevId))], toRevId: input.after } }, stamp).ok;
}
