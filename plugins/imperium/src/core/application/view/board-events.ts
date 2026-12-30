// P4-04b, D998: последнее событие карточки и порча ссылок событий. Только чтение.
// Читаемая ссылка — непустые строки `type` и `id`, как `RefSchema` журнала. Событие, из которого не читается ни одна,
// посчитано порченым; чьё оно, доказывает только запись той же команды (`command_log`). Субъекту, видящему не все проекты,
// называются лишь события его задач; видящему все — и те, чью принадлежность установить нельзя.
import { visibleJournalEvent } from "../../storage/journal-visibility.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { listedIds } from "./board-access.ts";

/** Действия, которые карточка называет последним событием (P4-04). */
const CARD_EVENTS = ["task.create", "task.update", "task.transition", "task.assign", "task.pause", "task.resume", "task.cancel", "task.archive"];
const CARD_ACTIONS = `e.action IN ${listedIds}`;

export interface LastEvent {
  readonly action: string;
  readonly at: number;
}

export interface BoardEvents {
  /** Последнее читаемое событие задачи; `null` — его нет либо после него есть порченое, которое может быть её. */
  readonly lastOf: (taskId: string) => LastEvent | null;
  /** Порченых событий, которые субъекту можно назвать числом. */
  readonly damaged: number;
}

/** Поле ссылки; не объект — `NULL`, а не ошибка разбора. */
const refField = (name: string): string => `CASE WHEN ref.type = 'object' THEN json_extract(ref.value, '$.${name}') END`;
const filled = (name: string): string =>
  `CASE WHEN ref.type = 'object' THEN json_type(ref.value, '$.${name}') IS 'text' AND json_extract(ref.value, '$.${name}') <> '' ELSE 0 END`;

interface Found extends LastEvent {
  readonly taskId: string;
  readonly seq: number;
}

/** По задаче — событие с наибольшим `seq`: при `max()` SQLite берёт остальные колонки из той же строки. */
function latest(reader: SqlReader, ids: string): ReadonlyMap<string, Found> {
  const rows = reader.all<Found>(
    `SELECT ${refField("id")} AS taskId, e.action AS action, e.source_ts AS at, max(e.seq) AS seq
     FROM event e, json_each(CASE WHEN json_valid(e.entity_refs_json) THEN e.entity_refs_json ELSE '[]' END) ref
     WHERE ${visibleJournalEvent("e")} AND ${CARD_ACTIONS} AND ${refField("type")} = 'task' AND ${refField("id")} IN ${listedIds}
     GROUP BY taskId`, [JSON.stringify(CARD_EVENTS), ids],
  );
  return new Map(rows.map((row) => [row.taskId, row]));
}

interface Damaged {
  readonly seq: number;
  /** JSON-массив задач, названных записью команды этого события; пустой — принадлежность неизвестна. */
  readonly tasks: string;
}

/** Пустые ссылки и `NULL` порчей не являются — как у журнала (P4-13). */
const damagedRows = (reader: SqlReader): Damaged[] => reader.all<Damaged>(
  `SELECT e.seq AS seq, (
     SELECT json_group_array(json_extract(ref.value, '$.id'))
     FROM command_log c, json_each(CASE WHEN json_valid(c.outcome_json) THEN c.outcome_json ELSE '{}' END, '$.result.entity_refs') ref
     WHERE c.command_id = e.command_id AND ${refField("type")} = 'task' AND ${filled("id")}
   ) AS tasks
   FROM event e WHERE ${visibleJournalEvent("e")} AND ${CARD_ACTIONS} AND e.entity_refs_json IS NOT NULL
     AND CASE WHEN NOT json_valid(e.entity_refs_json) THEN 1 WHEN json_type(e.entity_refs_json) <> 'array' THEN 1
       ELSE json_array_length(e.entity_refs_json) > 0
         AND NOT EXISTS (SELECT 1 FROM json_each(e.entity_refs_json) ref WHERE ${filled("type")} AND ${filled("id")}) END`,
  [JSON.stringify(CARD_EVENTS)],
);

/** Кому какое порченое событие назвать и после какого места журнала `lastEvent` задачи не свежий. */
function damageFor(rows: readonly Damaged[], visible: ReadonlySet<string>, seesAll: boolean) {
  const after = new Map<string, number>();
  let unknown = 0;
  let damaged = 0;
  for (const { seq, tasks } of rows) {
    const named = JSON.parse(tasks) as string[];
    const own = named.filter((id) => visible.has(id));
    for (const id of own) after.set(id, Math.max(seq, after.get(id) ?? 0));
    if (seesAll && named.length === 0) unknown = Math.max(seq, unknown);
    if (own.length > 0 || (seesAll && named.length === 0)) damaged += 1;
  }
  return { damaged, staleBefore: (taskId: string): number => Math.max(unknown, after.get(taskId) ?? 0) };
}

export interface EventScope {
  /** Задачи, чьи строки идут в ответ, — JSON-массивом. */
  readonly shown: string;
  /** Все видимые субъекту задачи: по ним доказывается, что порченое событие своё. */
  readonly visible: ReadonlySet<string>;
  readonly seesAll: boolean;
}

export function readBoardEvents(reader: SqlReader, { shown, visible, seesAll }: EventScope): BoardEvents {
  const found = latest(reader, shown);
  const { damaged, staleBefore } = damageFor(damagedRows(reader), visible, seesAll);
  return {
    damaged,
    lastOf: (taskId) => {
      const last = found.get(taskId);
      return last === undefined || last.seq < staleBefore(taskId) ? null : { action: last.action, at: last.at };
    },
  };
}
