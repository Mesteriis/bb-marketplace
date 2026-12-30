import { planDiff, nextRevision } from "./plan-revision.ts";
import type { ChangePreview } from "../storage/applied-pipeline-change.ts";
import { readJson } from "../storage/pipeline-requirement-plan.ts";
import type { Tx } from "../storage/unit-of-work.ts";

interface Contract {
  readonly id: string;
  readonly campaignRev: number;
  readonly purpose: string;
  readonly scope_json: string;
  readonly exclusions_json: string;
  readonly acceptance_json: string;
}
interface Requirement {
  readonly id: string;
  readonly code: string;
  readonly text: string;
}
interface Stamp {
  readonly actor: string;
  readonly now: number;
  readonly newId: () => string;
}

function copyRequirements(tx: Tx, runId: string, oldId: string, id: string, by: Stamp, newText?: string) {
  const old = tx.all<Requirement>("SELECT id,code,text FROM requirement WHERE contract_rev_id = ? AND status = 'active' ORDER BY id", [oldId]);
  const next = old.map(row => ({ ...row, id: by.newId(), text: row.code === "R-1" && newText !== undefined ? newText : row.text }));
  tx.run("UPDATE requirement SET status = 'withdrawn', rev = rev + 1, updated_at = ? WHERE contract_rev_id = ? AND status = 'active'", [by.now, oldId]);
  for (const row of next) {
    tx.run(`INSERT INTO requirement (id,campaign_id,code,text,status,contract_rev_id,created_at,updated_at,created_by)
      VALUES (?,?,?,?,'active',?,?,?,?)`, [row.id, runId, row.code, row.text, id, by.now, by.now, by.actor]);
  }
  return { old, next };
}

export function recordDecision(tx: Tx, runId: string, changeId: string | null, kind: string, basis: string, by: Stamp) {
  const id = by.newId();
  tx.run(`INSERT INTO decision (id,campaign_id,kind,subject_json,basis,authorized_by,affected_json,decided_at,created_at,updated_at,created_by)
    VALUES (?,?,?,?,?,'user',?,?,?,?,?)`,
  [id, runId, kind, JSON.stringify({ changeId }), basis, JSON.stringify(changeId ? [changeId] : []), by.now, by.now, by.now, by.actor]);
  return id;
}

function baseAcceptance(tx: Tx, runId: string, scope: Record<string, unknown>, acceptance: readonly unknown[]) {
  if (Array.isArray(scope.base_acceptance)) return scope.base_acceptance;
  // В прежних редакциях условия требований накапливались. Начальные условия лежат перед первой правкой.
  const before = tx.get<{ acceptance_json: string }>(`SELECT c.acceptance_json FROM plan_revision p
    JOIN change_request r ON r.id=p.change_request_id AND r.state='applied'
    JOIN product_contract_revision c ON c.id=json_extract(p.diff_json,'$.from') AND c.campaign_id=p.campaign_id
    WHERE p.campaign_id=? ORDER BY p.rev_no LIMIT 1`, [runId]);
  const original = readJson(before?.acceptance_json);
  return Array.isArray(original) ? original : acceptance;
}

/** Прежняя редакция остаётся доступной в истории. Все ссылки переводятся той же транзакцией. */
export function reviseAcceptedContract(tx: Tx, runId: string,
  edit: { readonly changeId: string | null; readonly decision: string; readonly preview?: ChangePreview; readonly idea?: { title: string; goal: string } },
  by: Stamp) {
  const old = tx.get<Contract>(`SELECT p.*,c.rev AS campaignRev FROM campaign c JOIN product_contract_revision p ON p.id = c.contract_rev_id
    WHERE c.id = ? AND p.status = 'accepted'`, [runId]);
  const contract = nextRevision(tx, "product_contract_revision", runId);
  const plan = nextRevision(tx, "plan_revision", runId);
  const scope = readJson(old?.scope_json);
  const acceptance = readJson(old?.acceptance_json);
  if (!old || !contract || !plan || !scope || typeof scope !== "object" || Array.isArray(scope) || !Array.isArray(acceptance)) return undefined;
  const id = by.newId();
  const { old: before, next } = copyRequirements(tx, runId, old.id, id, by, edit.idea?.goal);
  const scenarios = "scenarios" in scope && Array.isArray(scope.scenarios) ? scope.scenarios : [];
  const checks = edit.preview?.requirements.flatMap(row =>
    row.check === null || row.expected === null ? [] : [`${row.id}: ${row.check} → ${row.expected}`]) ?? [];
  const base = edit.preview ? baseAcceptance(tx, runId, scope as Record<string, unknown>, acceptance) : undefined;
  tx.run("UPDATE product_contract_revision SET status = 'superseded' WHERE id = ?", [old.id]);
  tx.run(`INSERT INTO product_contract_revision
    (id,campaign_id,rev_no,purpose,scope_json,exclusions_json,acceptance_json,status,accepted_by_decision_id,created_at,updated_at,created_by)
    VALUES (?,?,?,?,?,?,?,'accepted',?,?,?,?)`, [id, runId, contract.revNo, edit.idea?.goal ?? old.purpose,
    JSON.stringify({ ...scope, ...(base === undefined ? {} : { base_acceptance: base }), requirements: next, change_request_id: edit.changeId, scenarios: edit.idea ? [edit.idea.title] : [...scenarios, ...edit.preview?.scenarios ?? []] }),
    old.exclusions_json, JSON.stringify(base === undefined ? acceptance : [...new Set([...base, ...checks])]), edit.decision, by.now, by.now, by.actor]);
  tx.run("INSERT INTO plan_revision (id,campaign_id,rev_no,change_request_id,diff_json,created_at,updated_at,created_by) VALUES (?,?,?,?,?,?,?,?)",
    [by.newId(), runId, plan.revNo, edit.changeId, JSON.stringify(planDiff(old.id, id, before.map(row => row.id), next.map(row => row.id))), by.now, by.now, by.actor]);
  tx.updateByRev({ table: "campaign", key: { column: "id", value: runId }, rev: old.campaignRev,
    set: { contract_rev_id: id, updated_at: by.now } });
  return id;
}
