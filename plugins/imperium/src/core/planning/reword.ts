// К8 (T1575, «Бэклог»): правка заявки, пока она идея. Работы по ней ещё не было — задач, плана и поручений нет, — поэтому
// черновик идеи можно переписать, принятая редакция остаётся в истории.
// Автором переписанного текста становится тот, кто его правил; правка одного названия автора текста не меняет.
import { recordDecision, reviseAcceptedContract } from "./apply-change.ts";
import { cleanerOf } from "../storage/sanitizer.ts";
import type { Tx } from "../storage/unit-of-work.ts";

export interface Reworded {
  readonly title: string;
  readonly goal: string;
}

interface Contract {
  readonly id: string;
  readonly scope: string;
  readonly status: string;
}

/** Всё, что читает текст заявки: кампания, требование `R-1`, назначение и снимок требований контракта. */
export function rewordIdea(tx: Tx, campaignId: string, input: Reworded, by: { readonly actor: string; readonly now: number; readonly newId: () => string }): void {
  if (tx.get("SELECT 1 AS x FROM task WHERE campaign_id = ?", [campaignId]) !== undefined) throw new Error("planning: правка заявки с задачами");
  const { title, goal } = cleanerOf(tx)?.text(input) ?? input;
  const campaign = tx.get<{ rev: number; title: string; goal: string | null }>("SELECT rev, title, goal FROM campaign WHERE id = ?", [campaignId])!;
  tx.updateByRev({ table: "campaign", key: { column: "id", value: campaignId }, rev: campaign.rev, set: { title, goal, updated_at: by.now } });
  if (title === campaign.title && goal === campaign.goal) return;
  const contract = tx.get<Contract>(
    `SELECT p.id, p.scope_json AS scope, p.status FROM campaign c JOIN product_contract_revision p ON p.campaign_id = c.id
      WHERE c.id = ? AND (p.id = c.contract_rev_id OR (c.contract_rev_id IS NULL AND p.status = 'draft'))`, [campaignId],
  )!;
  if (contract.status === "accepted") {
    const decision = recordDecision(tx, campaignId, null, "contract_reword", "Правка заявки до старта", by);
    if (!reviseAcceptedContract(tx, campaignId, { changeId: null, decision, idea: { title, goal } }, by)) {
      throw new Error("planning: не удалось записать редакцию заявки");
    }
    return;
  }
  if (goal !== campaign.goal) {
    tx.run("UPDATE requirement SET text = ?, created_by = ?, updated_at = ? WHERE contract_rev_id = ? AND code = 'R-1'", [goal, by.actor, by.now, contract.id]);
  }
  const scope = JSON.parse(contract.scope) as { requirements?: readonly { readonly code: string }[] };
  const requirements = scope.requirements?.map((one) => (one.code === "R-1" ? { ...one, text: goal } : one));
  tx.run("UPDATE product_contract_revision SET purpose = ?, scope_json = ?, updated_at = ? WHERE id = ?",
    [goal, JSON.stringify({ ...scope, scenarios: [title], ...(requirements === undefined ? {} : { requirements }) }), by.now, contract.id]);
  if (goal !== campaign.goal) tx.run("UPDATE product_contract_revision SET created_by = ? WHERE id = ?", [by.actor, contract.id]);
}
