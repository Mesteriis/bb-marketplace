import { z } from "zod";
import { rule, RULE_LIMIT, ruleText, type ActiveRule, type ProjectRules, type Rule, type RuleEdit, type RuleExample, type RuleOffer } from "../domain/project-rule.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { fixedRuleFindings, projectOfRun } from "./project-rule-findings.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const Snapshot = z.array(rule).max(RULE_LIMIT);

export function readRuleSnapshot(reader: SqlReader, runId: string): readonly Rule[] {
  const saved = reader.get<{ rules_json: string | null }>("SELECT rules_json FROM pipeline_run WHERE campaign_id=?", [runId]);
  try { return saved?.rules_json ? Snapshot.parse(JSON.parse(saved.rules_json)) : []; }
  catch { return []; }
}

export function ruleCommands(reader: SqlReader, runId: string): { command: string; ids: string[] }[] {
  const commands = new Map<string, string[]>();
  for (const { id, command } of readRuleSnapshot(reader, runId)) {
    if (command === undefined) continue;
    const ids = commands.get(command);
    if (ids) ids.push(id);
    else commands.set(command, [id]);
  }
  return [...commands].map(([command, ids]) => ({ command, ids }));
}

function activeRules(reader: SqlReader, projectId: string): ActiveRule[] {
  const rows = reader.all<{ id: string; text: string; command: string | null; rev: number }>(
    "SELECT id,text,command,rev FROM project_rule WHERE project_id=? AND state='active' ORDER BY id", [projectId],
  );
  return rows.map(({ command, ...fields }) => command === null ? fields : { ...fields, command });
}

export function snapshotRules(reader: SqlReader, runId: string): string | null {
  const projectId = projectOfRun(reader, runId);
  const rules = projectId ? activeRules(reader, projectId).map(({ rev: _rev, ...value }) => value) : [];
  return rules.length ? JSON.stringify(rules) : null;
}

type FixedFinding = ReturnType<typeof fixedRuleFindings>[number];
type ProjectOffer = { readonly offer: RuleOffer; readonly raisedBy: string };

function example({ runId, no, place, problem, need }: FixedFinding): RuleExample {
  return { runId, no, place, problem, need };
}

function offerOf(id: string, rows: readonly FixedFinding[]): ProjectOffer | undefined {
  // Закреплённый пример предшествовал ответу даже при совпавшем времени вердиктов.
  const first = rows.find(row => row.key === id) ?? rows[0]!;
  const second = rows.find(row => row.runId !== first.runId);
  const draft = rows.find(row => row.draft)?.draft;
  if (!second || !draft) return undefined;
  const { text, command } = draft;
  const value = { id, text, ...(command ? { command } : {}), examples: [example(first), example(second)] as const };
  const hash = sha256Hex(canonicalJson([value, first.key, second.key]));
  return { offer: { ...value, hash }, raisedBy: second.runId };
}

function projectOffers(reader: SqlReader, projectId: string): ProjectOffer[] {
  const decided = new Set(reader.all<{ id: string }>("SELECT id FROM project_rule WHERE project_id=?", [projectId]).map(row => row.id));
  const topics = new Map<string, FixedFinding[]>();
  for (const row of fixedRuleFindings(reader, projectId).reverse()) {
    if (decided.has(row.topic)) continue;
    const topic = topics.get(row.topic);
    if (topic) topic.push(row);
    else topics.set(row.topic, [row]);
  }
  return [...topics].flatMap(([id, rows]) => offerOf(id, rows) ?? []);
}

/** Предложения, возникшие при повторе в этой заявке. Для приёмки. */
export function ruleOffers(reader: SqlReader, runId: string): readonly RuleOffer[] {
  const projectId = projectOfRun(reader, runId);
  if (!projectId) return [];
  return projectOffers(reader, projectId).filter(({ raisedBy }) => raisedBy === runId).map(({ offer }) => offer);
}

export function readProjectRules(reader: SqlReader, projectId: string): ProjectRules {
  return { rules: activeRules(reader, projectId), offers: projectOffers(reader, projectId).map(({ offer }) => offer) };
}

function atLimit(reader: SqlReader, projectId: string): boolean {
  const count = reader.get<{ total: number }>("SELECT count(*) AS total FROM project_rule WHERE project_id=? AND state='active'", [projectId]);
  return (count?.total ?? 0) >= RULE_LIMIT;
}

function insertRule(tx: Tx, projectId: string, id: string, text?: string, command?: string): void {
  tx.run("INSERT INTO project_rule (project_id,id,state,text,command,rev) VALUES (?,?,?,?,?,1)",
    [projectId, id, text === undefined ? "dismissed" : "active", text ?? null, command ?? null]);
}

type RuleSaveError = "stale_revision" | "stale_offer" | "rule_limit" | "invalid_input";

function decideOffer(tx: Tx, projectId: string, id: string, hash: string, accept: boolean): RuleSaveError | undefined {
  const offer = projectOffers(tx, projectId).find(row => row.offer.id === id)?.offer;
  if (!offer || offer.hash !== hash) return "stale_offer";
  if (accept && atLimit(tx, projectId)) return "rule_limit";
  if (accept) cleanerOf(tx)?.guard(offer.command);
  insertRule(tx, projectId, id, accept ? offer.text : undefined, accept ? offer.command : undefined);
}

/** Вызывается внутри immediate: сверка предложения, предела и запись неделимы. */
export function saveProjectRule(tx: Tx, projectId: string, edit: RuleEdit, newId: () => string): RuleSaveError | undefined {
  switch (edit.action) {
    case "accept":
    case "dismiss":
      return decideOffer(tx, projectId, edit.id, edit.hash, edit.action === "accept");
    case "remove": {
      const updated = tx.run("UPDATE project_rule SET state='dismissed',text=NULL,command=NULL,rev=rev+1 WHERE project_id=? AND id=? AND rev=? AND state='active'",
        [projectId, edit.id, edit.rev]);
      return updated.changes ? undefined : "stale_revision";
    }
  }
  const clean = cleanerOf(tx);
  clean?.guard(edit.command);
  const text = ruleText.safeParse(clean?.text(edit.text) ?? edit.text).data;
  if (!text) return "invalid_input";
  if (edit.action === "add") {
    if (atLimit(tx, projectId)) return "rule_limit";
    insertRule(tx, projectId, newId(), text, edit.command);
    return undefined;
  }
  const updated = tx.run("UPDATE project_rule SET text=?,command=?,rev=rev+1 WHERE project_id=? AND id=? AND rev=? AND state='active'",
    [text, edit.command ?? null, projectId, edit.id, edit.rev]);
  return updated.changes ? undefined : "stale_revision";
}
