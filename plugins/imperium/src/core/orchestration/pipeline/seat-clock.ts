import { isSuccess } from "../../domain/vocab.ts";
import { takesSeat, type CardFacts } from "./advance.ts";

function currentSubject(card: CardFacts, work: ReadonlyMap<string, CardFacts>): boolean {
  if (card.subject_task_id === null) return true;
  const subject = work.get(card.subject_task_id);
  if (subject === undefined) return false;
  return card.kind === "verify" ? card.round === subject.round : card.round >= subject.round;
}

/** Для часов важен только последний неснятый круг каждого места и его незакрытая работа. */
export function currentCardsForClock(cards: readonly CardFacts[]): ReadonlyMap<string, CardFacts> {
  const latest = new Map<string, CardFacts>();
  for (const card of cards) {
    if (card.phase === "cancelled" || card.phase === "archived") continue;
    const key = JSON.stringify([card.stage_key, card.kind, card.plan_key, card.subject_task_id, card.step]);
    if ((latest.get(key)?.round ?? 0) < card.round) latest.set(key, card);
  }
  const open = new Map([...latest.values()].filter((card) => !isSuccess(card.phase)).map((card) => [card.task_id, card]));
  return new Map([...open].filter(([, card]) => currentSubject(card, open)));
}

export const workingForClock = (card: CardFacts): boolean =>
  takesSeat(card) || card.turnActive || Object.values(card.runs).includes("running");
