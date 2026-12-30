import { ChangeAlternatives } from "./change-alternatives.tsx";
import { CHANGE_REANALYSIS_EXHAUSTED } from "../../core/domain/pipeline-change.ts";
import { ChangePreview } from "./change-preview.tsx";
import { ChangeAlternativesView, ShownChangePreview } from "../../core/domain/pipeline-change-proposal.ts";
import type { Controls } from "./manage-menu.tsx";

export function ChangeDecision({ controls }: { controls: Controls }) {
  const change = controls.data.changes?.find(row => row.state === "awaiting_decision");
  const proposal = change?.impact.proposal;
  const form = ChangeAlternativesView.safeParse(proposal).data;
  if (change && form) return <ChangeAlternatives key={form.previewHash} change={change} form={form} controls={controls} />;
  const preview = ShownChangePreview.safeParse(proposal).data;
  if (!change || !preview) return null;
  const decide = (optionId: "apply" | "reject") => controls.send({
    name: "change.decide", scope: { campaign: change.runId }, expectedRev: change.rev,
    payload: { id: change.id, previewHash: preview.previewHash, optionId },
  });
  return <section aria-label="Решение по изменению заявки">
    <h3>Решение по изменению заявки</h3>
    <p>{change.impact.text}</p>
    {!change.impact.failure && <ChangePreview change={change} numbers={new Map(controls.data.cards.map(card => [card.cardId, card.no]))} now={controls.data.now} />}
    <div className="ip-actions">
    {change.impact.failure?.code !== CHANGE_REANALYSIS_EXHAUSTED && <button className="ip-primary" disabled={controls.busy || change.impact.failure !== undefined} onClick={() => void decide("apply")}>Применить</button>}
    <button disabled={controls.busy} onClick={() => void decide("reject")}>Оставить как было</button>
    </div>
  </section>;
}
