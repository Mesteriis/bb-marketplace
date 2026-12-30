// К6 (T1575, contract.md стыки 8 и 11): запуски команд карточки — какие из записанных в силе и чем кончился `check.run`.
import { parseCheckDigest, type CheckDigestRenderer } from "../../domain/check-digest.ts";
import { checkNote } from "./check-note.ts";
import { headBoundSteps } from "../../domain/pipeline-checks.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { metaGet } from "../dispatch/meta-marks.ts";
import type { CardFacts } from "./advance.ts";
import type { PipelineCheck, PipelineVersion } from "./types.ts";

export const checkKey = (taskId: string, step: number, round: number): string => `${taskId}:${step}:${round}`;

function staleSteps(version: PipelineVersion, card: CardFacts, checks: readonly PipelineCheck[]): ReadonlySet<number> {
  const stage = version.stages.find((one) => one.key === card.stage_key);
  if (stage === undefined || stage.kind === "owner") return new Set();
  const bound = headBoundSteps(stage.verify).filter((index) => stage.verify[index]?.kind === "quality" || card.head_commit !== null);
  return new Set(checks.filter((check) =>
    check.task_id === card.task_id && check.round === card.round && (check.outcome === "pass" || card.runs[check.step] === "unmeasured")
    && bound.includes(check.step) && check.commit_sha !== card.head_commit).map((check) => check.step));
}

/**
 * Запуски без исхода после перезагрузки повторяются. Пройденные качество и последние команды на другой вершине —
 * тоже: вливается то, что проверено.
 */
export function standingRuns(version: PipelineVersion, cards: readonly CardFacts[], checks: readonly PipelineCheck[], running: ReadonlySet<string>): CardFacts[] {
  return cards.map((card) => {
    const stale = staleSteps(version, card, checks);
    const stands = ([step, result]: readonly [string, string]) =>
      !(result === "running" && !running.has(checkKey(card.task_id, Number(step), card.round))) && !stale.has(Number(step));
    return { ...card, runs: Object.fromEntries(Object.entries(card.runs as Record<string, string>).filter(stands)) as CardFacts["runs"] };
  });
}

/** Чем кончился запуск: по итогам критериев, записанным `check.run`. */
export type CommandsResult =
  | { readonly kind: "done"; readonly outcome: "pass" | "fail"; readonly commit: string | null }
  | { readonly kind: "command_missing"; readonly command: string }
  /** Копии с проверяемым коммитом нет либо в ней изменено отслеживаемое — вины команд здесь нет. */
  | { readonly kind: "copy_missing" | "copy_changed" }
  /** Не проверено: возможно, снимет повтор. */
  | { readonly kind: "retry"; readonly reason: string };

interface Row {
  readonly result: string;
  readonly reason: string | null;
  readonly command: string | null;
}

export function readResult(reader: SqlReader, runId: string): CommandsResult {
  const rows = reader.all<Row>(
    "SELECT r.result, r.reason, o.command FROM check_result r LEFT JOIN check_command_output o ON o.run_id = r.run_id AND o.criterion_id = r.criterion_id " +
      "WHERE r.run_id = ? ORDER BY r.rowid", [runId],
  );
  const missing = rows.find((row) => row.reason === "command_missing");
  if (missing !== undefined) return { kind: "command_missing", command: missing.command ?? "" };
  const copy = rows.find((row) => row.reason === "copy_changed" || row.reason === "copy_missing");
  if (copy !== undefined) return { kind: copy.reason as "copy_missing" | "copy_changed" };
  const open = rows.find((row) => row.result !== "pass" && row.result !== "fail");
  if (rows.length === 0 || open !== undefined) return { kind: "retry", reason: open?.reason ?? "check_inconclusive" };
  const commit = reader.get<{ commit_sha: string | null }>("SELECT commit_sha FROM check_run WHERE run_id = ?", [runId])?.commit_sha ?? null;
  return { kind: "done", outcome: rows.every((row) => row.result === "pass") ? "pass" : "fail", commit };
}

type CheckStep = Pick<PipelineCheck, "task_id" | "step" | "round">;

export const checkCommandKey = (check: CheckStep): string => `pipeline:check-command:${checkKey(check.task_id, check.step, check.round)}`;

/** Команда уже записала доказательства, а такт оборвался перед привязкой запуска к шагу. */
export function savedCommandResult(reader: SqlReader, check: CheckStep) {
  const commandId = metaGet(reader, checkCommandKey(check));
  if (commandId === undefined) return undefined;
  const saved = reader.get<{ id: string }>(`SELECT r.run_id AS id FROM pipeline_check p
    JOIN pipeline_card c ON c.task_id = p.task_id AND c.round = p.round AND c.head_commit = p.commit_sha
    JOIN task t ON t.id = c.task_id
    JOIN check_run r ON r.task_id = p.task_id AND r.attempt_id = t.current_attempt_id
      AND r.commit_sha = p.commit_sha AND r.command_id = ?
    WHERE p.task_id = ? AND p.step = ? AND p.round = ? AND p.outcome IS NULL AND r.complete = 1 AND r.simulated = 0
    LIMIT 1`, [commandId, check.task_id, check.step, check.round]);
  if (saved === undefined) return undefined;
  const result = readResult(reader, saved.id);
  return result.kind === "done" ? { id: saved.id, result } : undefined;
}

/** Замечание автору: не прошедшие команды; пусто, если запуска шага нет. */
export function failedCommands(reader: SqlReader, taskId: string, step: number, round: number, render?: CheckDigestRenderer, limit = 3960): string {
  const rows = reader.all<{ command: string; tail: string; exitCode: number | null; timedOut: number; durationMs: number; digestJson: string | null }>(
    "SELECT o.command, o.tail, o.exit_code AS exitCode, o.timed_out AS timedOut, o.duration_ms AS durationMs, o.digest_json AS digestJson " +
      "FROM pipeline_check p JOIN check_command_output o ON o.run_id = p.run_id " +
      "WHERE p.task_id = ? AND p.step = ? AND p.round = ? AND (o.exit_code IS NULL OR o.exit_code <> 0) ORDER BY o.rowid", [taskId, step, round],
  );
  const recorded = rows.map(row => ({ ...row, digest: parseCheckDigest(row.digestJson) }));
  const legacy = ({ command, tail }: typeof rows[number]) => `${command}\n${tail.slice(-2000)}`;
  if (render === undefined || !recorded.some(({ digest }) => digest !== undefined)) return rows.map(legacy).join("\n\n");
  const notes: string[] = [];
  let left = limit;
  for (const [i, row] of recorded.entries()) {
    const remainder = recorded.length - i - 1;
    const omitted = remainder > 0 ? `\n\nНе показано команд: ${remainder}` : "";
    const budget = left - omitted.length;
    const note = row.digest === undefined ? legacy(row).slice(0, budget)
      : checkNote(render, { ...row, timedOut: row.timedOut === 1 }, row.digest, budget);
    notes.push(note);
    left -= note.length + 2;
    if (remainder > 0 && left < 160) return notes.join("\n\n") + omitted;
  }
  return notes.join("\n\n");
}
