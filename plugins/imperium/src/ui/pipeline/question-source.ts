import type { Card, Waiting } from "./port.ts";

export function projectQuestion(waiting: Waiting): string | undefined {
  if (waiting.reason === "stage_ready" && typeof waiting.params?.questionsPath === "string") return "Ответьте на вопросы";
  if (waiting.reason === "result_ready" && waiting.actions?.includes("choose")) return "Выберите, что делать с идеей";
  return undefined;
}

// У итога и отклонённого плана пометка стоит на карточке, но решение принимает заявка.
export function runQuestion(card: Pick<Card,"state" | "waiting">, waiting?: Waiting | null) {
  return card.state === "waiting_owner" && !card.waiting &&
    (waiting?.reason === "result_ready" || waiting?.reason === "plan_rejected");
}
