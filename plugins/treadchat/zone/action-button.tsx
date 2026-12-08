// An icon with the count of open items in the composer's action row: opens and folds the zone above the composer, the
// same state the tabs at its top flip. The count badge sits inside the button's box (BB's action row clips what leaves it). Without open items there is no button.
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
  const label = `${ZONE_TEXT.waiting}: ${waiting}`;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-label={label}
      title={label}
      onClick={() => setTabOpen(threadId, !expanded)}
      className={cn(
        "relative flex size-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        expanded ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <Icon name="CircleQuestion" className="size-4 -translate-x-0.5 translate-y-0.5" aria-hidden />
      <span data-count-badge className="absolute right-0 top-0 flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-primary px-[3px] text-[10px] font-bold leading-none tabular-nums text-primary-foreground">
        {waiting > 9 ? "9+" : waiting}
      </span>
    </button>
  );
});
