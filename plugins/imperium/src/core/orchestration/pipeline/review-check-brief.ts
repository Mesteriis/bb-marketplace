import { parseCheckDigest, type CheckDigest, type CheckDigestRenderer } from "../../domain/check-digest.ts";
import { CHECK_MISMATCH_MARK, reportsFailedChecks } from "../../domain/check-outcome.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { checkNote } from "./check-note.ts";
import type { PipelineCard } from "./types.ts";

interface SummaryRow {
  readonly command: string;
  readonly exit_code: number | null;
  readonly timed_out: number;
  readonly digest_json?: string | null;
  readonly duration_ms: number;
  readonly tail: string;
}

function totals(json: string | null | undefined): string {
  if (!json) return "";
  try {
    const digest = JSON.parse(json) as Readonly<Record<string, unknown>> | null;
    const labels = { passed: "прошло", failed: "не прошло", skipped: "пропущено", warnings: "предупреждений" };
    return Object.entries(labels).flatMap(([key, label]) => {
      const count = digest?.[key];
      return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? [`, ${label} ${count}`] : [];
    }).join("");
  } catch {
    return "";
  }
}

function checkedLine(row: SummaryRow, warning = false): string {
  const ok = row.exit_code === 0 && row.timed_out === 0;
  const exit = row.timed_out ? "истёк срок" : row.exit_code === null ? "прервана" : `код ${row.exit_code}`;
  const status = warning ? CHECK_MISMATCH_MARK : ok ? "✓ " : "✗ ";
  const label = warning ? "код 0, но в выводе есть упавшие" : exit;
  const command = row.command.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").slice(0, 1000);
  return `${status}${command} — ${label}${totals(row.digest_json)}`;
}

function warningLine(row: SummaryRow, digest: CheckDigest): string {
  const heading = checkedLine(row, true);
  const render: CheckDigestRenderer = (_command, _end, shown, tail) =>
    [heading, ...shown.failures.map(({ name, text }) => `${name}\n${text}`), ...shown.more, tail].filter(Boolean).join("\n");
  const ended = { command: row.command, exitCode: 0, timedOut: false, tail: row.tail, durationMs: row.duration_ms };
  return checkNote(render, ended, digest, 3900);
}

function checkedBlock(row: SummaryRow) {
  const digest = parseCheckDigest(row.digest_json ?? null);
  const warning = row.exit_code === 0 && row.timed_out === 0 && digest !== undefined && reportsFailedChecks(digest);
  return { warning, text: warning ? warningLine(row, digest) : checkedLine(row) };
}

export function checkedForReview(reader: SqlReader, { task_id, round, head_commit, commands }: PipelineCard): string | undefined {
  if (!head_commit || !commands?.length) return undefined;
  // o.* позволяет прочитать и прежние строки, и сохранённый digest_json после миграции 0414.
  const rows = reader.all<SummaryRow>(`SELECT o.* FROM pipeline_check p
    JOIN check_run r ON r.run_id = p.run_id AND r.task_id = p.task_id AND r.commit_sha = p.commit_sha
    JOIN check_command_output o ON o.run_id = r.run_id
    WHERE p.task_id = ? AND p.round = ? AND p.commit_sha = ? AND p.outcome IS NOT NULL AND r.complete = 1 AND r.simulated = 0
    ORDER BY r.run_no, o.rowid`, [task_id, round, head_commit]);
  const byCommand = new Map(rows.map(row => [row.command, row]));
  if (!commands.every(command => byCommand.has(command))) return undefined;
  const blocks = [...new Set(commands)].map(command => checkedBlock(byCommand.get(command)!));
  // Предупреждение видно в начале поручения даже при его сокращении.
  blocks.sort((left, right) => Number(right.warning) - Number(left.warning));
  const result = blocks.map(({ text }) => text).join("\n");
  return result.length <= 4_000 ? result : result.slice(0, 3_900) + "\n… Полный перечень — в карточке.";
}
