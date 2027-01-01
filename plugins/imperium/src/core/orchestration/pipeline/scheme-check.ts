import type { z } from "zod";
import { compareScheme, type SchemeViolation } from "../../domain/scheme-check.ts";
import type { FileEdge } from "../../domain/code-graph.ts";
import { sha256Hex, canonicalJson } from "../../storage/hash-chain.ts";
import { readProjectMap } from "../../storage/project-map.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import { proposalDiff, schemeProposalRemoved, readScheme, readSchemeProposal } from "../../storage/project-scheme.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { RequestBranchTarget } from "../../ports/request-branch.ts";
import { metaGet, metaSet } from "../dispatch/meta-marks.ts";
import { SchemeCheckRecord, schemeCheckKey, type SchemeOutcome } from "../../storage/pipeline-scheme-check.ts";
export { cardScheme, wholeScheme, type SchemeOutcome } from "../../storage/pipeline-scheme-check.ts";

export type SchemeGraphFact = { readonly kind: "skipped" } | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "graph"; readonly before: readonly FileEdge[]; readonly after: readonly FileEdge[];
    readonly added: readonly string[]; readonly inherited?: readonly FileEdge[] };

export interface SchemeGraphInput {
  readonly target: RequestBranchTarget;
  readonly projectId: string;
  readonly head: string;
  readonly initial: { readonly commit: string } | { readonly thread: string };
}

export type SchemeGraphPort = (input: SchemeGraphInput) => Promise<SchemeGraphFact>;

const runKey = (run: string) => `pipeline:scheme-base:${run}`;
const adviceKey = (task: string, fingerprint: string) => `pipeline:scheme-advice:${task}:${fingerprint}`;

export const schemeRunBase = (reader: SqlReader, run: string) => metaGet(reader, runKey(run));

export function pinSchemeRunBase(tx: Tx, run: string, head: string, now: number): void {
  if (schemeRunBase(tx, run) === undefined) metaSet(tx, runKey(run), head, now, "pipeline");
}

export function schemeBasis(reader: SqlReader, projectId: string, run: string) {
  if (schemeProposalRemoved(reader, run)) return undefined;
  const accepted = readScheme(reader, projectId);
  if (!accepted) return undefined;
  const proposal = readSchemeProposal(reader, run);
  const map = readProjectMap(reader, projectId);
  const base = proposal?.base ?? accepted;
  const scheme = proposal?.scheme ?? accepted;
  return { base, scheme, parts: map?.map.parts, basis: sha256Hex(canonicalJson([base, scheme, map?.map.parts ?? null])) };
}

export function measureScheme(snapshot: NonNullable<ReturnType<typeof schemeBasis>>, fact: SchemeGraphFact): SchemeOutcome {
  if (fact.kind !== "graph") return fact;
  if (!snapshot.parts) return { kind: "unavailable", reason: "Нет карты частей проекта" };
  const { findings, unchecked } = compareScheme(snapshot.base, snapshot.scheme, snapshot.parts, fact.before, fact.after, fact.inherited, fact.added);
  const coverage = unchecked === undefined ? {} : { unchecked: { count: unchecked.count, paths: [...unchecked.paths] } };
  return findings.length ? { kind: "failed", findings: findings.slice(0, 20), ...coverage } : { kind: "passed", ...coverage };
}

export function keepScheme(tx: Tx, kind: "card" | "run", id: string, data: z.output<typeof SchemeCheckRecord>, now: number): void {
  const clean = SchemeCheckRecord.parse({ ...data, outcome: cleanerOf(tx)?.text(data.outcome) ?? data.outcome });
  metaSet(tx, schemeCheckKey(kind, id), JSON.stringify(clean), now, "pipeline");
}

export const schemeLine = (finding: SchemeViolation): string =>
  `${finding.file}${finding.line === null ? "" : `:${finding.line}`} — ${finding.from} → ${finding.to} (${finding.reason === "forbidden" ? "запрещено" : "нет направления"})`;

export function schemeComment(outcome: Extract<SchemeOutcome, { kind: "failed" }>, instruction = "Убери лишнюю связь или обоснуй её в поле architectureReason отчёта."): string {
  return [instruction,
    "Сверка архитектурной схемы выявила новые связи:", ...outcome.findings.map(schemeLine)].join("\n");
}

export const adviceFingerprint = (text: string): string => sha256Hex(text.trim().replace(/\s+/gu, " "));
export const schemeAdviceRound = (reader: SqlReader, task: string, fingerprint: string) => metaGet(reader, adviceKey(task, fingerprint));
export const rememberSchemeAdvice = (tx: Tx, task: string, fingerprint: string, round: number, now: number) =>
  metaSet(tx, adviceKey(task, fingerprint), String(round), now, "pipeline");

export function unusedSchemeChanges(reader: SqlReader, run: string, fulfilled: ReadonlySet<string>): readonly string[] {
  return (proposalDiff(reader, run)?.ids ?? []).filter(id => !fulfilled.has(id));
}
