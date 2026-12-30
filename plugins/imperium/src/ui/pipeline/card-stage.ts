import type { Card } from "./port.ts";

export type StageCard = Pick<Card, "state" | "waitingForSlot" | "waiting" | "round">;

export function boardStage(card: StageCard) {
  if (card.waiting) return "waiting_owner";
  if (card.state === "quality") return "commands";
  // startedAt уже задан при создании попытки, даже если BB ещё не дал автору место.
  if (card.state === "work" && card.round === 1 && card.waitingForSlot) return "new";
  return card.state === "rework" ? "work" : card.state;
}
