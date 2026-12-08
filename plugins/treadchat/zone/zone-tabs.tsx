// The top of the zone: "Сообщение" | "Ждут ответа N", one row. "Сообщение" folds the zone,
// "Ждут ответа" opens it; the panel button at the right opens the selected row in the side panel.
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { ZONE_TEXT } from "./strings";

const FOCUS = "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export interface ZoneTabsProps {
  expanded: boolean;
  waiting: number;
  onMessage: () => void;
  onWaiting: () => void;
  onOpenPanel: (() => void) | null;
}

export function ZoneTabs({ expanded, waiting, onMessage, onWaiting, onOpenPanel }: ZoneTabsProps) {
  const tab = (on: boolean) =>
    cn(
      "-mb-px inline-flex items-center gap-[7px] border-b-2 px-3 pb-[9px] pt-2 text-[13px] transition-colors",
      on ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
      FOCUS,
    );
  return (
    <div role="tablist" aria-label={ZONE_TEXT.waiting} className={cn("flex items-center gap-0.5 px-2 pt-1.5", expanded && "border-b border-border")}>
      <button type="button" role="tab" aria-selected={!expanded} onClick={onMessage} className={tab(!expanded)}>
        <Icon name="MessageSquare" className="size-3.5" aria-hidden />
        {ZONE_TEXT.message}
      </button>
      <button type="button" role="tab" aria-selected={expanded} onClick={onWaiting} className={tab(expanded)}>
        <Icon name="CircleQuestion" className="size-3.5" aria-hidden />
        {ZONE_TEXT.waiting}
        {waiting === 0 ? null : <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">{waiting}</span>}
      </button>
      <span className="flex-1" />
      {onOpenPanel === null ? null : (
        <button
          type="button"
          aria-label={ZONE_TEXT.openPanel}
          title={ZONE_TEXT.openPanel}
          onClick={onOpenPanel}
          className={cn("mb-1 flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground", FOCUS)}
        >
          <Icon name="PanelRight" className="size-4" aria-hidden />
        </button>
      )}
    </div>
  );
}
