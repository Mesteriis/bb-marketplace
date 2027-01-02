import { FINISH_STARTED_BLOCKED, FINISH_STARTED_DONE } from "../../domain/pipeline-launch.ts";
import { INTRODUCTION_BINDING_LOST, INTRODUCTION_PIPELINE, isIntroduction } from "../../domain/introduction.ts";
import { readIntroductionOptions } from "../../storage/pipeline-introduction.ts";
// К1 (T1575): версии конвейера, заявка, карточки и запуски команд. Права и события — дело операций, которые это зовут;
// здесь проверка версии, закрепление, переходы заявки, номер изменения и очистка записываемого текста. Пишущие функции
// берут `Tx`: вне единицы работы обрыв оставил бы половину записи.
import { pauseWorkTime } from "./work-time.ts";
import { cancelCheckStarts } from "./check-attempts.ts";
import { cleanerOf, type Cleaner } from "../../storage/sanitizer.ts";
import { NEXT_SEQ, touchRun } from "../../storage/pipeline-seq.ts";
import { deadlineAfterWait, noteOutsideSeatWait, pipelineWaitHeld } from "../../storage/pipeline-wait-clock.ts";
import { recordQualityReturn } from "../../storage/pipeline-quality.ts";
import { markRequirementsRun } from "../../storage/pipeline-requirements.ts";
import { pinRuleRefs } from "../../storage/project-rule-findings.ts";
import { snapshotRules } from "../../storage/project-rules.ts";
import { clearMergeDeadline } from "../../storage/pipeline-merge.ts";
import { requirementsRoute } from "./requirements.ts";
import { usesProjectCheck } from "./project-check-settings.ts";
import type { SqlReader, SqlValue } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { cardMark, closeWaits, noteCardWait, noteRunWait, runMark } from "./wait-events.ts";
import { checkDefinition, type DefinitionIssue, type Known } from "./definition.ts";
import type {
  Author, MergeOutcome, Pipeline, PipelineCard, PipelineCheck, PipelineDefinition, PipelineRun, PipelineVersion, RunState,
} from "./types.ts";

export { touchRun };

/** Кто и когда пишет. */
export interface Stamp {
  readonly actor: string;
  readonly now: number;
}

const json = (value: unknown): string | null => (value === null || value === undefined ? null : JSON.stringify(value));

/** Разбирает колонки `*_json` строки в поля без приставки. */
function parsed<T>(row: object, ...columns: readonly string[]): T {
  const out: Record<string, unknown> = { ...row };
  for (const column of columns) {
    const text = out[`${column}_json`] as string | null;
    delete out[`${column}_json`];
    out[column] = text === null ? null : JSON.parse(text);
  }
  return out as T;
}

// ── Конвейеры ────────────────────────────────────────────────────────────────────────────────

export type Saved =
  | { readonly ok: true; readonly version: number }
  | { readonly ok: false; readonly code: "pipeline_invalid"; readonly issues: readonly DefinitionIssue[] }
  | { readonly ok: false; readonly code: "version_conflict" | "name_taken" | "pipeline_archived" };

export interface NewVersion {
  readonly id: string;
  readonly name: string;
  readonly definition: PipelineDefinition;
  /** Версия, от которой правили; у нового конвейера — 0. */
  readonly base_version: number;
  /** Роли и модели узла; без них принадлежность не сверяется. */
  readonly known?: Known;
}

const nameKey = (name: string): string => name.trim().toLowerCase();

/** Почему эту версию записать нельзя. */
function refused(tx: Tx, input: NewVersion, name: string): Saved | undefined {
  const own = readPipeline(tx, input.id);
  if (own?.state === "archived") return { ok: false, code: "pipeline_archived" };
  if (readPipelines(tx).some((other) => other.id !== input.id && nameKey(other.name) === nameKey(name))) return { ok: false, code: "name_taken" };
  return (own?.head_version ?? 0) === input.base_version ? undefined : { ok: false, code: "version_conflict" };
}

/** Новая версия конвейера; первая заводит и сам конвейер. */
export function saveVersion(tx: Tx, input: NewVersion, by: Stamp): Saved {
  const checked = checkDefinition(input.definition, input.known, input.id);
  if (!checked.ok) return { ok: false, code: "pipeline_invalid", issues: checked.issues };
  const clean = cleanerOf(tx);
  clean?.literal(input.id);
  clean?.guard(checked.definition);
  const name = clean?.text(input.name) ?? input.name;
  const refusal = refused(tx, input, name);
  if (refusal !== undefined) return refusal;
  const version = input.base_version + 1;
  if (version === 1) {
    tx.run(
      `INSERT INTO pipeline (id, name, state, head_version, seq, created_at, updated_at, created_by) VALUES (?, ?, 'active', 1, ${NEXT_SEQ}, ?, ?, ?)`,
      [input.id, name, by.now, by.now, by.actor],
    );
  } else {
    tx.run(`UPDATE pipeline SET name = ?, head_version = ?, seq = ${NEXT_SEQ}, rev = rev + 1, updated_at = ? WHERE id = ?`, [name, version, by.now, input.id]);
  }
  tx.run(
    "INSERT INTO pipeline_version (pipeline_id, version, body_json, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?)",
    [input.id, version, JSON.stringify(checked.definition), by.now, by.now, by.actor],
  );
  return { ok: true, version };
}

const PIPELINE = "SELECT id, name, state, head_version, seq FROM pipeline";
export const readPipelines = (reader: SqlReader): Pipeline[] => reader.all<object>(`${PIPELINE} ORDER BY name, id`).map((row) => ({ ...(row as Pipeline) }));
export function readPipeline(reader: SqlReader, id: string): Pipeline | undefined {
  const row = reader.get<object>(`${PIPELINE} WHERE id = ?`, [id]);
  return row === undefined ? undefined : { ...(row as Pipeline) };
}

export function readVersion(reader: SqlReader, pipelineId: string, version: number): PipelineVersion | undefined {
  const row = reader.get<{ body_json: string }>("SELECT body_json FROM pipeline_version WHERE pipeline_id = ? AND version = ?", [pipelineId, version]);
  return row === undefined ? undefined : { pipeline_id: pipelineId, version, ...(JSON.parse(row.body_json) as PipelineDefinition) };
}

/** В архив: новые заявки по нему не начинаются, начатые дочитывают свою версию. */
export function archivePipeline(tx: Tx, id: string, by: Stamp): void {
  tx.run(`UPDATE pipeline SET state = 'archived', seq = ${NEXT_SEQ}, rev = rev + 1, updated_at = ? WHERE id = ? AND state = 'active'`, [by.now, id]);
}

/** Незаконченные заявки конвейера, в том числе в бэклоге. */
export const countOpenRuns = (reader: SqlReader, pipelineId: string): number =>
  reader.get<{ n: number }>("SELECT COUNT(*) AS n FROM pipeline_run WHERE pipeline_id = ? AND state NOT IN ('stopped','done')", [pipelineId])!.n;

/** Кто записал версию. */
export const readVersionAuthor = (reader: SqlReader, pipelineId: string, version: number): string | undefined =>
  reader.get<{ created_by: string }>("SELECT created_by FROM pipeline_version WHERE pipeline_id = ? AND version = ?", [pipelineId, version])?.created_by;

// ── Заявка ───────────────────────────────────────────────────────────────────────────────────

/** Заявка ложится в бэклог: версии у неё ещё нет. */
export function createRun(tx: Tx, input: { readonly campaign_id: string; readonly pipeline_id: string; readonly branch: string }, by: Stamp): void {
  cleanerOf(tx)?.literal(input.branch);
  tx.run(
    `INSERT INTO pipeline_run (campaign_id, pipeline_id, branch, state, seq, created_at, updated_at, created_by) VALUES (?, ?, ?, 'backlog', ${NEXT_SEQ}, ?, ?, ?)`,
    [input.campaign_id, input.pipeline_id, input.branch, by.now, by.now, by.actor],
  );
}

const HOUR_MS = 3_600_000;
// Метка записывается только при первом запуске заявки.
const PIN_REQUIREMENTS_ON_START = true;

/**
 * Отдать в работу: закрепляются последняя версия живого конвейера и автор коммитов — оба пишутся только здесь. `false` —
 * заявка не в бэклоге либо конвейер снят.
 */
export function startRun(tx: Tx, campaignId: string, by: Stamp, author: Author | null = null): boolean {
  const found = tx.get<{ id: string; head_version: number }>(
    "SELECT p.id, p.head_version FROM pipeline_run r JOIN pipeline p ON p.id = r.pipeline_id WHERE r.campaign_id = ? AND r.state = 'backlog' AND p.state = 'active'",
    [campaignId],
  );
  if (found === undefined) return false;
  const version = readVersion(tx, found.id, found.head_version)!;
  if ((found.id === INTRODUCTION_PIPELINE || isIntroduction(version)) &&
      (found.id !== INTRODUCTION_PIPELINE || readIntroductionOptions(tx, campaignId) === undefined)) return false;
  const { stages, limits } = version;
  // Автор уходит в git буквально: с секретом отклоняется, а не переписывается.
  cleanerOf(tx)?.guard(author);
  tx.run(
    `UPDATE pipeline_run SET version = ?, state = 'running', stage_key = ?, limits_json = ?, author_json = ?, started_at = ?, deadline_at = ?, seq = ${NEXT_SEQ}, rev = rev + 1, updated_at = ?, rules_json = ? WHERE campaign_id = ?`,
    [found.head_version, stages[0]!.key, JSON.stringify(limits), json(author), by.now, by.now + limits.runHours * HOUR_MS, by.now,
      usesProjectCheck(version) ? snapshotRules(tx, campaignId) : null, campaignId],
  );
  if (PIN_REQUIREMENTS_ON_START && requirementsRoute(version)) markRequirementsRun(tx, campaignId, by);
  return true;
}

/** Куда можно из состояния; в работу из бэклога — только через `startRun`; `stopped` и `done` конечные. */
const NEXT: Readonly<Record<RunState, readonly RunState[]>> = {
  backlog: ["stopped"],
  running: ["paused", "waiting_owner", "stopped", "done"],
  paused: ["running", "waiting_owner", "stopped"],
  waiting_owner: ["running", "paused", "stopped", "done"],
  stopped: [],
  done: [],
};

type Clock = Pick<PipelineRun, "state" | "deadline_at" | "paused_at" | "ended_at">;

/** Срок идёт только в `running`: выход отмечает начало простоя, возврат сдвигает срок на него. */
function clockAfter({ state, deadline_at, paused_at, ended_at }: Clock, to: RunState, now: number, waiting: boolean): Omit<Clock, "state"> {
  if (to === "stopped" || to === "done") return { deadline_at, paused_at, ended_at: now };
  if (to !== "running") return { deadline_at, paused_at: state === "running" ? paused_at ?? now : paused_at, ended_at };
  if (waiting) return { deadline_at, paused_at: paused_at ?? now, ended_at };
  return { deadline_at: deadlineAfterWait({ deadline_at, paused_at }, now), paused_at: null, ended_at };
}

export { deadlineAfterWait, noteOutsideSeatWait as setSeatWait };

/** `false` — переход невозможен. */
export function setRunState(tx: Tx, campaignId: string, state: RunState, by: Stamp): boolean {
  const run = readRun(tx, campaignId);
  if (run === undefined || !NEXT[run.state].includes(state)) return false;
  if (run.wait_reason === INTRODUCTION_BINDING_LOST && state !== "stopped") return false;
  writeState(tx, run, state, by);
  return true;
}

/**
 * Слияние идёт вне единицы команды. Если стоп прошёл при неизвестном исходе, сверка сохраняет итог и состояние «остановлена».
 */
export function closeRun(tx: Tx, campaignId: string, by: Stamp): void {
  const run = readRun(tx, campaignId);
  if (run === undefined || run.state === "done" || (run.state === "stopped" && run.merging_head !== null)) return;
  if (run.wait_reason === INTRODUCTION_BINDING_LOST) return;
  writeState(tx, run, "done", by);
}

export function pauseAfterFinishing(tx: Tx, run: PipelineRun, blockedBy: string | undefined, by: Stamp): void {
  if (run.wait_reason === INTRODUCTION_BINDING_LOST) return;
  const before = runMark(tx, run.campaign_id);
  writeState(tx, run, "paused", by, {
    wait_reason: blockedBy === undefined ? FINISH_STARTED_DONE : FINISH_STARTED_BLOCKED,
    wait_params: cleanedWait(cleanerOf(tx), blockedBy === undefined ? {} : { blockers: blockedBy }),
    wait_since: by.now,
  });
  noteRunWait(tx, run.campaign_id, before, by.now);
}

function writeState(tx: Tx, run: PipelineRun, state: RunState, by: Stamp, wait?: Pick<PipelineRun, "wait_reason" | "wait_params" | "wait_since">): void {
  if (state === "paused" || state === "stopped") cancelCheckStarts(tx, by.now, run.campaign_id);
  if (run.state === "running" && state !== "running") pauseWorkTime(tx, run.campaign_id, by.now);
  const clock = clockAfter(run, state, by.now, state === "running" && pipelineWaitHeld(tx, run.campaign_id));
  const extra = assignments(wait ?? {}, ["wait_reason", "wait_params", "wait_since"], ["wait_params"]);
  tx.run(
    `UPDATE pipeline_run SET ${extra.sql}state = ?, deadline_at = ?, paused_at = ?, ended_at = ?, finish_started = ?, seq = ${NEXT_SEQ}, rev = rev + 1, updated_at = ? WHERE campaign_id = ?`,
    [...extra.values, state, clock.deadline_at, clock.paused_at, clock.ended_at, state === "running" || state === "waiting_owner" ? run.finish_started : 0, by.now, run.campaign_id],
  );
  if (state === "stopped" || state === "done") closeWaits(tx, run.campaign_id, by.now);
}

/** Идея в бэклоге исправлена: ревизия растёт, конвейер меняется, если назван. */
export function reviseRun(tx: Tx, campaignId: string, pipelineId: string | undefined, by: Stamp): void {
  tx.run(
    `UPDATE pipeline_run SET pipeline_id = COALESCE(?, pipeline_id), seq = ${NEXT_SEQ}, rev = rev + 1, updated_at = ? WHERE campaign_id = ?`,
    [pipelineId ?? null, by.now, campaignId],
  );
}

/** Колонки и значения названных полей: `undefined` не пишется, `null` стирает; поля `*_json` сериализуются. */
function assignments(patch: object, fields: readonly string[], asJson: readonly string[]): { sql: string; values: SqlValue[] } {
  const given = fields.filter((field) => (patch as Record<string, unknown>)[field] !== undefined);
  return {
    // С хвостовой запятой: за названными всегда идут служебные колонки, и пустой патч не ломает запрос.
    sql: given.map((field) => (asJson.includes(field) ? `${field}_json = ?, ` : `${field} = ?, `)).join(""),
    values: given.map((field) => {
      const value = (patch as Record<string, unknown>)[field];
      return asJson.includes(field) ? json(value) : (value as SqlValue);
    }),
  };
}

/** Стадия и коммиты в вопросе сравниваются буквально. */
function cleanedWait(clean: Cleaner | undefined, params: NonNullable<PipelineRun["wait_params"]>): NonNullable<PipelineRun["wait_params"]> {
  if (clean === undefined) return params;
  const cleaned = { ...clean.record(params) };
  for (const key of ["stageKey", "checkedHead", "checkedResultHead", "wholeCheckHead", "asIsResultHead", "wholeCheckBasis", "protectedHead"]) {
    const value = params[key];
    if (typeof value !== "string") continue;
    clean.literal(value);
    cleaned[key] = value;
  }
  return cleaned;
}

const RUN_FIELDS = ["finish_started", "stage_key", "limits", "deadline_at", "confirmed_stage_key", "result", "result_head", "prompt", "wait_reason", "wait_params", "wait_since"] as const;
export type RunPatch = Partial<Pick<PipelineRun, (typeof RUN_FIELDS)[number]>>;

/** Поля заявки, которые ведёт шаг и команды; состояние — только `setRunState`. `false` — заявки нет. */
export function patchRun(tx: Tx, campaignId: string, patch: RunPatch, by: Stamp): boolean {
  const clean = cleanerOf(tx);
  clean?.literal(patch.stage_key);
  clean?.literal(patch.confirmed_stage_key);
  clean?.literal(patch.result_head);
  // Слова владельца уходят в тред и в файл заявки: известное значение в них заменяется ссылкой.
  const said = patch.prompt == null ? patch : { ...patch, prompt: clean?.text(patch.prompt) ?? patch.prompt };
  const stored = said.wait_params == null ? said : { ...said, wait_params: cleanedWait(clean, said.wait_params) };
  const { sql, values } = assignments(stored, RUN_FIELDS, ["limits", "wait_params"]);
  const tracksWait = "wait_reason" in patch || "wait_since" in patch || "wait_params" in patch;
  const before = tracksWait ? runMark(tx, campaignId) : undefined;
  if (before?.wait_reason === INTRODUCTION_BINDING_LOST) return false;
  const changed = tx.run(`UPDATE pipeline_run SET ${sql}seq = ${NEXT_SEQ}, rev = rev + 1, updated_at = ? WHERE campaign_id = ?`, [...values, by.now, campaignId]).changes === 1;
  if (tracksWait && changed) noteRunWait(tx, campaignId, before, by.now);
  return changed;
}

/** Главный тред заявки; ревизию не трогает: решения владельца о заявке от него не зависят. `null` — треда нет. */
export function setMainThread(tx: Tx, campaignId: string, threadId: string | null): void {
  cleanerOf(tx)?.literal(threadId);
  tx.run(`UPDATE pipeline_run SET main_thread = ?, seq = ${NEXT_SEQ} WHERE campaign_id = ?`, [threadId, campaignId]);
}

/** Отметка начатого слияния; ревизию не трогает: решение владельца о показанном остаётся тем же. */
export function markMerging(tx: Tx, campaignId: string, commit: string | null): void {
  cleanerOf(tx)?.literal(commit);
  tx.run("UPDATE pipeline_run SET merging_head = ? WHERE campaign_id = ?", [commit, campaignId]);
  if (commit === null) clearMergeDeadline(tx, campaignId);
}

/** Заявки с начатым слиянием без записанного исхода. */
export const readMergingRuns = (reader: SqlReader): string[] =>
  reader.all<{ campaign_id: string }>("SELECT campaign_id FROM pipeline_run WHERE merging_head IS NOT NULL ORDER BY rowid").map((row) => row.campaign_id);

export function setRunStage(tx: Tx, campaignId: string, stageKey: string, by: Stamp): void {
  patchRun(tx, campaignId, { stage_key: stageKey }, by);
}

const RUN = "SELECT campaign_id, pipeline_id, version, branch, state, stage_key, limits_json, author_json, started_at, seq, ended_at, result, deadline_at, paused_at, confirmed_stage_key, wait_reason, wait_params_json, wait_since, rev, result_head, merging_head, main_thread, prompt, finish_started FROM pipeline_run";
const runOf = (row: object): PipelineRun => parsed<PipelineRun>(row, "limits", "author", "wait_params");

export function readRun(reader: SqlReader, campaignId: string): PipelineRun | undefined {
  const row = reader.get<object>(`${RUN} WHERE campaign_id = ?`, [campaignId]);
  return row === undefined ? undefined : runOf(row);
}
export const readRuns = (reader: SqlReader, state: RunState): PipelineRun[] => reader.all<object>(`${RUN} WHERE state = ? ORDER BY rowid`, [state]).map(runOf);

/** Вид решения берётся из закреплённой версии заявки, в том числе у копий конвейера. */
export function requiresProjectChoice(reader: SqlReader, campaignId: string): boolean {
  const run = readRun(reader, campaignId);
  if (run?.version == null) return false;
  return readVersion(reader, run.pipeline_id, run.version)?.stages.some((stage) => stage.kind === "owner" && stage.decision === "new-project") ?? false;
}

// ── Карточки ─────────────────────────────────────────────────────────────────────────────────

/** Что известно при заведении карточки; остальное пишут шаг, надзор и вердикт. */
export type NewCard = Pick<PipelineCard,
  "task_id" | "campaign_id" | "stage_key" | "kind" | "plan_key" | "role" | "label" | "what" | "commands" | "subject_task_id" | "step" | "round">;

/** Номер в заявке — у всего, кроме проверяющих работ. */
const nextNo = (reader: SqlReader, card: NewCard): number | null => (card.kind === "verify" || card.plan_key?.startsWith("change:") ? null
  : reader.get<{ n: number }>("SELECT COALESCE(MAX(no), 0) + 1 AS n FROM pipeline_card WHERE campaign_id = ?", [card.campaign_id])!.n);

/** Ключи, роли и команды исполняются и сравниваются буквально: их не подменяют, а отклоняют. Отдаёт номер карточки. */
export function addCard(tx: Tx, card: NewCard, by: Stamp): number | null {
  const clean = cleanerOf(tx);
  clean?.literal(card.plan_key);
  clean?.literal(card.role);
  clean?.guard(card.commands);
  const shown = (value: string | null) => (value === null ? null : (clean?.text(value) ?? value));
  const no = nextNo(tx, card);
  tx.run(
    "INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, plan_key, role, label, what, commands_json, subject_task_id, step, round, no, created_at, updated_at, created_by, rule_refs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [card.task_id, card.campaign_id, card.stage_key, card.kind, card.plan_key, card.role, shown(card.label), shown(card.what), json(card.commands),
      card.subject_task_id, card.step, card.round, no, by.now, by.now, by.actor, pinRuleRefs(tx, card)],
  );
  touchRun(tx, card.campaign_id);
  return no;
}

const CARD_FIELDS = [
  "returns", "return_cause", "asked_round", "wait_reason", "wait_params", "wait_since", "reminded_round", "relaunched_round",
  "head_branch", "head_commit", "plan", "plan_round", "verdict", "verdict_text", "verdict_at", "merge",
] as const;
export type CardPatch = Partial<Pick<PipelineCard, (typeof CARD_FIELDS)[number]>>;

/** Отчётное очищается; ветка, вершина и план исполняются буквально — с секретом отклоняются. */
function cleaned(tx: Tx, patch: CardPatch): CardPatch {
  const clean = cleanerOf(tx);
  if (clean === undefined) return patch;
  clean.literal(patch.head_branch);
  clean.guard([patch.head_commit, patch.plan]);
  return {
    ...patch,
    ...(patch.verdict_text == null ? {} : { verdict_text: clean.text(patch.verdict_text) }),
    ...(patch.return_cause == null ? {} : { return_cause: clean.record(patch.return_cause) }),
    ...(patch.wait_params == null ? {} : { wait_params: cleanedWait(clean, patch.wait_params) }),
    ...(patch.merge == null ? {} : { merge: clean.record(patch.merge) }),
  };
}

/** `set` — присваивания с хвостовой запятой, `only` — условие сверх идентификатора. `false` — ничего не изменено. */
function updateCard(tx: Tx, taskId: string, set: { sql: string; values: readonly SqlValue[] }, by: Stamp, only = { sql: "", values: [] as SqlValue[] }): boolean {
  const found = tx.get<{ campaign_id: string }>("SELECT campaign_id FROM pipeline_card WHERE task_id = ?", [taskId]);
  if (found === undefined) return false;
  const done = tx.run(`UPDATE pipeline_card SET ${set.sql}rev = rev + 1, updated_at = ? WHERE task_id = ?${only.sql}`, [...set.values, by.now, taskId, ...only.values]).changes === 1;
  if (done) touchRun(tx, found.campaign_id);
  return done;
}

export function patchCard(tx: Tx, taskId: string, patch: CardPatch, by: Stamp): boolean {
  const tracksWait = "wait_reason" in patch || "wait_since" in patch || "wait_params" in patch || "asked_round" in patch;
  const before = tracksWait ? cardMark(tx, taskId) : undefined;
  const changed = updateCard(tx, taskId, assignments(cleaned(tx, patch), CARD_FIELDS, ["return_cause", "wait_params", "plan", "merge"]), by);
  if (changed && before !== undefined) noteCardWait(tx, taskId, before, by.now);
  return changed;
}

/** «Что сделать» ни разу не пущенной карточки: замечание владельца дописывается до пуска. */
export function setCardWhat(tx: Tx, taskId: string, what: string, by: Stamp): boolean {
  return updateCard(tx, taskId, { sql: "what = ?, ", values: [cleanerOf(tx)?.text(what) ?? what] }, by);
}

/** Круг идёт только вперёд; `false` — карточки нет либо круг не больше нынешнего. */
export function setCardRound(tx: Tx, taskId: string, round: number, by: Stamp): boolean {
  const before = cardMark(tx, taskId);
  const changed = updateCard(tx, taskId, { sql: "round = ?, ", values: [round] }, by, { sql: " AND round < ?", values: [round] });
  if (changed && before?.wait_reason) noteCardWait(tx, taskId, before, by.now);
  return changed;
}

export interface CardReturn {
  readonly round: number;
  readonly specialist?: boolean;
  readonly cause: Readonly<Record<string, unknown>>;
}

/** Учитывает возврат в транзакции перехода задачи на доработку. */
export function recordCardReturn(tx: Tx, taskId: string, { round, cause, specialist }: CardReturn, by: Stamp): boolean {
  const card = readCard(tx, taskId);
  if (card?.round !== round) return false;
  if (cause.reason === "quality" && typeof cause.step === "number") {
    recordQualityReturn(tx, { task_id: taskId, step: cause.step, round });
  }
  // Повтор после блокировки и возврат по слову владельца не расходуют предел проверок.
  const counted = specialist !== true && !["owner", "blocked", "product_choice"].includes(String(cause.reason));
  patchCard(tx, taskId, { returns: card.returns + Number(counted), return_cause: cause,
    ...(specialist === true ? { head_commit: null, head_branch: null, merge: null, reminded_round: null, relaunched_round: null } : {}),
  }, by);
  return setCardRound(tx, taskId, round + 1, by);
}

export function setCardMerge(tx: Tx, taskId: string, merge: MergeOutcome, by: Stamp): boolean {
  return patchCard(tx, taskId, { merge }, by);
}

const CARD = "SELECT task_id, campaign_id, stage_key, kind, plan_key, role, label, what, commands_json, subject_task_id, step, round, merge_json, no, returns, return_cause_json, asked_round, wait_reason, wait_params_json, wait_since, reminded_round, relaunched_round, head_branch, head_commit, plan_json, plan_round, verdict, verdict_text, verdict_at FROM pipeline_card";
const cardOf = (row: object): PipelineCard => parsed<PipelineCard>(row, "commands", "merge", "return_cause", "wait_params", "plan");

/** В порядке заведения: от него зависит повторяемость шага. */
export const readCards = (reader: SqlReader, campaignId: string): PipelineCard[] =>
  reader.all<object>(`${CARD} WHERE campaign_id = ? ORDER BY rowid`, [campaignId]).map(cardOf);
export function readCard(reader: SqlReader, taskId: string): PipelineCard | undefined {
  const row = reader.get<object>(`${CARD} WHERE task_id = ?`, [taskId]);
  return row === undefined ? undefined : cardOf(row);
}

// ── Запуски команд ───────────────────────────────────────────────────────────────────────────

type CheckKey = Pick<PipelineCheck, "task_id" | "step" | "round">;

export const touchCard = (tx: Tx, taskId: string): void => {
  const found = tx.get<{ campaign_id: string }>("SELECT campaign_id FROM pipeline_card WHERE task_id = ?", [taskId]);
  if (found !== undefined) touchRun(tx, found.campaign_id);
};

/** Начать запуск; прерванный (без исхода) начинается заново. `false` — этот шаг и круг уже кончены. */
export function startCheck(tx: Tx, check: CheckKey & Pick<PipelineCheck, "run_id" | "commit_sha">, by: Stamp): boolean {
  cleanerOf(tx)?.literal(check.commit_sha);
  const done = tx.run(
    "INSERT INTO pipeline_check (task_id, step, round, run_id, commit_sha, started_at, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) "
      + "ON CONFLICT (task_id, step, round) DO UPDATE SET run_id = excluded.run_id, commit_sha = excluded.commit_sha, started_at = excluded.started_at, report_json = CASE WHEN pipeline_check.commit_sha = excluded.commit_sha THEN pipeline_check.report_json END, rev = rev + 1, updated_at = excluded.updated_at WHERE pipeline_check.outcome IS NULL",
    [check.task_id, check.step, check.round, check.run_id, check.commit_sha, by.now, by.now, by.now, by.actor],
  ).changes === 1;
  if (done) touchCard(tx, check.task_id);
  return done;
}

/** Вершина карточки сменилась после кончившегося запуска: шаг идёт на новой ещё раз (стык 8). `false` — та же вершина. */
export function rerunCheck(tx: Tx, check: CheckKey & Pick<PipelineCheck, "commit_sha">, by: Stamp): boolean {
  cleanerOf(tx)?.literal(check.commit_sha);
  const done = tx.run(
    "UPDATE pipeline_check SET run_id = NULL, commit_sha = ?, started_at = ?, finished_at = NULL, outcome = NULL, report_json = NULL, rev = rev + 1, updated_at = ? "
      + "WHERE task_id = ? AND step = ? AND round = ? AND outcome IS NOT NULL AND commit_sha <> ?",
    [check.commit_sha, by.now, by.now, check.task_id, check.step, check.round, check.commit_sha],
  ).changes === 1;
  if (done) touchCard(tx, check.task_id);
  return done;
}

/** `false` — запуск не начат либо уже кончен. `run_id` и `commit_sha` — запись `check.run` и то, на чём команды шли на деле. */
export function finishCheck(tx: Tx, check: CheckKey & { readonly outcome: "pass" | "fail"; readonly run_id?: string; readonly commit_sha?: string; readonly report_json?: string }, by: Stamp): boolean {
  if (check.commit_sha !== undefined) cleanerOf(tx)?.literal(check.commit_sha);
  const done = tx.run(
    "UPDATE pipeline_check SET outcome = ?, run_id = coalesce(?, run_id), commit_sha = coalesce(?, commit_sha), report_json = coalesce(?, report_json), finished_at = ?, rev = rev + 1, updated_at = ? "
      + "WHERE task_id = ? AND step = ? AND round = ? AND outcome IS NULL",
    [check.outcome, check.run_id ?? null, check.commit_sha ?? null, check.report_json ?? null, by.now, by.now, check.task_id, check.step, check.round],
  ).changes === 1;
  if (done) touchCard(tx, check.task_id);
  return done;
}

export const readChecks = (reader: SqlReader, campaignId: string): PipelineCheck[] => reader.all<object>(
  "SELECT k.task_id, k.step, k.round, k.run_id, k.commit_sha, k.started_at, k.finished_at, k.outcome FROM pipeline_check k JOIN pipeline_card c ON c.task_id = k.task_id WHERE c.campaign_id = ? ORDER BY k.rowid",
  [campaignId],
).map((row) => ({ ...(row as PipelineCheck) }));
