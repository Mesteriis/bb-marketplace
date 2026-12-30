// Требования черновика контракта (P5-03, ТЗ R09): добавление. Отзыв — решением с основанием, `decisions.ts`.
import { z } from "zod";
import { appendEvent } from "../storage/journal.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { enterCampaign, eventOf, filled, parseCall, readRevision, refused, succeeded, type Caller } from "./contract.ts";
import { cleanerOf } from "../storage/sanitizer.ts";

const AddCall = z.object({
  ids: z.object({ id: filled }),
  input: z.strictObject({ draft_id: filled, code: filled, text: filled }),
});

export function addRequirement(tx: Tx, caller: Caller, ids: { readonly id: string }, input: unknown) {
  const call = parseCall(AddCall, caller, { ids, input });
  if (!call) return refused("invalid_payload");
  const { id } = call.ids;
  const { draft_id, code, text } = cleanerOf(tx)?.text(call.input) ?? call.input;
  const draft = readRevision(tx, draft_id);
  const gate = enterCampaign(tx, caller, () => draft?.campaign_id === caller.campaignId);
  if (!gate.ok) return gate;
  if (draft?.status !== "draft") return refused("immutable_revision");
  // Действующий код уникален во всей кампании, не только в черновике.
  const taken = tx.get("SELECT 1 AS x FROM requirement WHERE campaign_id = ? AND code = ? AND status = 'active'", [caller.campaignId, code]);
  if (taken) return refused("requirement_conflict");

  const campaignRev = gate.value.rev + 1;
  tx.updateByRev({ table: "campaign", key: { column: "id", value: caller.campaignId }, rev: gate.value.rev, set: { updated_at: caller.now } });
  tx.run(
    "INSERT INTO requirement (id, campaign_id, code, text, status, contract_rev_id, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)",
    [id, caller.campaignId, code, text, draft_id, caller.now, caller.now, caller.actor.id],
  );
  appendEvent(tx, eventOf(caller, "requirement.added", [
    { type: "campaign", id: caller.campaignId, rev: campaignRev }, { type: "requirement", id, rev: 1 },
  ], { draft_id, requirement_id: id, code }));
  return succeeded({ requirementId: id, campaignRev });
}
