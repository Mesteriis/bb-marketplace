// Отзыв требования из черновика контракта (P5-03): решение с основанием. Строка требования не удаляется никогда.
// Отзыв требования принятого контракта здесь закрыт: это изменение принятого плана (P5-05).
import { z } from "zod";
import { appendEvent } from "../storage/journal.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { enterCampaign, eventOf, filled, OWNER_KIND, parseCall, readRevision, refused, succeeded, type Caller, type Refusal } from "./contract.ts";
import { cleanerOf } from "../storage/sanitizer.ts";

const WithdrawCall = z.object({
  ids: z.object({ decisionId: filled }),
  input: z.strictObject({ draft_id: filled, requirement_id: filled, basis: filled }),
});

interface Requirement {
  readonly campaign_id: string;
  readonly contract_rev_id: string | null;
  readonly status: string;
  readonly rev: number;
}

/** Строка 9: цель отзыва — и названный черновик, и ревизия самого требования. Чужое этому черновику — не отзывается. */
function targetRefusal(reader: SqlReader, draftStatus: string | undefined, draftId: string, revisionId: string | null): Refusal | undefined {
  if (draftStatus !== "draft") return "immutable_revision";
  if (revisionId === draftId) return undefined;
  const status = revisionId === null ? undefined : readRevision(reader, revisionId)?.status;
  return status === "accepted" || status === "superseded" ? "immutable_revision" : "scope_mismatch";
}

export function withdrawRequirement(tx: Tx, caller: Caller, ids: { readonly decisionId: string }, input: unknown) {
  const call = parseCall(WithdrawCall, caller, { ids, input });
  if (!call) return refused("invalid_payload");
  const { decisionId } = call.ids;
  const { draft_id, requirement_id, basis } = cleanerOf(tx)?.text(call.input) ?? call.input;
  const draft = readRevision(tx, draft_id);
  const requirement = tx.get<Requirement>("SELECT campaign_id, contract_rev_id, status, rev FROM requirement WHERE id = ?", [requirement_id]);
  const gate = enterCampaign(tx, caller, () => draft?.campaign_id === caller.campaignId && requirement?.campaign_id === caller.campaignId);
  if (!gate.ok) return gate;
  const authorizedBy = caller.actor.kind;
  if (authorizedBy !== OWNER_KIND) return refused("owner_required");
  // `enterCampaign` пропустил только существующее требование этой кампании.
  const { contract_rev_id, status, rev } = requirement!;
  const target = targetRefusal(tx, draft?.status, draft_id, contract_rev_id);
  if (target) return refused(target);
  if (status !== "active") return refused("requirement_conflict");

  const campaignRev = gate.value.rev + 1;
  tx.updateByRev({ table: "campaign", key: { column: "id", value: caller.campaignId }, rev: gate.value.rev, set: { updated_at: caller.now } });
  tx.updateByRev({ table: "requirement", key: { column: "id", value: requirement_id }, rev, set: { status: "withdrawn", updated_at: caller.now } });
  tx.run(
    `INSERT INTO decision (id, campaign_id, kind, subject_json, basis, authorized_by, affected_json, decided_at, created_at, updated_at, created_by)
      VALUES (?, ?, 'requirement_withdraw', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [decisionId, caller.campaignId, JSON.stringify({ draft_id, requirement_id }), basis, authorizedBy, JSON.stringify([requirement_id]),
      caller.now, caller.now, caller.now, caller.actor.id],
  );
  appendEvent(tx, eventOf(caller, "requirement.withdrawn", [
    { type: "campaign", id: caller.campaignId, rev: campaignRev }, { type: "requirement", id: requirement_id, rev: rev + 1 },
    { type: "decision", id: decisionId, rev: 1 },
  ], { draft_id, requirement_id, decision_id: decisionId }));
  return succeeded({ requirementId: requirement_id, decisionId, campaignRev });
}
