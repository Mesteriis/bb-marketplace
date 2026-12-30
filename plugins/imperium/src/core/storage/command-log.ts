// Журнал команд (C-EVT-1, ADR-0003 §1 шаги 1 и 6): дедупликация по `command_id` (R08, A09).
// Порядок в единице работы: `findCommand`/`recordCommand` — первый и последний шаги; повторная команда не исполняется.
import { canonicalJson, CanonicalJsonError } from "./hash-chain.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import { InvalidArgument, type Tx } from "./unit-of-work.ts";

export interface CommandActor {
  readonly kind: string;
  readonly id: string;
  readonly [extra: string]: unknown;
}

/** Часть конверта команды (C-CMD-1), нужная журналу: полный конверт принадлежит application. */
export interface CommandEnvelope {
  readonly commandId: string;
  readonly name: string;
  readonly actor: CommandActor;
  readonly expectedRev?: number | undefined;
  /** Время выдачи команды, мс UTC; становится `created_at`. */
  readonly issuedAt: number;
}

export interface CommandRecord {
  readonly commandId: string;
  readonly name: string;
  readonly actor: CommandActor;
  readonly expectedRev?: number;
  readonly outcome: unknown;
}

export interface RecordedCommand {
  /** `true` — запись создана этим вызовом; `false` — команда уже была, возвращён прежний исход, новый отброшен. */
  readonly recorded: boolean;
  readonly outcome: unknown;
}

interface Row {
  command_id: string;
  name: string;
  actor_json: string | null;
  expected_rev: number | null;
  outcome_json: string | null;
}

const toRecord = (row: Row): CommandRecord => ({
  commandId: row.command_id,
  name: row.name,
  actor: (row.actor_json === null ? { kind: "", id: "" } : JSON.parse(row.actor_json)) as CommandActor,
  ...(row.expected_rev === null ? {} : { expectedRev: row.expected_rev }),
  outcome: row.outcome_json === null ? null : JSON.parse(row.outcome_json),
});

/** Сохранённая команда или `undefined`. Читает и в безопасном режиме (`UnitOfWork.read`). */
export function findCommand(reader: SqlReader, commandId: string): CommandRecord | undefined {
  const row = reader.get<Row>(
    "SELECT command_id, name, actor_json, expected_rev, outcome_json FROM command_log WHERE command_id = ?",
    [commandId],
  );
  return row === undefined ? undefined : toRecord(row);
}

const blank = (v: unknown): boolean => typeof v !== "string" || v.trim() === "";

/** Обязательные поля конверта; порядок отказов: идентификатор, имя, автор. */
function requireEnvelope(envelope: CommandEnvelope): void {
  // Отказ бросается: единица работы откатывается целиком (журнал и домен), `run` вернёт invalid_argument с reason.
  if (blank(envelope.commandId)) throw new InvalidArgument("У команды нет идентификатора.", "command_id_required");
  if (blank(envelope.name)) throw new InvalidArgument("У команды нет имени.", "name_required");
  if (blank(envelope.actor?.id)) throw new InvalidArgument("У команды нет автора (actor).", "actor_required");
}

/** Автор и исход в канонической записи; непредставимое без потерь — отказ `payload_not_canonical`. */
function canonicalColumns(envelope: CommandEnvelope, outcome: unknown): { readonly actorJson: string; readonly outcomeJson: string } {
  try {
    return { actorJson: canonicalJson(envelope.actor), outcomeJson: canonicalJson(outcome ?? null) };
  } catch (error) {
    if (error instanceof CanonicalJsonError) throw new InvalidArgument(`Данные команды нельзя сохранить без потерь: ${error.message}.`, "payload_not_canonical");
    throw error;
  }
}

/** То, что ляжет в строку: при очистителе — очищенные автор и исход; представимость проверяется на исходных. */
function storedColumns(tx: Tx, envelope: CommandEnvelope, outcome: unknown) {
  const clean = cleanerOf(tx);
  if (clean === undefined) return { ...canonicalColumns(envelope, outcome), cleaned: outcome ?? null };
  canonicalColumns(envelope, outcome);
  const cleaned = clean.record(outcome ?? null);
  return { ...canonicalColumns({ ...envelope, actor: clean.record(envelope.actor) }, cleaned), cleaned };
}

/**
 * Пишет команду и её исход: `INSERT … ON CONFLICT(command_id) DO NOTHING`, затем `SELECT` исхода (data-schema.md §7).
 * Повтор не меняет сохранённое и возвращает прежний исход.
 */
export function recordCommand(tx: Tx, envelope: CommandEnvelope, outcome: unknown): RecordedCommand {
  requireEnvelope(envelope);
  const { actorJson, outcomeJson, cleaned } = storedColumns(tx, envelope, outcome);
  const inserted = tx.run(
    "INSERT INTO command_log (command_id, actor_json, name, expected_rev, outcome_json, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(command_id) DO NOTHING",
    [
      envelope.commandId,
      actorJson,
      envelope.name,
      envelope.expectedRev ?? null,
      outcomeJson,
      envelope.issuedAt,
      envelope.issuedAt,
      envelope.actor.id,
    ],
  );
  if (inserted.changes > 0) return { recorded: true, outcome: cleaned };
  const existing = findCommand(tx, envelope.commandId);
  return { recorded: false, outcome: existing?.outcome ?? null };
}
