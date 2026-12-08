// The answer speed in the composer's bottom line. BB has no slot for it, so the
// figure is drawn by an app overlay that portals it into the right-hand group of
// the bottom line. If the footer cannot be found, nothing is drawn.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useComposers, useSdk, useSettings } from "@get-bb/plugin-sdk/app";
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

/** The input areas on screen. Only counted, never touched. */
function useComposerElements(): HTMLElement[] {
  const [elements, setElements] = useState<HTMLElement[]>([]);
  useEffect(() => {
    let frame = 0;
    const scan = () => {
      frame = 0;
      const found = Array.from(document.querySelectorAll<HTMLElement>("[data-follow-up-composer]"));
      setElements((previous) => (previous.length === found.length && previous.every((el, i) => el === found[i]) ? previous : found));
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(scan);
    };
    scan();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, []);
  return elements;
}

/** Keeps a container of ours at the start of this composer's bottom-line right group. */
function useFooterHost(composerEl: HTMLElement | null): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (composerEl === null) return;
    const box = document.createElement("span");
    box.setAttribute("data-mc-speed-slot", "");
    box.style.display = "contents";
    const observer = new MutationObserver(() => attach());
    const attach = () => {
      const slot = composerEl.querySelector<HTMLElement>(FOOTER_SLOT);
      if (slot === null) {
        if (box.parentElement !== null) box.remove();
        setHost(null);
        return;
      }
      if (box.parentElement !== slot) slot.prepend(box);
      const footer = slot.parentElement;
      if (footer !== null) observer.observe(footer, { childList: true });
      setHost(box);
    };
    // The footer is a direct child of the composer: watch it appear, and its own children.
    observer.observe(composerEl, { childList: true });
    attach();
    return () => {
      observer.disconnect();
      box.remove();
      setHost(null);
    };
  }, [composerEl]);
  return host;
}

function SpeedFooter({ threadId, running, composerEl }: { threadId: string; running: boolean; composerEl: HTMLElement }) {
  const speed = useSpeed(threadId, true) ?? NO_SPEED;
  const host = useFooterHost(composerEl);
  return host === null ? null : createPortal(<SpeedFigure speed={speed} running={running} />, host);
}

/**
 * Mounted once for the app. BB has no slot for the bottom line, and a composer action
 * would take one of the three places in the action row, so the overlay finds the
 * thread composer itself. The figure is drawn only when exactly one thread composer
 * and one input area are on screen: with two there is no way to tell which is which.
 */
export function SpeedOverlay() {
  const { values } = useSettings();
  const composers = useComposers().filter((c) => c.scope.kind === "thread");
  const elements = useComposerElements();
  if (!speedEnabled(values ?? {}) || composers.length !== 1 || elements.length !== 1) return null;
  const [composer] = composers;
  const scope = composer.scope;
  if (scope.kind !== "thread") return null;
  return <SpeedFooter threadId={scope.threadId} running={composer.isRunning} composerEl={elements[0]} />;
}
