// The answer speed in the composer's bottom line. BB has no slot for it, so the
// figure is registered as a composer action (the supported API); the action draws
// nothing in the action row and portals the figure into the right-hand group of
// the bottom line instead. If the footer cannot be found, nothing is drawn.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useComposer, useSdk, useSettings } from "@get-bb/plugin-sdk/app";
import { SPEED_EVENT_TYPES, SpeedMeter, type Speed, type SpeedEvent } from "../../core/speed";
import { speedEnabled } from "../../core/settings";
import { SpeedFigure } from "../../ui/speed-figure";

const RATIOS_KEY = "plan-progress:tokens-per-char";
const NO_SPEED: Speed = { rate: null, exact: false, live: false };
// the most bb hands out per request
const PAGE = 100;
const FOOTER_SLOT = "[data-follow-up-composer-footer] > div:last-of-type";

function loadRatios(): number[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RATIOS_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((r): r is number => typeof r === "number") : [];
  } catch {
    return [];
  }
}

function saveRatios(ratios: number[]): void {
  try {
    localStorage.setItem(RATIOS_KEY, JSON.stringify(ratios));
  } catch {
    // private mode or no storage: the ratio is learned again
  }
}

/** The open thread's answer speed, read from its event log as events land. */
function useSpeed(threadId: string | null, enabled: boolean): Speed | null {
  const sdk = useSdk();
  const [speed, setSpeed] = useState<Speed | null>(null);
  useEffect(() => {
    setSpeed(null);
    if (threadId === null || !enabled) return;
    const meter = new SpeedMeter(loadRatios());
    const types = SPEED_EVENT_TYPES as unknown as Parameters<typeof sdk.threads.events.list>[0]["types"];
    const abort = new AbortController();
    let cursor: number | null = null;
    let busy = false;
    let again = false;
    const take = (rows: SpeedEvent[]) => {
      const learned = meter.learned().join();
      for (const row of rows) {
        meter.feed(row);
        cursor = Math.max(cursor ?? 0, row.seq);
      }
      if (meter.learned().join() !== learned) saveRatios(meter.learned());
    };
    // one request at a time; events landing meanwhile ask for one more after it
    const pull = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        do {
          again = false;
          if (cursor === null) {
            // the latest stretch of the log: the turn under way and the minute before it
            const rows = (await sdk.threads.events.list({ threadId, types, order: "desc", limit: String(PAGE), signal: abort.signal })) as SpeedEvent[];
            take([...rows].reverse());
            cursor ??= 0;
          } else {
            let rows: SpeedEvent[];
            do {
              rows = (await sdk.threads.events.list({ threadId, types, afterSeq: String(cursor), limit: String(PAGE), signal: abort.signal })) as SpeedEvent[];
              take(rows);
            } while (rows.length === PAGE);
          }
          if (!abort.signal.aborted) setSpeed(meter.speed());
        } while (again && !abort.signal.aborted);
      } catch {
        // a failed read waits for the next events
      } finally {
        busy = false;
      }
    };
    void pull();
    const unsubscribe = sdk.subscribe({
      event: "thread:changed",
      threadId,
      callback: (change) => {
        if (change.changes.includes("events-appended")) void pull();
      },
    });
    return () => {
      abort.abort();
      unsubscribe();
    };
  }, [sdk, threadId, enabled]);
  return speed;
}

/** Keeps a container of ours at the start of this composer's bottom-line right group. */
function useFooterHost(anchor: React.RefObject<HTMLElement | null>, enabled: boolean): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const anchorEl = anchor.current;
    const composerEl = anchorEl?.closest<HTMLElement>("[data-follow-up-composer]");
    if (!enabled || !anchorEl || !composerEl) return;
    // The action's own wrapper adds a gap to the row for nothing; collapse it.
    const wrapper = anchorEl.closest<HTMLElement>("[data-plugin-composer-action]");
    const previousDisplay = wrapper?.style.display ?? "";
    if (wrapper) wrapper.style.display = "none";
    const box = document.createElement("span");
    box.setAttribute("data-mc-speed-slot", "");
    box.style.display = "contents";
    const attach = () => {
      const slot = composerEl.querySelector<HTMLElement>(FOOTER_SLOT);
      if (slot === null) {
        if (box.parentElement !== null) box.remove();
        setHost(null);
        return;
      }
      if (box.parentElement !== slot) slot.prepend(box);
      setHost(box);
    };
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(composerEl, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      box.remove();
      setHost(null);
      if (wrapper) wrapper.style.display = previousDisplay;
    };
  }, [anchor, enabled]);
  return host;
}

export function SpeedFooterItem() {
  const composer = useComposer();
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const { values } = useSettings();
  const enabled = speedEnabled(values ?? {});
  const speed = useSpeed(threadId, enabled) ?? NO_SPEED;
  const anchor = useRef<HTMLSpanElement>(null);
  const host = useFooterHost(anchor, enabled && threadId !== null);
  return (
    <>
      <span ref={anchor} data-mc-speed-anchor="" style={{ display: "none" }} />
      {host !== null ? createPortal(<SpeedFigure speed={speed} running={composer.isRunning} />, host) : null}
    </>
  );
}
