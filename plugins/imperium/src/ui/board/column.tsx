// One column of the board (screens.md §3.4). The DOM is bounded by a selection: the first cards in the card's order,
// their count out of all and a button for more (D497). Cards are of full height, so nothing is computed from pixels.
import type { ReactNode } from "react";
import type { BoardTask } from "../ports.ts";
import type { BoardTranslator } from "./card.tsx";

/** Cards a column shows at first and adds with each «more». */
export const PAGE = 50;

export function Column({ t, phase, title, heading: Heading, tasks, shown, tabbable, loading, onMore, card }: {
  readonly t: BoardTranslator;
  readonly phase: string;
  readonly title: string;
  readonly heading: "h3" | "h4";
  readonly tasks: readonly BoardTask[];
  readonly shown: number;
  /** The one card of the board that Tab reaches. */
  readonly tabbable: string | null;
  /** Nothing has answered yet: the column shows its shape only. */
  readonly loading: boolean;
  readonly onMore: () => void;
  readonly card: (task: BoardTask, tabbable: boolean) => ReactNode;
}) {
  const page = tasks.slice(0, shown);
  return (
    <section data-column={phase} aria-label={title}>
      <div data-part="lane-title">
        <Heading>{title}</Heading>
        {loading ? null : <span>{tasks.length}</span>}
      </div>
      {loading ? <><div data-part="skeleton" aria-hidden="true" /><div data-part="skeleton" aria-hidden="true" /></> : null}
      {page.map((task) => <div key={task.taskId} data-part="slot">{card(task, task.taskId === tabbable)}</div>)}
      {tasks.length <= PAGE ? null : <p data-part="note">{t("board.shown", { shown: page.length, total: tasks.length })}</p>}
      {tasks.length <= shown ? null : <button type="button" data-part="more" onClick={onMore}>{t("board.more")}</button>}
    </section>
  );
}
