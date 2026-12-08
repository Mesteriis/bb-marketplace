// "Ждут ответа · N" in the composer's action row: opens and folds the zone above the composer, the
// same state the tabs at its top flip. Without open items there is no button.
import { memo } from "react";
import { useComposer } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { isActive, tabMode, zoneRows } from "./banner-logic";
import { ZONE_TEXT } from "./strings";
import { setTabOpen, useTabState } from "./tab-state";
import { useZoneViews } from "./use-zone";

/** Follows the composer for its thread id only; the body does not render on a keystroke. */
export function ZoneActionButton() {
  const composer = useComposer();
  return <ZoneActionButtonBody threadId={composer.scope.kind === "thread" ? composer.scope.threadId : null} />;
}

const ZoneActionButtonBody = memo(function ZoneActionButtonBody({ threadId }: { threadId: string | null }) {
  const { views } = useZoneViews(threadId);
  const tab = useTabState(threadId);
  if (threadId === null) return null;
  const rows = zoneRows(views, threadId);
  const waiting = rows.filter((row) => isActive(row.state)).length;
  if (waiting === 0) return null;
  const expanded = tabMode(rows, tab.open, Date.now()) === "expanded";
  return (
    <button
      type="button"
      aria-pressed={expanded}
      onClick={() => setTabOpen(threadId, !expanded)}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        expanded ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <Icon name="CircleQuestion" className="size-3.5" aria-hidden />
      {`${ZONE_TEXT.waiting} · ${waiting}`}
    </button>
  );
});
