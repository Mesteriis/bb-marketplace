// К8 (T1575, contract.md «Run»): строка доски «кто кого ждёт». Обычный порядок плана не комментируется: называется
// только тот, кто задерживает других против хода — переделывается либо ждёт ответа владельца.

interface NotedCard {
  readonly cardId: string;
  readonly no: number;
  readonly state: string;
  readonly round: number;
  readonly after: readonly string[];
}

const numbers = (cards: readonly NotedCard[]): string => {
  const all = cards.map((card) => `№${card.no}`);
  return all.length === 1 ? all[0]! : `${all.slice(0, -1).join(", ")} и ${all.at(-1)}`;
};

/** Чем держит карточка; `null` — идёт своим ходом. */
function hold(card: NotedCard): string | null {
  if (card.state === "waiting_owner") return "вашего ответа по";
  return card.round > 1 && card.state !== "accepted" && card.state !== "cancelled" ? "доработки" : null;
}

export function runNote(cards: readonly NotedCard[]): string | null {
  const lines = [...cards].sort((a, b) => a.no - b.no).flatMap((held) => {
    const why = hold(held);
    const waiting = cards.filter((card) => card.state === "new" && card.after.includes(held.cardId)).sort((a, b) => a.no - b.no);
    return why === null || waiting.length === 0 ? [] : [`${numbers(waiting)} ${waiting.length === 1 ? "ждёт" : "ждут"} ${why} №${held.no}`];
  });
  return lines.length === 0 ? null : lines.join("; ");
}
