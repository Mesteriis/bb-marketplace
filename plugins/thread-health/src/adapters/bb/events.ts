// Reads thread events through the SDK and keeps only what the core needs:
// numbers and short markers for the diagnosis, plain text for the digest.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { DigestEntry } from "../../core/digest.ts";
import type { ThreadEventLite } from "../../core/types.ts";

type EventsArea = BbPluginApi["sdk"]["threads"]["events"];
export type EventRow = Awaited<ReturnType<EventsArea["list"]>>[number];

const TAIL_TYPES = [
  "turn/started",
  "turn/completed",
  "provider/error",
  "item/started",
  "thread/contextWindowUsage/updated",
  "thread/compacted",
] as const;
const DIGEST_TYPES = ["item/started", "item/completed", "provider/error", "turn/completed"] as const;

const TAIL_PAGE = 50;
const TAIL_MAX_EVENTS = 400;
// The critical-context rule needs a compaction up to four turns back to be visible.
const TAIL_MAX_TURNS = 5;
const DIGEST_PAGE = 20;
const DIGEST_MAX_ENTRIES = 400;
const SHRUNK_PAGES = [10, 2];

export function toLite(event: EventRow): ThreadEventLite | null {
  const base = { seq: event.seq, type: event.type, createdAt: event.createdAt };
  switch (event.type) {
    case "turn/started":
    case "thread/compacted":
      return base;
    // The user's own message starts the turn; the slow-start sign measures the wait for the agent.
    case "item/started":
      return event.data.item.type === "userMessage" ? null : base;
    case "turn/completed":
      return { ...base, turnStatus: event.data.status };
    case "provider/error": {
      const category = event.data.errorInfo?.category;
      return category === undefined ? base : { ...base, errorCategory: category };
    }
    case "thread/contextWindowUsage/updated": {
      const usage = event.data.contextWindowUsage;
      const used = usage.usedTokens ?? usage.snapshot?.usedTokens ?? null;
      const window = usage.modelContextWindow ?? usage.snapshot?.contextWindowTokens ?? null;
      return {
        ...base,
        ...(used === null ? {} : { usedTokens: used }),
        ...(window === null ? {} : { windowTokens: window }),
      };
    }
    default:
      return null;
  }
}

interface DigestItem {
  /** Started and completed events of one item share the id. */
  id: string;
  completed: boolean;
  seq: number;
  entry: DigestEntry;
}

function userText(content: readonly { type: string; text?: string }[]): string {
  return content
    .map((part) => {
      if (part.type === "text") return part.text ?? "";
      return part.type === "localFile" ? "[файл]" : "[изображение]";
    })
    .join("\n");
}

function digestItem(event: EventRow): DigestItem | null {
  const at = { seq: event.seq, createdAt: event.createdAt };
  switch (event.type) {
    case "item/started":
    case "item/completed": {
      const item = event.data.item;
      const completed = event.type === "item/completed";
      const make = (kind: DigestEntry["kind"], text: string): DigestItem | null =>
        text.trim() === "" ? null : { id: item.id, completed, seq: at.seq, entry: { kind, createdAt: at.createdAt, text } };
      switch (item.type) {
        case "userMessage":
          return make("user", userText(item.content));
        case "agentMessage":
          return make("assistant", item.text);
        case "commandExecution":
          return make("command", item.command);
        default:
          return null;
      }
    }
    case "provider/error":
      return { id: `seq:${at.seq}`, completed: true, seq: at.seq, entry: { kind: "error", createdAt: at.createdAt, text: event.data.message } };
    case "turn/completed":
      if (event.data.status !== "failed") return null;
      return {
        id: `seq:${at.seq}`,
        completed: true,
        seq: at.seq,
        entry: { kind: "error", createdAt: at.createdAt, text: event.data.error?.message ?? "Ход завершился с ошибкой" },
      };
    default:
      return null;
  }
}

export function toDigestEntry(event: EventRow): DigestEntry | null {
  return digestItem(event)?.entry ?? null;
}

type ListArgs = Parameters<EventsArea["list"]>[0];

// Pages walk backwards from the newest event. A page that fails is asked again
// smaller (a started item can carry a base64 image); `null` means nothing worked.
function pager(list: EventsArea["list"], base: Omit<ListArgs, "limit" | "order" | "beforeSeq">, size: number) {
  const sizes = [size, ...SHRUNK_PAGES.filter((shrunk) => shrunk < size)];
  let level = 0;
  return async (beforeSeq: number | undefined): Promise<{ rows: EventRow[]; limit: number } | null> => {
    for (; level < sizes.length; level += 1) {
      const limit = sizes[level] ?? size;
      try {
        const rows = await list({
          ...base,
          order: "desc",
          limit: String(limit),
          ...(beforeSeq === undefined ? {} : { beforeSeq: String(beforeSeq) }),
        });
        return { rows, limit };
      } catch {
        // try the next, smaller size
      }
    }
    return null;
  };
}

/** The newest events that matter for the diagnosis, ascending by seq; whatever was read when a page keeps failing. */
export async function readTail(sdk: BbPluginApi["sdk"], threadId: string): Promise<ThreadEventLite[]> {
  const next = pager(sdk.threads.events.list, { threadId, types: TAIL_TYPES }, TAIL_PAGE);
  const lites: ThreadEventLite[] = [];
  let seen = 0;
  let turnStarts = 0;
  let before: number | undefined;
  while (seen < TAIL_MAX_EVENTS && turnStarts < TAIL_MAX_TURNS) {
    const page = await next(before);
    if (page === null || page.rows.length === 0) break;
    for (const row of page.rows) {
      seen += 1;
      const lite = toLite(row);
      if (lite !== null) lites.push(lite);
      if (row.type === "turn/started") turnStarts += 1;
      before = before === undefined ? row.seq : Math.min(before, row.seq);
      if (turnStarts >= TAIL_MAX_TURNS || seen >= TAIL_MAX_EVENTS) break;
    }
    if (page.rows.length < page.limit) break;
  }
  return lites.sort((a, b) => a.seq - b.seq);
}

/** The last entries of the thread's journal for the digest, ascending; text only, never output or attachments. */
export async function readDigestEntries(sdk: BbPluginApi["sdk"], threadId: string): Promise<DigestEntry[]> {
  const next = pager(sdk.threads.events.list, { threadId, types: DIGEST_TYPES }, DIGEST_PAGE);
  const items = new Map<string, DigestItem>();
  let before: number | undefined;
  while (items.size < DIGEST_MAX_ENTRIES) {
    const page = await next(before);
    if (page === null || page.rows.length === 0) break;
    for (const row of page.rows) {
      before = before === undefined ? row.seq : Math.min(before, row.seq);
      const item = digestItem(row);
      if (item === null) continue;
      const known = items.get(item.id);
      // An agent message has its final text on the completed event; everything else is complete when started.
      const better = known === undefined || (item.entry.kind === "assistant" ? item.completed : item.seq < known.seq);
      if (better) items.set(item.id, item);
    }
    if (page.rows.length < page.limit) break;
  }
  return [...items.values()]
    .sort((a, b) => a.seq - b.seq)
    .slice(-DIGEST_MAX_ENTRIES)
    .map((item) => item.entry);
}
