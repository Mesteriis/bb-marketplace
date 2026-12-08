// Thread Images: finds the images an agent opened, whatever its provider, and serves them to the app.
import { access } from "node:fs/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { rpcContract, threadTag, type AgentMessage, type ReadImage } from "./contract.ts";
import { imageReadOf } from "./image-reads.ts";

// The most events bb returns in one page.
const PAGE = 100;
const SCANNED_EVENT_TYPES = ["item/started", "item/completed"] as const;
const PREVIEW_TTL_MS = 60 * 60 * 1000;
const PREVIEW_RENEW_MS = 5 * 60 * 1000;

interface Scan {
  lastSeq: number;
  reads: Omit<ReadImage, "url">[];
  messages: AgentMessage[];
}

const emptyScan = (): Scan => ({ lastSeq: 0, reads: [], messages: [] });

interface Preview {
  baseUrl: string;
  expiresAtMs: number;
}

/** False only when the file is gone; any other failure leaves the image to the browser to load. */
async function stillThere(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (cause) {
    return (cause as { code?: unknown }).code !== "ENOENT";
  }
}

function splitPath(path: string): { dir: string; name: string } {
  const slash = path.lastIndexOf("/");
  return { dir: slash <= 0 ? "/" : path.slice(0, slash), name: path.slice(slash + 1) };
}

/** The item an `item/started` or `item/completed` event carries, read defensively. */
function itemOf(row: { data?: unknown }): Record<string, unknown> | null {
  const item = (row.data as { item?: unknown } | undefined)?.item;
  return item !== null && typeof item === "object" ? (item as Record<string, unknown>) : null;
}

function turnOf(row: { scope?: unknown }): string | null {
  const turnId = (row.scope as { turnId?: unknown } | undefined)?.turnId;
  return typeof turnId === "string" ? turnId : null;
}

export default async function plugin(bb: BbPluginApi) {
  const scans = new Map<string, Scan>();
  const previews = new Map<string, Preview>();
  const scanning = new Map<string, {
    work: Promise<void>;
    request: { again: boolean; notify: boolean };
  }>();
  let disposed = false;

  /** Reads new starts/completions, and broadcasts any gallery change from a notification. */
  async function scanThread(threadId: string, fromNotification = false): Promise<void> {
    const running = scanning.get(threadId);
    if (running) {
      if (fromNotification) {
        running.request.again = true;
        running.request.notify = true;
      }
      return running.work;
    }

    const request = { again: false, notify: fromNotification };
    const work = (async () => {
      const scan = scans.get(threadId) ?? emptyScan();
      scans.set(threadId, scan);
      let changed = false;
      for (;;) {
        const rows = await bb.sdk.threads.events.list({
          threadId,
          types: [...SCANNED_EVENT_TYPES],
          order: "asc",
          afterSeq: String(scan.lastSeq),
          limit: String(PAGE),
        });
        for (const row of rows) {
          scan.lastSeq = Math.max(scan.lastSeq, Number(row.seq));
          const item = itemOf(row);
          if (item === null || typeof item.id !== "string") continue;
          if (row.type === "item/started" && item.type === "agentMessage") {
            scan.messages.push({ id: item.id, turnId: turnOf(row), startedAt: Number(row.createdAt) });
            // A new message takes the images read since the one before it, so they move above it.
            if (scan.reads.length > 0) changed = true;
            continue;
          }
          const read = row.type === "item/completed" ? imageReadOf(item) : null;
          if (read !== null && !scan.reads.some((known) => known.key === read.id)) {
            scan.reads.push({
              key: read.id,
              path: read.path,
              name: splitPath(read.path).name,
              turnId: turnOf(row),
              readAt: Number(row.createdAt),
            });
            changed = true;
          }
        }
        // A notification can arrive after this read took its snapshot.
        if (rows.length < PAGE && !request.again) break;
        request.again = false;
      }

      if (changed && request.notify && !disposed) bb.rpc.experimental_invalidate([threadTag(threadId)]);
    })();
    scanning.set(threadId, { work, request });
    try {
      await work;
    } finally {
      scanning.delete(threadId);
    }
  }

  async function previewOf(dir: string): Promise<Preview | null> {
    const cached = previews.get(dir);
    if (cached && cached.expiresAtMs - Date.now() > PREVIEW_RENEW_MS) return cached;
    try {
      const preview = await bb.sdk.files.createPreview({ rootPath: dir, ttlMs: PREVIEW_TTL_MS });
      previews.set(dir, preview);
      return preview;
    } catch (cause) {
      bb.log.warn(`cannot serve ${dir}: ${String(cause)}`);
      previews.delete(dir);
      return null;
    }
  }

  bb.rpc.register(rpcContract, {
    thread_images: async ({ threadId }) => {
      await scanThread(threadId);
      const scan = scans.get(threadId) ?? emptyScan();
      let expiresAtMs: number | null = null;
      const images: ReadImage[] = [];
      for (const read of scan.reads) {
        if (!(await stillThere(read.path))) continue;
        const { dir, name } = splitPath(read.path);
        const preview = await previewOf(dir);
        if (preview === null) continue;
        expiresAtMs = Math.min(expiresAtMs ?? Infinity, preview.expiresAtMs);
        // The read's key busts the browser cache: a file read again may have changed in between.
        const url = `${preview.baseUrl.replace(/\/$/, "")}/${encodeURIComponent(name)}?read=${encodeURIComponent(read.key)}`;
        images.push({ ...read, url });
      }
      return { images, messages: scan.messages, expiresAtMs };
    },
  });

  async function refreshThread(threadId: string): Promise<void> {
    try {
      await scanThread(threadId, true);
    } catch (error) {
      if (!disposed) bb.log.warn(`cannot refresh the thread image gallery: ${String(error)}`);
    }
  }

  bb.background.service("watch-images", {
    async start(signal) {
      if (signal.aborted) return;
      const unsubscribe = bb.sdk.subscribe({
        event: "thread:changed",
        callback: ({ id, changes, metadata }) => {
          if (!id || !scans.has(id) || !changes.includes("events-appended")) return;
          const eventTypes = metadata?.eventTypes;
          if (eventTypes?.length && !SCANNED_EVENT_TYPES.some((type) => eventTypes.includes(type))) return;
          return refreshThread(id);
        },
      });
      const unsubscribeConnection = bb.sdk.subscribe({
        event: "realtime:connection",
        async callback({ state }) {
          if (state !== "connected") return;
          for (const id of scans.keys()) {
            if (signal.aborted) break;
            await refreshThread(id);
          }
        },
      });
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      unsubscribeConnection();
      unsubscribe();
    },
  });

  bb.onDispose(() => {
    disposed = true;
    scans.clear();
    previews.clear();
  });
}
