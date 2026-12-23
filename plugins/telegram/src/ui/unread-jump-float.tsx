import { useLayoutEffect, useRef, type RefObject } from "react";
import { ArrowUp, LoaderCircle } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";

/**
 * «Jump to unread» over the top of the history: it takes no place in the column, so nothing moves when it
 * comes and goes, and it stays clear of the last message, the composer and «Jump to latest». The unread
 * divider can scroll under it; the button then stands just below the divider.
 */
export function UnreadJumpFloat({ chatId, list, divider: dividerId, rows, label, loading, disabled, onClick }: {
  /** The list, the unread divider and the number of rows: the place is looked for again only when they change. */
  chatId: string;
  list: RefObject<HTMLOListElement | null>;
  divider?: string;
  rows: number;
  label: string;
  loading: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const float = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const history = list.current;
    if (!history) return;
    // The float stands 8 px below the top and the button, 36 px tall, at its top: the float itself moves.
    const place = () => {
      const divider = history.querySelector(".mtg-unread-divider")?.getBoundingClientRect();
      const top = history.getBoundingClientRect().top;
      const under = divider && divider.bottom > top && divider.top < top + 44;
      if (under) float.current?.style.setProperty("--mtg-unread-jump-top", `${Math.round(divider.bottom - top + 4)}px`);
      else float.current?.style.removeProperty("--mtg-unread-jump-top");
    };
    place();
    history.addEventListener("scroll", place, { passive: true });
    // A resized panel or a row that grows as its photo arrives moves the divider without a scroll.
    const resized = typeof ResizeObserver === "function" ? new ResizeObserver(place) : undefined;
    for (const element of [history, ...Array.from(history.children)]) resized?.observe(element);
    return () => {
      history.removeEventListener("scroll", place);
      resized?.disconnect();
    };
  }, [chatId, dividerId, rows, list]);
  return <div ref={float} className="mtg-history-float mtg-history-float-top">
    <Button type="button" variant="secondary" size="icon" className="mtg-latest mtg-latest-icon"
      aria-label={label} disabled={disabled} onClick={onClick}>
      {loading ? <LoaderCircle size={16} aria-hidden="true" /> : <ArrowUp size={17} aria-hidden="true" />}
    </Button>
  </div>;
}
