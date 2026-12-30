import { useState } from "react";
import { Decision } from "../kit/decision.tsx";
import { errors, cardReason, words as w } from "../i18n/ru/pipeline.ts";
import type { Card, Draft } from "./port.ts";

function retryAction(waiting: Card["waiting"]) {
  if (waiting?.actions.includes("show_as_is")) return [w.repeatCheck, w.retryStep];
  switch (waiting?.reason) {
    case "limit_cards": return [w.retry, w.raiseLimit];
    case "reconcile_question": return [w.retry, w.retryAcceptance];
    case "run_stalled": return [w.tryAgain, "Надзор повторно проверит заявку."];
    case "step_refused": return [w.tryAgain, w.retryRefused];
    case "report_blocked":
    case "thread_failed": return [w.restart, w.restartHint];
    case "silent":
    case "permission_pending": return [w.continueWaiting, w.sameAttempt];
    default: return [w.repeatCheck, w.retryStep];
  }
}

type ModelOffer = NonNullable<Card["modelOffer"]>;
type RepeatableCard = Pick<Card, "cardId" | "rev" | "waiting" | "no" | "title" | "modelOffer" | "modelOfferRefusal">;
type Confirmation = { card: RepeatableCard; model?: ModelOffer };
const modelLabel = (model: ModelOffer) => `Продолжить на ${model.modelId}`;

function changedModel(model: ModelOffer | undefined, offer: ModelOffer | undefined): boolean {
  if (!model) return false;
  return !offer || model.modelId !== offer.modelId || model.providerId !== offer.providerId;
}

function confirmationState(card: RepeatableCard, shown: Confirmation | undefined, busy: boolean) {
  if (!shown) return { changed: false, stale: false, modelChanged: false, disabled: true };
  const previous = shown.card;
  const changed = previous.waiting?.reason !== card.waiting?.reason || previous.waiting?.since !== card.waiting?.since;
  const stale = changed || previous.rev !== card.rev;
  const modelChanged = changedModel(shown.model, card.modelOffer);
  return { changed, stale, modelChanged, disabled: busy || stale || modelChanged };
}

function ModelRefusal({ reason }: { reason: Card["modelOfferRefusal"] }) {
  if (!reason) return null;
  return <p>{reason === "verifier_same_model"
    ? "Модель из последней версии совпадает с моделью другой стороны проверки. Выберите для роли другую модель в «Конвейеры» и опубликуйте версию."
    : "В «Конвейеры» укажите доступную модель для этой роли и опубликуйте новую версию."}</p>;
}

export function RepeatCard({ card, runId, busy, send }: {
  card: RepeatableCard;
  runId: string; busy: boolean; send: (draft: Draft) => Promise<unknown>;
}) {
  const [shown, show] = useState<Confirmation>();
  const [failed, fail] = useState(false);
  const [retry, hint] = retryAction(card.waiting);
  const model = shown?.model;
  const label = model ? modelLabel(model) : retry;
  const { changed, stale, modelChanged, disabled } = confirmationState(card, shown, busy);

  function open(model?: ModelOffer) {
    fail(false);
    show(model ? { card, model } : { card });
  }

  async function submit() {
    fail(false);
    if (disabled) return;
    try {
      if (await send({ name: "pipeline.run.repeat", scope: { campaign: runId }, expectedRev: card.rev,
        payload: { card_id: card.cardId, ...(model ? { model: { model_id: model.modelId, provider_id: model.providerId } } : {}) } })) show(undefined);
      else fail(true);
    } catch {
      fail(true);
    }
  }
  return <>
    <button disabled={busy} onClick={() => open()}>{retry}</button>
    {card.modelOffer && <button disabled={busy} onClick={() => open(card.modelOffer)}>{modelLabel(card.modelOffer)}</button>}
    <ModelRefusal reason={card.modelOfferRefusal}/>
    {shown && <Decision title={label} onClose={() => { if (!busy) show(undefined); }}>
      <b>№{card.no} · {card.title}</b>
      <p>{model ? "Карточка продолжится на модели вне закреплённой версии заявки." : hint}</p>
      {modelChanged && <p role="alert">Предложение модели изменилось. Откройте вопрос заново.</p>}
      {stale && <p role="alert">{changed ? w.questionChanged : w.cardChanged} {card.waiting && cardReason(card.waiting.reason)}
        <button disabled={busy} onClick={() => open(model)}>{errors.confirm}</button></p>}
      {failed && <p role="alert">Не удалось повторить.</p>}
      <div data-part="actions">
        <button disabled={busy} onClick={() => show(undefined)}>{w.cancel}</button>
        <button className="ip-primary" disabled={disabled} onClick={() => void submit()}>{label}</button>
      </div>
    </Decision>}
  </>;
}
