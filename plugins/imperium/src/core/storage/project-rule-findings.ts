import { z } from "zod";
import { PassportCommand } from "../domain/project-passport.ts";
import { ruleText } from "../domain/project-rule.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const Topic = z.strictObject({ topic: z.string().regex(/^[a-f0-9]{64}$/u) });
const Draft = Topic.extend({ text: ruleText, command: PassportCommand.optional() });
const Hint = z.strictObject({ ref: z.int().positive(), text: ruleText, command: z.unknown().optional() });
const RefList = z.array(z.string().regex(/^[a-f0-9]{64}$/u)).max(8);
export type RuleDraft = z.output<typeof Draft>;

interface Fixed {
  readonly taskId: string;
  readonly runId: string;
  readonly no: number;
  readonly place: string;
  readonly problem: string;
  readonly need: string;
  readonly hint: string | null;
}

function safeJson(text: string | null | undefined): unknown {
  try { return text == null ? undefined : JSON.parse(text); }
  catch { return undefined; }
}

function storedHint(hint: string | null) {
  const value = safeJson(hint);
  const draft = Draft.safeParse(value).data;
  return { draft, topic: draft?.topic ?? Topic.safeParse(value).data?.topic };
}

const findingKey = (projectId: string, taskId: string, no: number): string =>
  sha256Hex(canonicalJson([projectId, taskId, no]));

/** Решение владельца закрепляет тему и для исходного замечания, и для связанных с ним. */
export function decidedRuleHint(reader: SqlReader, taskId: string, no: number): string | null {
  const row = reader.get<{ projectId: string | null; hint: string | null }>(`
    SELECT c.project_id AS projectId,f.rule_hint AS hint FROM review_finding f
    JOIN pipeline_card s ON s.task_id=f.task_id JOIN campaign c ON c.id=s.campaign_id
    WHERE f.task_id=? AND f.no=?`, [taskId, no]);
  if (!row?.projectId) return null;
  const key = findingKey(row.projectId, taskId, no);
  const topic = storedHint(row.hint).topic ?? key;
  const decided = reader.get<{ id: string }>(
    "SELECT id FROM project_rule WHERE project_id=? AND id IN (?,?) ORDER BY (id=?) DESC LIMIT 1", [row.projectId, topic, key, topic],
  );
  return decided ? JSON.stringify({ topic: decided.id }) : null;
}

export function projectOfRun(reader: SqlReader, runId: string): string | undefined {
  return reader.get<{ project: string }>("SELECT project_id AS project FROM campaign WHERE id=?", [runId])?.project;
}

/** Только принятые ответы со всё ещё существующим вердиктом. Идентификатор ссылки не содержит id чужой заявки. */
export function fixedRuleFindings(reader: SqlReader, projectId: string) {
  const rows = reader.all<Fixed>(`
    SELECT f.task_id AS taskId,c.id AS runId,f.no,f.place,f.problem,f.need,f.rule_hint AS hint
    FROM campaign c JOIN pipeline_card s ON s.campaign_id=c.id JOIN review_finding f ON f.task_id=s.task_id
    JOIN pipeline_card a ON a.task_id=f.answered_by AND a.campaign_id=c.id AND a.subject_task_id=s.task_id
    WHERE c.project_id=? AND f.state='fixed' AND a.kind='verify' AND a.verdict_at IS NOT NULL AND a.verdict IS NOT NULL
      AND NOT (f.place='Карточка' AND f.problem='Замечание проверяющего')
    ORDER BY a.verdict_at DESC,f.task_id,f.no`, [projectId]);
  return rows.map(({ hint, ...example }) => {
    const key = findingKey(projectId, example.taskId, example.no);
    const { draft, topic } = storedHint(hint);
    return { ...example, key, topic: topic ?? key, draft };
  });
}

type FixedFinding = ReturnType<typeof fixedRuleFindings>[number];
type RefContext = { readonly task_id: string; readonly campaign_id: string; readonly kind: string; readonly subject_task_id: string | null;
  readonly round: number; readonly step: number | null };

export function pinRuleRefs(tx: Tx, card: RefContext): string | null {
  if (card.kind !== "verify" || card.subject_task_id === null || card.step === null || card.step < 0 || card.round < 2) return null;
  const open = tx.get("SELECT 1 FROM review_finding WHERE task_id=? AND step=? AND round<? AND state='open'", [card.subject_task_id, card.step, card.round]);
  const projectId = open && projectOfRun(tx, card.campaign_id);
  if (!projectId) return null;
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const row of fixedRuleFindings(tx, projectId)) {
    if (row.runId === card.campaign_id || seen.has(row.topic)) continue;
    seen.add(row.topic);
    refs.push(row.key);
    if (refs.length === 8) break;
  }
  return refs.length ? JSON.stringify(refs) : null;
}

function pinnedRefs(reader: SqlReader, work: string) {
  const row = reader.get<{ rule_refs: string | null; run: string }>("SELECT rule_refs,campaign_id AS run FROM pipeline_card WHERE task_id=? AND kind='verify'", [work]);
  const refs = RefList.safeParse(safeJson(row?.rule_refs)).data;
  if (!row || !refs?.length) return undefined;
  const projectId = projectOfRun(reader, row.run);
  if (!projectId) return undefined;
  const byKey = new Map(fixedRuleFindings(reader, projectId).filter(finding => finding.runId !== row.run).map(finding => [finding.key, finding]));
  return { refs, projectId, byKey };
}

function measuredCommand(reader: SqlReader, taskId: string, command: string): boolean {
  return reader.get(`
    SELECT 1 FROM pipeline_card c JOIN pipeline_check k ON k.task_id=c.task_id AND k.round=c.round AND k.commit_sha=c.head_commit
    JOIN check_command_output o ON o.run_id=k.run_id
    WHERE c.task_id=? AND k.outcome='pass' AND o.command=? AND o.exit_code=0 AND o.timed_out=0 LIMIT 1`, [taskId, command]) !== undefined;
}

export function reviewRuleHint(tx: Tx, work: string, taskId: string, value: unknown): string | null {
  const hint = Hint.safeParse(value).data;
  const pinned = hint && pinnedRefs(tx, work);
  const target = pinned && pinned.byKey.get(pinned.refs[hint!.ref - 1] ?? "");
  if (!hint || !target) return null;
  const clean = cleanerOf(tx);
  const text = clean ? clean.tryText(hint.text) : hint.text;
  if (!ruleText.safeParse(text).success) return null;
  const command = PassportCommand.safeParse(hint.command).data;
  const usable = command && !clean?.dirty(command) && measuredCommand(tx, taskId, command);
  return JSON.stringify({ topic: target.topic, text, ...(usable ? { command } : {}) });
}

function snippet(row: FixedFinding, clean: (text: string) => string) {
  return [row.problem, row.need].map(value => clean(value).replace(/\s+/gu, " ").trim().slice(0, 49)).join(" → ");
}

export function ruleRefBrief(reader: SqlReader, work: string): string | undefined {
  const pinned = pinnedRefs(reader, work);
  if (!pinned) return undefined;
  const statuses = new Map(reader.all<{ id: string; state: string }>("SELECT id,state FROM project_rule WHERE project_id=?", [pinned.projectId])
    .map(row => [row.id, row.state]));
  const cleaner = cleanerOf(reader);
  const clean = (text: string) => cleaner ? cleaner.tryText(text) ?? "[redacted]" : text;
  const lines = pinned.refs.flatMap((key, index) => {
    const row = pinned.byKey.get(key);
    if (!row) return [];
    const state = statuses.get(row.topic);
    const status = state === "active" ? " [уже правило]" : state === "dismissed" ? " [снято]" : "";
    return [`${index + 1}. ${snippet(row, clean)}${status}`];
  });
  return lines.length ? lines.join("\n") : undefined;
}
