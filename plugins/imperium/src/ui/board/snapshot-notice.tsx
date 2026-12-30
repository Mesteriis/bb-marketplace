// What the board read could not show as it is (T1519, item 4): numbers for the owner, never a silent gap.
import type { BoardNotice } from "../ports.ts";
import type { BoardTranslator } from "./card.tsx";

export function SnapshotNotice({ t, notice, shown }: { readonly t: BoardTranslator; readonly notice: BoardNotice | undefined; readonly shown: number }) {
  if (notice === undefined) return null;
  const { corruptTasks, corruptEvents, totalTasks } = notice;
  if (corruptTasks === 0 && corruptEvents === 0 && totalTasks === null) return null;
  return (
    <div data-part="snapshot" role="status">
      {corruptTasks === 0 ? null : <p>{t("board.notice.corruptTasks", { count: corruptTasks })}</p>}
      {corruptEvents === 0 ? null : <p>{t("board.notice.corruptEvents", { count: corruptEvents })}</p>}
      {totalTasks === null ? null : <p>{t("board.notice.truncated", { shown, total: totalTasks })}</p>}
    </div>
  );
}
