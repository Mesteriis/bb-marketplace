import { plural } from "../i18n/plural.ts";
import { words as w } from "../i18n/ru/pipeline.ts";
import type { Snapshot } from "./port.ts";

export function RunTidy({ data, pick }: { data: Snapshot; pick: (id: string) => void }) {
  const leftovers = data.run.leftovers ?? [];
  const cancelled = data.cards.filter((card) => {
    if (card.state !== "cancelled") return false;
    const history = card.attempts ?? data.attempts?.filter((row) => row.cardId === card.cardId);
    return history === undefined ? !!card.threadHistory?.length : history.some(({ threadRef }) => threadRef !== null);
  });
  return <>
    {leftovers.length > 0 && <section>
      <h3>{w.leftovers}</h3>
      <ul>{leftovers.map(({ cardId, no, path, files }) => <li key={JSON.stringify([cardId, path])}>
        <button type="button" onClick={() => pick(cardId)}>{w.numberedCard(no)}</button>
        {" · "}{files} {plural(files, ["файл", "файла", "файлов"])}{" · "}<span style={{ overflowWrap: "anywhere" }}>{path}</span>
      </li>)}</ul>
    </section>}
    {cancelled.length > 0 && <details>
      <summary>{w.closedCards}</summary>
      <ul>{cancelled.map((card) => <li key={card.cardId}>
        <button type="button" onClick={() => pick(card.cardId)}>{w.numberedCard(card.no)} · {card.title}</button>
      </li>)}</ul>
    </details>}
  </>;
}
