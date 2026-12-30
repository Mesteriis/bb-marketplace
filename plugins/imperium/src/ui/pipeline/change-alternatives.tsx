import { useId, useState } from "react";
import type { ChangeAlternativesView } from "../../core/domain/pipeline-change-proposal.ts";
import type { PipelineChange } from "../../core/domain/pipeline-change.ts";
import { ChangePreview } from "./change-preview.tsx";
import type { Controls } from "./manage-menu.tsx";

export function ChangeAlternatives({ change, form, controls }: {
  change: PipelineChange; form: ChangeAlternativesView; controls: Controls;
}) {
  const name = useId();
  const [picked, choose] = useState<string>();
  const { alternatives, previewHash } = form;
  const shown = alternatives.find(({ id }) => id === (picked ?? form.recommendation));
  const decide = (optionId: "apply" | "reject") => controls.send({
    name: "change.decide", scope: { campaign: change.runId }, expectedRev: change.rev,
    payload: { id: change.id, previewHash, optionId, ...(optionId === "apply" ? { alternativeId: picked } : {}) },
  });
  const numbers = new Map(controls.data.cards.map((card) => [card.cardId, card.no]));
  return <section id="change-product-question" tabIndex={-1} aria-label="Решение по изменению заявки">
    <h3>Существенный выбор по изменению</h3>
    <p>{change.impact.text}</p>
    <div className="ip-question">
      <fieldset>
        <legend>Варианты для {form.affectedR.join(", ")}</legend>
        {alternatives.map(({ id, label, consequence }) => <label key={id}>
          <input type="radio" name={name} value={id} checked={id === picked} onChange={() => choose(id)} />
          {" "}{label}{id === form.recommendation ? " · рекомендуем" : ""}
          <small>{consequence}</small>
        </label>)}
      </fieldset>
    </div>
    <p>{form.why}</p>
    {shown && <ChangePreview change={{ ...change, impact: { ...change.impact, proposal: shown.preview } }}
      numbers={numbers} now={controls.data.now} />}
    <div className="ip-actions">
      <button className="ip-primary" disabled={controls.busy || !picked || change.impact.failure !== undefined}
        onClick={() => void decide("apply")}>Применить выбранное</button>
      <button disabled={controls.busy} onClick={() => void decide("reject")}>Оставить как было</button>
    </div>
  </section>;
}
