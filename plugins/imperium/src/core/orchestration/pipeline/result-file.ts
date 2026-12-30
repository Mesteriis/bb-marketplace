import { appliedPlan, changeRevisionFile } from "../../storage/applied-pipeline-change.ts";
// К6 (T1575, design.md §2): «итог пишет код». Один и тот же ход заявки даёт один и тот же текст, поэтому повторная запись
// оставляет прежнюю вершину ветки заявки.
import type { RequirementReason, RunRequirements } from "../../domain/requirement-proof.ts";
import { inRun, requestFile } from "../../ports/stage-brief.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { strippedOf } from "../../storage/skipped-paths.ts";
import { discussionReport, unchecked } from "./reports.ts";
import { opponentStage } from "./research.ts";
import { wholeCheckOf } from "../../storage/pipeline-whole-check.ts";
import { qualitySection, wholeQualitySection } from "./quality-notes.ts";
import { readCards, readVersion } from "./store.ts";
import { isChangeWork } from "../../domain/pipeline-change.ts";
import type { PipelineCard, PipelineRun, PipelineVersion } from "./types.ts";
import type { PlanParse } from "./plan-file.ts";
import { schemeProposalRemoved } from "../../storage/project-scheme.ts";
import { cardScheme, schemeLine, unusedSchemeChanges, wholeScheme } from "./scheme-check.ts";
import { uncheckedSchemeFiles, type SchemeOutcome } from "../../storage/pipeline-scheme-check.ts";
import { schemeUncheckedLine } from "../../domain/scheme-check.ts";

const DEFAULT_PATH = "docs/imperium/{run}/RESULT.md";
/** Замечание проверяющей в итоге — только началом: целиком оно в заявке. */
const REMARK = 500;
const STRIPPED_SHOWN = 20;

/** Названия заявки и задач её карточек. */
const titlesOf = (reader: SqlReader, campaignId: string): ReadonlyMap<string, { title: string; phase: string }> => new Map(
  reader.all<{ id: string; title: string; phase: string }>(
    "SELECT t.id, t.title, t.phase FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.campaign_id = ?", [campaignId],
  ).map((row) => [row.id, row]),
);

function entry(card: PipelineCard, title: string, reviews: readonly PipelineCard[]): readonly string[] {
  return [
    `- ${title} (№${card.no})${card.returns > 0 ? `, возвратов: ${card.returns}` : ""}`,
    ...(card.commands?.length ? [`  - команды проверки: ${card.commands.map((command) => `\`${command}\``).join(", ")}`] : []),
    ...reviews.filter((review) => review.subject_task_id === card.task_id && review.round === card.round && review.verdict_text)
      .map((review) => `  - проверяющая: ${review.verdict_text!.replace(/\s+/g, " ").slice(0, REMARK)}`),
  ];
}

/** Что принятые карточки сами оставили непроверенным: владелец видит это до «Принять и влить». */
function uncheckedSection(reader: SqlReader, done: readonly PipelineCard[], titles: ReadonlyMap<string, { title: string }>): readonly string[] {
  const lines = done.flatMap((card) => {
    const left = unchecked(reader, card.task_id);
    return left === undefined ? [] : [`- ${titles.get(card.task_id)!.title} (№${card.no}): ${left.replace(/\s+/g, " ").slice(0, REMARK)}`];
  });
  return lines.length === 0 ? [] : ["## Не проверено", "", ...lines, ""];
}

/** Служебные файлы машины, которые сняли с карточек. */
function strippedSection(reader: SqlReader, done: readonly PipelineCard[], titles: ReadonlyMap<string, { title: string }>): readonly string[] {
  const lines = done.flatMap((card) => {
    const paths = strippedOf(reader, card.task_id);
    if (paths.length === 0) return [];
    const shown = paths.slice(0, STRIPPED_SHOWN).map((path) => path.replace(/[\u0000-\u001f\u007f]/g, "?"));
    const rest = paths.length - shown.length;
    return [`- ${titles.get(card.task_id)!.title} (№${card.no}): ${shown.join(", ")}${rest > 0 ? ` и ещё ${rest}` : ""}`];
  });
  return lines.length === 0 ? [] : ["## Служебное машины, не взятое в ветку", "", ...lines, ""];
}

function discussionSection(reader: SqlReader, runId: string, version: PipelineVersion): string[] {
  const stage = version.stages.find((one) => opponentStage(version, one));
  if (stage === undefined) return [];
  const { objections } = discussionReport(reader, runId, stage.key);
  const lines = objections.map(({ number, text }) => `- №${number} — ${text.replace(/[\\`*_{}\[\]<>]/g, "\\$&")}`);
  return ["## Возражения оппонента", "", ...(lines.length ? lines : ["Мнения нет."]), ""];
}

const REASON: Readonly<Record<RequirementReason, string>> = {
  work_pending: "Работы ещё идут", waiting_owner: "Ждём решения владельца", host_unavailable: "Не удалось выполнить проверку",
  proof_missing: "Нет доказательства", facts_unavailable: "Сведения недоступны", candidate_failed: "Проверка завершилась ошибкой",
  negative_verdict: "Тестировщик указал дефект", work_stopped: "Работа остановлена", command_passed: "Команда прошла",
  manual_passed: "Подтверждено тестировщиком", not_checked_on_candidate: "Нет проверки на общей версии",
};

function requirementsSection(view: RunRequirements | undefined, cards: readonly PipelineCard[]): string[] {
  if (view?.status !== "available") return [];
  const numbers = new Map(cards.map(({ task_id, no }) => [task_id, no]));
  const lines = view.rows.map((row) => {
    const labels = row.cardIds.flatMap((id) => numbers.get(id) ?? []).map((no) => `№${no}`);
    const status = { fulfilled: "Выполнено", unchecked: "Не проверено", failed: "Не сделано" }[row.state];
    return `| ${row.id} | ${status} | ${labels.join(", ") || "—"} | ${REASON[row.reason]} |`;
  });
  const history = view.rows.flatMap(({ id, previousFailure }) => previousFailure
    ? [`- ${id}: ${REASON[previousFailure.reason]}${previousFailure.head ? ` на \`${previousFailure.head}\`` : ""}.`] : []);
  const version = view.checkedHead === null ? [] : [`Проверенная версия: \`${view.checkedHead}\`.`, ""];
  return ["## Приёмка по требованиям", "", ...version,
    "| Требование | Исход | Карточки | Причина |", "| --- | --- | --- | --- |", ...lines, "",
    ...(history.length ? ["### Прошлые провалы", "", ...history, ""] : [])];
}

const plain = (value: string): string => value.replace(/\s+/gu, " ").replace(/[\\`*_{}\[\]<>]/g, "\\$&");

function verifiedSchemeChanges(reader: SqlReader, runId: string, cards: readonly PipelineCard[], done: readonly PipelineCard[]) {
  const plan = cards.filter(card => card.plan_round === card.round && (card.plan as PlanParse | null)?.ok).at(-1);
  if (!plan) return new Set<string>();
  const effective = appliedPlan(reader, runId, { taskId: plan.task_id, round: plan.round, head: plan.head_commit });
  const parts = effective?.plan ?? (plan.plan as Extract<PlanParse, { ok: true }>).cards;
  const checked = new Set(done.filter(card => {
    const outcome = cardScheme(reader, { task_id: card.task_id, round: card.round })?.outcome;
    return outcome?.kind === "passed" && !outcome.unchecked;
  }).map(card => card.plan_key));
  return new Set(parts.filter(card => checked.has(card.key)).flatMap(card => card.schemeChanges ?? []));
}

function cardSchemeLine(outcome: SchemeOutcome | undefined): string | undefined {
  if (outcome?.kind === "unavailable") return `не выполнена — ${plain(outcome.reason)}`;
  const partial = uncheckedSchemeFiles(outcome);
  return partial && plain(schemeUncheckedLine(partial));
}

function schemeSection(reader: SqlReader, runId: string, cards: readonly PipelineCard[], done: readonly PipelineCard[], titles: ReadonlyMap<string, { title: string }>) {
  if (schemeProposalRemoved(reader, runId)) return ["## Сверка архитектурной схемы", "",
    "- Предложение схемы снято, потому что карта проекта удалена. Заявка продолжена без схемы.", ""];
  const whole = wholeScheme(reader, runId)?.outcome;
  const lines = done.flatMap(card => {
    const line = cardSchemeLine(cardScheme(reader, { task_id: card.task_id, round: card.round })?.outcome);
    return line ? [`- №${card.no} ${plain(titles.get(card.task_id)?.title ?? "")}: ${line}.`] : [];
  });
  if (whole?.kind === "unavailable") lines.push(`- Общая сверка не выполнена — ${plain(whole.reason)}.`);
  if (whole?.kind === "failed") lines.push("- Общая сверка не пройдена.", ...whole.findings.map(item => `  - ${plain(schemeLine(item))}`));
  if (whole?.kind === "passed" && !whole.unchecked) lines.push("- Общая сверка пройдена.");
  const partial = uncheckedSchemeFiles(whole);
  if (partial) lines.push(`- Общая сверка: ${plain(schemeUncheckedLine(partial))}.`);
  const unused = unusedSchemeChanges(reader, runId, verifiedSchemeChanges(reader, runId, cards, done));
  if (unused.length) lines.push(`- Изменения схемы без подтверждения: ${unused.map(plain).join(", ")}.`);
  return lines.length ? ["## Сверка архитектурной схемы", "", ...lines, ""] : [];
}

export function resultFile(
  reader: SqlReader, run: PipelineRun, version: PipelineVersion,
  whole?: { readonly commands: number; readonly head: string } | { readonly warning: string },
  requirements?: RunRequirements,
): { readonly path: string; readonly text: string } {
  const cards = readCards(reader, run.campaign_id).filter(card => !isChangeWork(card));
  const titles = titlesOf(reader, run.campaign_id);
  const reviews = cards.filter((card) => card.kind === "verify");
  const done = cards.filter((card) => (card.kind === "work" || card.kind === "conflict") && titles.get(card.task_id)?.phase === "accepted");
  const title = reader.get<{ title: string }>("SELECT title FROM campaign WHERE id = ?", [run.campaign_id])!.title;
  const sections = version.stages.flatMap((stage) => {
    const own = done.filter((card) => card.stage_key === stage.key);
    return own.length === 0 ? [] : [`## ${stage.title}`, "", ...own.flatMap((card) => entry(card, titles.get(card.task_id)!.title, reviews)), ""];
  });
  const revision = changeRevisionFile(reader, run.campaign_id);
  const wholeQuality = wholeCheckOf(reader, run.campaign_id)?.quality?.report;
  const proof = whole === undefined ? [] : [
    "warning" in whole ? whole.warning : (whole.commands === 0 && wholeQuality !== undefined ? `Проверенная версия: \`${whole.head}\`.` : `Проверено целиком: ${whole.commands} команд, коммит ${whole.head}.`), "",
  ];
  return {
    path: resultPath(version, run.campaign_id),
    text: [`# Итог заявки «${title}»`, "", `Ветка: \`${run.branch}\`. Текст заявки: \`${requestFile(run.campaign_id)}\`.`, "", ...(revision ? [`Редакция требований: \`${revision.path}\`.`, ""] : []), ...proof, ...requirementsSection(requirements, cards), ...sections,
      ...discussionSection(reader, run.campaign_id, version), ...qualitySection(reader, version, done),
      ...wholeQualitySection(wholeQuality), ...schemeSection(reader, run.campaign_id, cards, done, titles), ...uncheckedSection(reader, done, titles),
      ...strippedSection(reader, done, titles)].join("\n"),
  };
}

export function resultPath(version: PipelineVersion, campaign: string): string {
  const owner = version.stages.find((stage) => stage.kind === "owner");
  return inRun(owner?.produces ?? DEFAULT_PATH, campaign);
}

/** Для подсказки берём вливания до запуска заявки: более свежих итогов в её исходной ветке могло ещё не быть. */
export function pastResultPaths(reader: SqlReader, { campaign_id, started_at }: PipelineRun): string[] {
  if (started_at === null) return [];
  const previous = reader.all<{ campaign: string; pipeline: string; version: number }>(`
    SELECT r.campaign_id AS campaign, r.pipeline_id AS pipeline, r.version
    FROM campaign own JOIN campaign c ON c.project_id = own.project_id
      JOIN pipeline_run r ON r.campaign_id = c.id
    WHERE own.id = ? AND r.campaign_id <> own.id AND r.state = 'done' AND r.result = 'merged'
      AND r.version IS NOT NULL AND r.result_head <> '' AND r.ended_at < ?
    ORDER BY r.ended_at DESC, r.campaign_id`, [campaign_id, started_at]);
  const paths = new Set<string>();
  for (const { campaign, pipeline, version } of previous) {
    const pinned = readVersion(reader, pipeline, version);
    if (!pinned) continue;
    const path = resultPath(pinned, campaign);
    if (path === "RESULT.md" || path.endsWith("/RESULT.md")) paths.add(path);
    if (paths.size === 3) break;
  }
  return [...paths];
}
