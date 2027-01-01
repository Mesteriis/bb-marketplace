import { INTRODUCTION_PIPELINE } from "../../domain/introduction.ts";
import { maskSecrets } from "../../context/sensitive/mask.ts";
import { schemeDiff, type Scheme } from "../../domain/project-scheme.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { metaGet, metaSet } from "../dispatch/meta-marks.ts";
import { inRun } from "../../ports/stage-brief.ts";
import { readIntroductionReportEntries, readIntroductionReports } from "../../storage/introduction-reports.ts";
import { readProjectMap } from "../../storage/project-map.ts";
import { readScheme, saveScheme, storedScheme } from "../../storage/project-scheme.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { INTRODUCTION_SCHEME_STAGE, SCHEME_CONTEXT_PATH, SCHEME_PIPELINE, SCHEME_STAGE } from "./builtin-scheme.ts";
import type { SchemeInspect } from "../../ports/scheme-inspect.ts";
import { activeIntroductionPlan, type IntroductionRecord } from "./introduction.ts";
import { readSchemeFile } from "./scheme-file.ts";
import type { Stamp } from "./store.ts";
import type { PipelineCard, PipelineRun } from "./types.ts";

export function isSchemeCard(run: Pick<PipelineRun, "pipeline_id">, card: Pick<PipelineCard, "stage_key">): boolean {
  return run.pipeline_id === SCHEME_PIPELINE ? card.stage_key === SCHEME_STAGE : run.pipeline_id === INTRODUCTION_PIPELINE && card.stage_key === INTRODUCTION_SCHEME_STAGE;
}

export function schemeContext(reader: SqlReader, runId: string, projectId: string, standalone: boolean) {
  const prior = readScheme(reader, projectId);
  const accepted = prior === undefined ? null : { blocks: prior.blocks, rules: prior.rules };
  if (standalone) {
    const map = readProjectMap(reader, projectId);
    if (map === undefined) return undefined;
    return { parts: map.map.parts.map(({ key, title, purpose }) => ({ key, title, purpose })), accepted };
  }
  const layout = activeIntroductionPlan(reader, runId);
  if (layout === undefined) return undefined;
  const reports = readIntroductionReports(reader, runId, "ex-read", layout.round);
  const purposeOf = new Map(reports.map(({ partKey, report }) => [partKey, (report as { purpose?: string })?.purpose]));
  return { parts: layout.plan.cards.map(({ key, title }) => ({ key, title, purpose: purposeOf.get(key) ?? "" })), accepted };
}

const basisKey = (taskId: string): string => `pipeline:compose-basis:${taskId}`;
type Basis = {
  readonly round: number;
  readonly fingerprint: string;
  readonly scheme: Scheme;
  readonly text: string;
};
const emptyScheme: Scheme = { blocks: [], rules: [] };
const print = (scheme: Scheme | null): string => sha256Hex(canonicalJson(scheme));

function pinnedBasis(reader: SqlReader, taskId: string): Basis | undefined {
  const value = metaGet(reader, basisKey(taskId));
  return value === undefined ? undefined : JSON.parse(value) as Basis;
}

/** Повтор пуска одного круга читает ту же редакцию и файл материалов. */
export function schemeContextDocument(tx: Tx, run: PipelineRun, projectId: string, card: PipelineCard, now: number) {
  const path = inRun(SCHEME_CONTEXT_PATH, run.campaign_id);
  const previous = pinnedBasis(tx, card.task_id);
  if (previous?.round === card.round) return { path, text: previous.text };
  const context = schemeContext(tx, run.campaign_id, projectId, run.pipeline_id === SCHEME_PIPELINE);
  if (context === undefined) return undefined;
  const accepted = storedScheme(tx, projectId) ?? null;
  const scheme = accepted ?? emptyScheme;
  const fingerprint = print(accepted);
  const changes = previous !== undefined && previous.fingerprint !== fingerprint ? schemeDiff(previous.scheme, scheme) : undefined;
  const text = JSON.stringify({ ...context, ...(changes === undefined ? {} : { changesSinceAssignment: changes }) }, null, 2) + "\n";
  metaSet(tx, basisKey(card.task_id), JSON.stringify({ round: card.round, fingerprint, scheme, text } satisfies Basis), now, "pipeline");
  return { path, text };
}

const oneLine = (text: string): string => maskSecrets(text).text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ");

export function schemeChangedNote(reader: SqlReader, projectId: string, card: Pick<PipelineCard, "task_id" | "round">): string | undefined {
  const basis = pinnedBasis(reader, card.task_id);
  const fresh = "Актуальная схема и разница будут в scheme-context.json нового круга.";
  if (basis?.round !== card.round) return `Исходная схема не закреплена. ${fresh}`;
  const current = storedScheme(reader, projectId) ?? null;
  if (basis.fingerprint === print(current)) return undefined;
  const diff = schemeDiff(basis.scheme, current ?? emptyScheme);
  const rules = [...diff.rules.added, ...diff.rules.removed, ...diff.rules.changed.map(item => item.after)];
  const lines = [
    ...diff.blocks.added.map(block => `Добавлен блок ${block.key}: «${block.title}».`),
    ...diff.blocks.removed.map(block => `Удалён блок ${block.key}: «${block.title}».`),
    ...diff.blocks.changed.map(({ before, after }) => `Изменён блок ${after.key}: «${before.title}» → «${after.title}».`),
    ...rules.map(rule => `Изменилось правило ${rule.from} → ${rule.to}.`),
  ].map(oneLine);
  return [...["Принятая схема изменилась во время работы.", fresh, ...lines].join("\n")].slice(0, 4_000).join("");
}

export const recordIntroductionScheme = (inspect: SchemeInspect<Tx>): IntroductionRecord => (tx, input) => {
  if (input.options.scheme) recordComposedScheme(tx, { ...input, actor: input.by, stage: INTRODUCTION_SCHEME_STAGE }, inspect);
};

interface FinishInput extends Stamp {
  readonly runId: string;
  readonly projectId: string;
  readonly stage: string;
  readonly planRound: number;
}

export function recordComposedScheme(tx: Tx, input: FinishInput, inspect?: SchemeInspect<Tx>): boolean {
  const { runId, projectId, stage, planRound, now, actor } = input;
  const row = readIntroductionReportEntries(tx, runId, stage, planRound)[0];
  if (row === undefined) return false;
  const map = readProjectMap(tx, projectId);
  const keys = new Set(map?.map.parts.map(part => part.key));
  const parsed = readSchemeFile(JSON.stringify(row.report), keys, readScheme(tx, projectId));
  const status = !parsed.ok || map === undefined
    ? "Карта изменилась во время работы. Схема не сохранена. Запустите составление заново."
    : saveAndInspect(tx, { projectId, runId, cardId: row.taskId, scheme: parsed.scheme, now, by: actor }, inspect);
  tx.run("UPDATE pipeline_card SET what=? WHERE task_id=?", [status, row.taskId]);
  return true;
}

function saveAndInspect(tx: Tx, input: Parameters<SchemeInspect<Tx>>[1], inspect?: SchemeInspect<Tx>): string {
  saveScheme(tx, input.projectId, input.scheme, input.now);
  return inspect?.(tx, input) ?? "Схема сохранена. Инспектор недоступен.";
}

export function checkSchemeSubmission(text: string, context: NonNullable<ReturnType<typeof schemeContext>>) {
  return readSchemeFile(text, new Set(context.parts.map(part => part.key)), context.accepted ?? undefined);
}

export const schemeProblemNote = (problems: readonly string[]): string =>
  [...["Исправь файл схемы:", ...problems.map(problem => maskSecrets(problem).text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " "))]
    .join("\n")].slice(0, 4_000).join("");
