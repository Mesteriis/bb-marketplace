import type { HistoryPage } from "../core/contract.ts";

const maxChats = 8;
const maxRows = 50;
const maxAgeMs = 120_000;

type RowSizes = { width: number; windowWidth: number; heights: Map<string, number> };
type LocalReader = (id: string) => Promise<HistoryPage | null>;

export function isTextPreview(messages: HistoryPage["messages"]) {
  return messages.every(row => row.text && !row.service && !row.albumId && !row.hasPhoto && !row.document
    && !row.collectionKind && !row.oneView && !row.voiceNote && !row.videoNote && !row.animation && !row.tgsSticker
    && !row.paidMedia && !row.linkPreview && !row.richMessage && !row.gameArtwork && !row.sharedStory);
}

export function historyPreview(messages: HistoryPage["messages"], viewportHeight: number, heights?: ReadonlyMap<string, number>) {
  // Use the window as an upper bound without forcing layout on the history.
  // Reserve two extra rows beyond a screen of compact messages.
  let start = Math.max(0, messages.length - Math.ceil(viewportHeight / 56) - 2);
  if (heights) {
    let covered = 0;
    for (let i = messages.length - 1; i > start + 2; i--) {
      covered += heights.get(messages[i]!.id) ?? 0;
      if (covered >= viewportHeight) {
        start = i - 2;
        break;
      }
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
      if (!viewportHeight) return messages;
      return historyPreview(messages, viewportHeight,
        sizes && sizes.width === width && sizes.windowWidth === window.innerWidth ? sizes.heights : undefined);
    },
    measure(id: string, list: HTMLElement, width: number, changes: ResizeObserverEntry[]) {
      const entry = entries.get(id);
      if (!entry || !width) return;
      // Reuse the scroll observer's border boxes. Never keep DOM nodes or
      // measure nested album tiles as independent rows.
      if (entry.sizes?.width !== width || entry.sizes.windowWidth !== window.innerWidth) {
        entry.sizes = { width, windowWidth: window.innerWidth, heights: new Map(entry.messages.map(row => [row.id, 0])) };
      }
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
      if (page.after || page.openAt || page.migration || page.unreadCount || !page.messages.length) return;
      const messages = page.messages.slice(-maxRows);
      if (messages.some(row => row.oneView || row.retained || row.pendingDelivery || row.failedDelivery)) return;
      entries.set(id, { messages, expires: now + maxAgeMs });
      if (entries.size > maxChats) entries.delete(entries.keys().next().value!);
    },
  };
}
