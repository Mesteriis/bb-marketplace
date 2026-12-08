// The right column of the tab: the selected row. A short question is answered here; the
// rest opens in the side panel. Answers are staged into the draft, never sent.
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { AnswerQuestion } from "./answer-question";
import { firstLine, type ZoneRow } from "./banner-logic";
import { answersInPlace } from "./question-logic";
import { threadElsewhere } from "./schema";
import { ZONE_TEXT } from "./strings";
import type { StoredView } from "./store";
import { TONE_CLASS } from "./view-panel";

export interface ZoneDetailProps {
  row: ZoneRow;
  threadId: string;
  onOpenPanel: (row: ZoneRow) => void;
  onGoToThread: (threadId: string) => void;
  onUpdated: (stored: StoredView) => void;
}

export function ZoneDetail({ row, threadId, onOpenPanel, onGoToThread, onUpdated }: ZoneDetailProps) {
  const { item, state, view } = row;
  const elsewhere = threadElsewhere(item, threadId);
  const finished = state === "done" || state === "dismissed";
  const summary = firstLine(item.summary);
  const result = view.items[item.id]?.result;
  const inPlace = !finished && elsewhere === null && answersInPlace(item);
  return (
    <div className="max-h-[min(34rem,60vh)] min-h-0 min-w-0 overflow-y-auto px-5 py-4">
      <h3 className="text-[15px] font-semibold leading-snug text-foreground">{item.title}</h3>
      {summary === "" ? null : <p className="mt-1 text-[13px] leading-5 text-muted-foreground">{summary}</p>}
      {item.badges.length === 0 ? null : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {item.badges.map((badge) => (
            <span key={badge.label} className={cn("rounded border px-1.5 text-[11px] leading-4", TONE_CLASS[badge.tone])}>
              {badge.label}
            </span>
          ))}
        </div>
      )}
      <div className="mt-[18px]">
        {finished ? (
          <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
            <Icon name="Check" className="size-4" aria-hidden />
            {state === "dismissed" ? ZONE_TEXT.dismissed : ZONE_TEXT.groups.answered}
            {result === null || result === undefined ? "" : ` · ${result.label}`}
          </p>
        ) : elsewhere !== null ? (
          <Button size="sm" variant="outline" onClick={() => onGoToThread(elsewhere)}>
            Открыть тред
          </Button>
        ) : inPlace ? (
          <AnswerQuestion threadId={threadId} stored={view} item={item} state={state} onUpdated={onUpdated} hideDraftNote />
        ) : (
          <Button size="sm" variant="outline" onClick={() => onOpenPanel(row)}>
            <Icon name="PanelRight" aria-hidden />
            {ZONE_TEXT.openPanel}
          </Button>
        )}
      </div>
    </div>
  );
}
