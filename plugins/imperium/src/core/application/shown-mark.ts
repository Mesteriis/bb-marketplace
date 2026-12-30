// T1566: отпечаток того, что владелец видит перед «Принять»: попытка, отчёты и проверки, критерии, подтверждение проверки.
// Отчёт ревизию задачи не меняет (D1142), поэтому приёмка сверяет отпечаток сама: до вопроса и в транзакции записи.
import { canonicalJson, sha256Hex } from "../storage/hash-chain.ts";
import type { SqlReader } from "../storage/sql-port.ts";

const SHOWN = [
  "SELECT current_attempt_id AS id FROM task WHERE id = ?",
  "SELECT id, level, applicability, result FROM evidence WHERE task_id = ? ORDER BY id",
  "SELECT run_id, run_no, attempt_id, complete, simulated FROM check_run WHERE task_id = ? ORDER BY run_no, run_id",
  "SELECT id, version, rev, mandatory FROM criterion WHERE task_id = ? ORDER BY id",
  "SELECT max(seq) AS seq FROM event WHERE action = 'review.verify' AND result = 'ok' AND json_extract(payload_json, '$.task_id') = ?",
] as const;

export const shownMark = (reader: SqlReader, taskId: string): string => sha256Hex(canonicalJson(SHOWN.map((sql) => reader.all(sql, [taskId]))));
