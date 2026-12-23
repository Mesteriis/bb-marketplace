import type { HistoryPage } from "../core/contract.ts";
import { latestScrollThreshold } from "./history-scroll.ts";

const maxChats = 8;
const maxRows = 50;
const maxAgeMs = 120_000;
// A single line, its toolbar, padding and gap at the default text size.
const estimatedTextRowHeight = 72;

type RowSizes = { width: number; windowWidth: number; paneHeight: number; windowHeight: number; heights: Map<string, number> };
type LocalReader = (id: string) => Promise<HistoryPage | null>;

export function isTextPreview(messages: HistoryPage["messages"]) {
  return messages.every(row => row.text && !row.service && !row.albumId && !row.hasPhoto && !row.document
    && !row.collectionKind && !row.oneView && !row.voiceNote && !row.videoNote && !row.animation && !row.tgsSticker
    && !row.paidMedia && !row.linkPreview && !row.richMessage && !row.gameArtwork && !row.sharedStory);
}

/**
 * A read chat opens at its read position, normally one of the last messages: that place is in the
 * end of the history, so such a page can be shown from its end. An earlier one needs the whole page.
 */
export function opensAtEnd({ openAt, messages }: HistoryPage) {
  return !openAt || messages.slice(-3).some(({ id }) => id === openAt);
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
  const entries = new Map<string, { messages: HistoryPage["messages"]; expires: number; sizes?: RowSizes }>();
  // Only the current mouse press may hand its disk request to the click.
  // Never insert this unverified response into the memory cache.
  let pressed: {
    id: string; read: LocalReader; revision?: number; page: ReturnType<LocalReader>; timer: number;
  } | undefined;
  function cancelPress() {
    if (pressed) window.clearTimeout(pressed.timer);
    pressed = undefined;
  }
  function tail(messages: HistoryPage["messages"], viewportHeight: number, sizes: RowSizes | undefined, width?: number, paneHeight?: number) {
    const measured = sizes && sizes.width === width && sizes.windowWidth === window.innerWidth ? sizes : undefined;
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
      const { messages, sizes } = entry;
      return viewportHeight ? tail(messages, viewportHeight, sizes, width) : messages;
    },
    /** The end of a newer page that fills the pane, sized by the rows measured when the chat was last shown. */
    tail(id: string, messages: HistoryPage["messages"], viewportHeight: number, width?: number, paneHeight?: number) {
      return tail(messages, viewportHeight, entries.get(id)?.sizes, width, paneHeight);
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
    },
    forget(id: string) {
      if (pressed?.id === id) cancelPress();
      entries.delete(id);
    },
    remember(id: string, page: HistoryPage, now: number) {
      entries.delete(id);
      if (page.after || !opensAtEnd(page) || page.migration || page.unreadCount || !page.messages.length) return;
      const messages = page.messages.slice(-maxRows);
      if (messages.some(row => row.oneView || row.retained || row.pendingDelivery || row.failedDelivery)) return;
      entries.set(id, { messages, expires: now + maxAgeMs });
      if (entries.size > maxChats) entries.delete(entries.keys().next().value!);
    },
  };
}
