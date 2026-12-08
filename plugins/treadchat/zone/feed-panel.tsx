// The side panel's default view: a feed of what still waits for the owner, titles only, no answer
// forms. A question the zone above the composer answers in place opens there; a blocking one is
// answered in BB's card in the chat, so the feed only says so; anything else (a design pick, a draft,
// a list of tasks, evidence, a long question) opens its full view in the panel.
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { answersInZone, rowKey, type ZoneRow } from "./banner-logic";
import { ZONE_TEXT } from "./strings";

export interface FeedPanelProps {
  rows: readonly ZoneRow[];
  threadId: string;
  /** A question answered in the zone above the composer. */
  onOpenInZone: (row: ZoneRow) => void;
  /** An item worked in the panel's full view. */
  onOpenInPanel: (row: ZoneRow) => void;
}

const clock = (iso: string): string => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : at.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

export function FeedPanel({ rows, threadId, onOpenInZone, onOpenInPanel }: FeedPanelProps) {
  if (rows.length === 0) return <div className="px-4 py-6 text-sm text-muted-foreground">{ZONE_TEXT.feedEmpty}</div>;
  return (
    <div className="h-full min-h-0 overflow-y-auto px-2 py-3">
      <h2 className="px-2 pb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{ZONE_TEXT.feedTitle}</h2>
      <ul className="flex flex-col gap-0.5">
        {rows.map((row) => {
          const inZone = answersInZone(row, threadId);
          const at = clock(row.view.publishedAt);
          const content = (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-foreground">{row.item.title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[row.view.view.title, at, row.waiting ? ZONE_TEXT.answerInChat : ""].filter((part) => part !== "").join(" · ")}
                </span>
              </span>
              {row.waiting ? null : <Icon name={inZone ? "MessageSquare" : "PanelRight"} className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
            </>
          );
          return (
            <li key={rowKey(row)} data-item={rowKey(row)}>
              {row.waiting ? (
                // Answered in the chat's card: nothing here to click.
                <div className="flex items-center gap-2 rounded-md px-2 py-1.5">{content}</div>
              ) : (
                <button
                  type="button"
                  onClick={() => (inZone ? onOpenInZone(row) : onOpenInPanel(row))}
                  className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring")}
                >
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
