import type { HistoryPage } from "../core/contract.ts";
import { latestScrollThreshold } from "./history-scroll.ts";

const maxChats = 8;
const maxRows = 50;
const maxAgeMs = 120_000;
// A single line, its toolbar, padding and gap at the default text size.
const estimatedTextRowHeight = 72;

type RowSizes = { width: number; windowWidth: number; paneHeight: number; windowHeight: number; heights: Map<string, number>;
  /** From the top of the read position to the end of the list, with the gaps and date lines between. */
  fromOpen?: number };
type Entry = { messages: HistoryPage["messages"]; openAt?: string; expires: number; sizes?: RowSizes };
type LocalReader = (id: string) => Promise<HistoryPage | null>;

export function isTextPreview(messages: HistoryPage["messages"]) {
  return messages.every(row => row.text && !row.service && !row.albumId && !row.hasPhoto && !row.document
    && !row.collectionKind && !row.oneView && !row.voiceNote && !row.videoNote && !row.animation && !row.tgsSticker
    && !row.paidMedia && !row.linkPreview && !row.richMessage && !row.gameArtwork && !row.sharedStory);
}

export function historyPreview(messages: HistoryPage["messages"], viewportHeight: number, heights?: ReadonlyMap<string, number>, paneHeight = 0) {
  // Without a measured pane, reserve two extra rows beyond a window of compact messages.
  let start = Math.max(0, messages.length - Math.ceil(viewportHeight / 56) - 2);
  if (heights) {
    const reserve = paneHeight ? 0 : 2;
    let covered = 0;
    for (let i = messages.length - 1; i > start + reserve; i--) {
      covered += heights.get(messages[i]!.id) ?? 0;
      // The first upward scroll must be able to leave the end of the history.
      if (paneHeight ? covered > paneHeight + latestScrollThreshold : covered >= viewportHeight) {
        start = i - reserve;
        break;
      }
    }
  } else if (paneHeight > 0) {
    // On a cache miss the pane is already on screen but its rows have never
    // been measured. Check the actual scroll range before the first paint.
    const count = Math.floor((paneHeight + latestScrollThreshold) / estimatedTextRowHeight) + 1;
    if (count < messages.length - start) {
      const tail = messages.slice(-count);
      if (isTextPreview(tail)) return tail;
    }
  }
  if (start <= 0) return messages;
  const album = messages[start]?.albumId;
  while (album && start > 0 && messages[start - 1]?.albumId === album) start--;
  return messages.slice(start);
}

// Display only. Never restore drafts, read cursors or pagination from a snapshot.
export function createLatestHistory() {
  const entries = new Map<string, Entry>();
  // Only the current mouse press may hand its disk request to the click.
  // Never insert this unverified response into the memory cache.
  let pressed: {
    id: string; read: LocalReader; revision?: number; page: ReturnType<LocalReader>; timer: number;
  } | undefined;
  function cancelPress() {
    if (pressed) window.clearTimeout(pressed.timer);
    pressed = undefined;
  }
  function measuredAt(sizes: RowSizes | undefined, width?: number) {
    return sizes && sizes.width === width && sizes.windowWidth === window.innerWidth ? sizes : undefined;
  }
  // A read chat opens with its read position at the top of the pane; the scroll observer then takes it to
  // the bottom when no more than its threshold is left below. Only such a chat may show its end first.
  function opensAtBottom(entry: Entry | undefined, { messages, openAt }: Pick<HistoryPage, "messages" | "openAt">,
    viewportHeight: number, width?: number) {
    const measured = measuredAt(entry?.sizes, width);
    const start = messages.findIndex(({ id }) => id === openAt);
    // The measured distance holds only for the same position with the same rows after it.
    if (!entry || start < 0 || entry.openAt !== openAt || entry.messages.at(-1)!.id !== messages.at(-1)!.id
      || !measured || measured.windowHeight !== viewportHeight || measured.fromOpen === undefined
      || !messages.slice(start).every(({ id }) => measured.heights.get(id))) return false;
    return measured.fromOpen <= measured.paneHeight + latestScrollThreshold;
  }
  function tail(messages: HistoryPage["messages"], viewportHeight: number, sizes: RowSizes | undefined, width?: number, paneHeight?: number) {
    const measured = measuredAt(sizes, width);
    return historyPreview(messages, viewportHeight, measured?.heights,
      measured?.windowHeight === viewportHeight ? measured.paneHeight : paneHeight);
  }
  return {
    cancelPress,
    press(id: string, read: LocalReader, revision?: number) {
      cancelPress();
      pressed = { id, read, revision, page: read(id).catch(() => null), timer: window.setTimeout(cancelPress, 1000) };
    },
    readLocal(id: string, read: LocalReader, revision?: number) {
      const current = pressed;
      cancelPress();
      return current?.id === id && current.read === read && current.revision === revision
        ? current.page : read(id).catch(() => null);
    },
    get(id: string, now: number, viewportHeight?: number, width?: number) {
      const entry = entries.get(id);
      if (!entry || now >= entry.expires) return;
      const { messages, openAt, sizes } = entry;
      if (!viewportHeight) return messages;
      if (openAt && !opensAtBottom(entry, entry, viewportHeight, width)) return;
      return tail(messages, viewportHeight, sizes, width);
    },
    /** The end of a newer page that fills the pane, sized by the rows measured when the chat was last shown. */
    tail(id: string, page: HistoryPage, viewportHeight: number, width?: number, paneHeight?: number) {
      const entry = entries.get(id);
      if (page.openAt && !opensAtBottom(entry, page, viewportHeight, width)) return page.messages;
      return tail(page.messages, viewportHeight, entry?.sizes, width, paneHeight);
    },
    measure(id: string, list: HTMLElement, width: number, changes: ResizeObserverEntry[]) {
      const entry = entries.get(id);
      if (!entry || !width) return;
      // Reuse the scroll observer's border boxes. Never keep DOM nodes or
      // measure nested album tiles as independent rows.
      if (entry.sizes?.width !== width || entry.sizes.windowWidth !== window.innerWidth) {
        entry.sizes = { width, windowWidth: window.innerWidth, paneHeight: 0, windowHeight: 0,
          heights: new Map(entry.messages.map(row => [row.id, 0])) };
      }
      entry.sizes.paneHeight = list.clientHeight;
      entry.sizes.windowHeight = window.innerHeight;
      const { heights } = entry.sizes;
      for (const { target, borderBoxSize } of changes) {
        if (target.parentElement !== list) continue;
        const key = target.getAttribute("data-message-id");
        const height = borderBoxSize?.[0]?.blockSize;
        if (key && heights.has(key)) heights.set(key, height && Number.isFinite(height) && height > 0 ? height : 0);
      }
      if (entry.openAt) {
        const row = list.querySelector(`:scope [data-message-id="${entry.openAt}"]`);
        entry.sizes.fromOpen = row ? list.scrollHeight - list.scrollTop
          - (row.getBoundingClientRect().top - list.getBoundingClientRect().top) : undefined;
      }
    },
    forget(id: string) {
      if (pressed?.id === id) cancelPress();
      entries.delete(id);
    },
    remember(id: string, page: HistoryPage, now: number) {
      entries.delete(id);
      if (page.after || page.migration || page.unreadCount || !page.messages.length) return;
      const messages = page.messages.slice(-maxRows);
      if (messages.some(row => row.oneView || row.retained || row.pendingDelivery || row.failedDelivery)) return;
      entries.set(id, { messages, openAt: page.openAt, expires: now + maxAgeMs });
      if (entries.size > maxChats) entries.delete(entries.keys().next().value!);
    },
  };
}
