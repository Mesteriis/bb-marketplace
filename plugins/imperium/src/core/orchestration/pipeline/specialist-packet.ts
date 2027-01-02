import { parseCheckDigest, type CheckDigestRenderer } from "../../domain/check-digest.ts";
import { checkNote } from "./check-note.ts";
import type { SpecialistEvidence } from "../../ports/request-branch.ts";
import type { SpecialistPacket } from "../../storage/pipeline-specialist.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { lastTaskReport } from "../../storage/task-report.ts";
import { readAcceptedPlanCoverage } from "./requirements-flow.ts";
import { qualityFailureText } from "./quality-notes.ts";
import type { PipelineCard } from "./types.ts";

interface Cause {
  readonly reason: string;
  readonly step?: number;
}

function checks(reader: SqlReader, task: string, round: number) {
  return reader.all<{ step: number; sha: string; command: string; exit: number | null; timedOut: number; tail: string; legacyTail: string; durationMs: number; digestJson: string | null }>(
    `SELECT p.step, p.commit_sha AS sha, o.command, o.exit_code AS exit, o.timed_out AS timedOut,
       o.tail, substr(o.tail, -2000) AS legacyTail, o.duration_ms AS durationMs, o.digest_json AS digestJson FROM pipeline_check p JOIN check_command_output o ON o.run_id = p.run_id
       WHERE p.task_id = ? AND p.round = ?
       ORDER BY CASE WHEN o.exit_code = 0 AND o.timed_out = 0 THEN 1 ELSE 0 END, p.step, o.rowid LIMIT 20`, [task, round],
  );
}

type CheckRow = ReturnType<typeof checks>[number];
type PackedCheck = ReturnType<typeof legacyCheck> | ReturnType<typeof compactCheck>;

function legacyCheck({ tail: _tail, legacyTail, timedOut, durationMs: _duration, digestJson: _digest, ...row }: CheckRow) {
  return row.exit === 0 && timedOut === 0 ? row : { ...row, timedOut, tail: legacyTail || "Вывод не сохранён" };
}

function compactCheck(row: CheckRow, render: CheckDigestRenderer, budget: number) {
  const digest = parseCheckDigest(row.digestJson);
  if (digest === undefined) return legacyCheck(row);
  const { step, sha, command, exit, timedOut, durationMs, tail } = row;
  const output = checkNote(render, { exitCode: exit, timedOut: timedOut === 1, durationMs, command, tail }, digest, budget,
    text => JSON.stringify(text).length - 2);
  return { step, sha, command, exit, timedOut, output };
}

function priorReturns(reader: SqlReader, task: string) {
  return reader.all<{ seq: number; comment: string | null }>(
    `SELECT e.seq, substr(json_extract(e.payload_json, '$.comment'), 1, 500) AS comment FROM event e JOIN json_each(e.entity_refs_json) x
       WHERE e.action = 'review.reject' AND e.result = 'ok' AND json_extract(x.value, '$.type') = 'task' AND json_extract(x.value, '$.id') = ?
       ORDER BY e.seq DESC LIMIT 10`, [task],
  );
}

function results(reader: SqlReader, card: PipelineCard) {
  const subject = card.subject_task_id ?? card.task_id;
  const verdicts = reader.all(
    `SELECT subject_task_id, round, step, verdict, substr(verdict_text, 1, 1200) AS comment, head_commit AS sha
       FROM pipeline_card WHERE kind = 'verify' AND subject_task_id IN (?, ?) AND round = ? AND verdict IS NOT NULL ORDER BY step`,
    [subject, card.task_id, card.round],
  );
  return { commands: checks(reader, card.task_id, card.round), verdicts, report: lastTaskReport(reader, card.task_id),
    previousReturns: priorReturns(reader, card.task_id) };
}

function criteria(reader: SqlReader, task: string) {
  return reader.all("SELECT id, text FROM criterion WHERE task_id = ? AND mandatory = 1 ORDER BY id", [task]);
}

const serialized = (data: unknown): string => JSON.stringify(data);
const bounded = (text: string, chars: number): string =>
  text.length <= chars ? text : text.slice(0, Math.max(0, chars - 21)) + "\n[Фрагмент сокращён]";

const RESULT_LIMIT = 3900;

function packResults(reader: SqlReader, card: PipelineCard, render?: CheckDigestRenderer): string {
  const { commands, ...facts } = results(reader, card);
  if (render === undefined || !commands.some(({ digestJson }) => digestJson !== null)) {
    return bounded(serialized({ commands: commands.map(legacyCheck), ...facts }), RESULT_LIMIT);
  }
  const packed: PackedCheck[] = [];
  const smallFacts = serialized(facts).length <= 1350 ? facts : {
    previousReturns: facts.previousReturns.slice(0, 1),
    omittedFacts: true,
  };
  const output = (kept: number) => serialized({ commands: packed, ...smallFacts, omittedCommands: commands.length - kept });
  for (const [i, row] of commands.entries()) {
    const budget = RESULT_LIMIT - output(i).length - JSON.stringify(row.command).length - 170;
    if (budget < 180) break;
    packed.push(compactCheck(row, render, budget));
    if (output(i + 1).length > RESULT_LIMIT) {
      packed.pop();
      break;
    }
  }
  return output(packed.length);
}

export function specialistPacket(reader: SqlReader, card: PipelineCard, cause: Cause, git: SpecialistEvidence, limit: number, render?: CheckDigestRenderer): SpecialistPacket | undefined {
  const root = card.subject_task_id ?? card.task_id;
  const coverage = readAcceptedPlanCoverage(reader, card.campaign_id, root);
  const core = serialized({
    task: card.task_id, what: card.what, criteria: criteria(reader, card.task_id), round: card.round, returns: card.returns, limit,
    requirements: coverage?.covers ?? [],
    conflict: card.merge?.outcome === "conflict" ? card.merge.files : [],
    subjectHead: card.subject_task_id === null ? null : reader.get("SELECT head_commit FROM pipeline_card WHERE task_id = ?", [card.subject_task_id]),
    hypothesis: "Гипотез пока нет", reproduction: "Воспроизведи названный отказ. Если данных не хватает, назови, какие проверки выполнил.",
    stop: "Один заход в области исходной карточки. Изменения критериев, приёмка, публикация и расширение бюджета запрещены.",
    ...(cause.reason === "quality" && cause.step !== undefined ? { quality: qualityFailureText(reader, { task_id: card.task_id, round: card.round, step: cause.step }) } : {}),
  });
  const result = packResults(reader, card, render);
  if (core.length > 4200 || card.head_commit === null) return undefined;
  const facts = [core, result, bounded(git.diff, 7900 - core.length)].filter(Boolean).join("\n");
  return { schema: 1, cause: cause.reason, ...(cause.step === undefined ? {} : { step: cause.step }), head: card.head_commit, runHead: git.runHead, base: git.base, facts };
}
