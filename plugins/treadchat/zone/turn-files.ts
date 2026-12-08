// Ported from A2UI Live Cards (MIT, abenjamin765): server.ts (readTurn and openReview, which read a turn's last message and changed files from item/completed events)
// What the Review card knows about one agent turn: the reply's question and
// the files the turn changed, each with a preview. The thread's events and the
// file read come in as functions, so the rules are tested without a host.
import path from "node:path";
import { contains, type Attempt, type FileContent, type Root } from "../data-source";
import { OUTSIDE, previewFile, type FilePreview } from "./file-preview.js";
import { askText, asksQuestion } from "./review-rules.js";

/** Files the card lists; more are counted. */
export const MAX_FILES = 10;
/**
 * Files read per card. BB's file read has no size check, stat or partial read, and an
 * event carries no size, so the size cannot be known before a file is read whole;
 * a few reads per card keeps one huge file from being read for every listed file.
 */
export const MAX_READS = 3;
/** Events asked for at a time. */
export const PAGE_SIZE = 100;
/** Pages of a turn's own events read at most (a long turn has many tool events). */
const MAX_PAGES = 30;
/** Pages of turn starts read looking for the turn, a row per turn. */
const MAX_START_PAGES = 20;
/** Pages read from the newest event back, when the turn's start cannot be found. */
const MAX_BACK_PAGES = 6;

/** One page of a thread's events: filtered by type, in the order asked, `PAGE_SIZE` at most. */
export interface EventPage {
  types: string[];
  order: "asc" | "desc";
  afterSeq?: string;
  beforeSeq?: string;
}

export interface TurnContent {
  /** The turn's last agent message. */
  readonly text: string;
  /** Paths the turn changed and did not delete, in the order they were first changed. */
  readonly files: string[];
}

function turnOf(row: unknown): string | null {
  const scope = (row as { scope?: { kind?: unknown; turnId?: unknown } } | null)?.scope;
  return scope?.kind === "turn" && typeof scope.turnId === "string" ? scope.turnId : null;
}

/** The reply and the changed files of `turnId` from `item/completed` rows, newest first as listed. */
export function turnContent(rows: readonly unknown[], turnId: string): TurnContent {
  let text = "";
  const files = new Set<string>();
  // Oldest first, so a later delete or move undoes an earlier add.
  for (const row of [...rows].reverse()) {
    if (turnOf(row) !== turnId) continue;
    const item = (row as { data?: { item?: { type?: unknown; text?: unknown; changes?: unknown } } }).data?.item;
    if (item?.type === "agentMessage" && typeof item.text === "string" && item.text.trim() !== "") text = item.text;
    if (item?.type !== "fileChange" || !Array.isArray(item.changes)) continue;
    for (const entry of item.changes as Array<{ path?: unknown; kind?: unknown; movePath?: unknown }>) {
      if (typeof entry?.path !== "string" || entry.path === "") continue;
      if (entry.kind === "delete") files.delete(entry.path);
      else if (typeof entry.movePath === "string" && entry.movePath !== "") {
        files.delete(entry.path);
        files.add(entry.movePath);
      } else files.add(entry.path);
    }
  }
  return { text, files: [...files] };
}

/**
 * The events that hold `turnId`, newest first: pages back from the newest
 * until an older turn shows (a turn's tool events can fill a page), at most
 * six pages.
 */
export async function collectTurnRows(
  list: (args: { beforeSeq?: string }) => Promise<unknown[]>,
  turnId: string,
  pageSize = PAGE_SIZE,
): Promise<unknown[]> {
  const rows: unknown[] = [];
  let beforeSeq: string | undefined;
  let seen = false;
  for (let page = 0; page < MAX_BACK_PAGES; page++) {
    const rowsOfPage = await list(beforeSeq === undefined ? {} : { beforeSeq });
    rows.push(...rowsOfPage);
    for (const row of rowsOfPage) {
      const turn = turnOf(row);
      if (turn === turnId) seen = true;
      else if (seen && turn !== null) return rows;
    }
    const last = rowsOfPage.at(-1) as { seq?: unknown } | undefined;
    if (rowsOfPage.length < pageSize || (typeof last?.seq !== "number" && typeof last?.seq !== "string")) return rows;
    beforeSeq = String(last.seq);
  }
  return rows;
}

const seqOf = (row: unknown): string | null => {
  const seq = (row as { seq?: unknown } | null)?.seq;
  return typeof seq === "number" || typeof seq === "string" ? String(seq) : null;
};

/** The sequence number of the event that started `turnId`, found among turn starts only (one small row per turn), newest first. */
async function turnStart(list: (page: EventPage) => Promise<unknown[]>, turnId: string): Promise<string | null> {
  let beforeSeq: string | undefined;
  for (let page = 0; page < MAX_START_PAGES; page++) {
    const rows = await list({ types: ["turn/started"], order: "desc", ...(beforeSeq === undefined ? {} : { beforeSeq }) });
    for (const row of rows) if ((row as { type?: unknown }).type === "turn/started" && turnOf(row) === turnId) return seqOf(row);
    const last = rows.length === 0 ? null : seqOf(rows.at(-1));
    if (rows.length < PAGE_SIZE || last === null) return null;
    beforeSeq = last;
  }
  return null;
}

/**
 * The turn's `item/completed` events, newest first. The turn is found by its
 * start and read forward from there until the next turn, so a turn of any age
 * is read from its own events and not from everything after it. A turn whose
 * start cannot be found is looked for in the newest events instead.
 */
export async function readTurnRows(list: (page: EventPage) => Promise<unknown[]>, turnId: string): Promise<unknown[]> {
  const start = await turnStart(list, turnId);
  if (start === null) return collectTurnRows(({ beforeSeq }) => list({ types: ["item/completed"], order: "desc", ...(beforeSeq === undefined ? {} : { beforeSeq }) }), turnId);
  const rows: unknown[] = [];
  let afterSeq = start;
  for (let page = 0; page < MAX_PAGES; page++) {
    const rowsOfPage = await list({ types: ["item/completed"], order: "asc", afterSeq });
    for (const row of rowsOfPage) {
      const turn = turnOf(row);
      // The next turn's events are not this turn's.
      if (turn !== null && turn !== turnId) return rows.reverse();
      rows.push(row);
    }
    const last = rowsOfPage.length === 0 ? null : seqOf(rowsOfPage.at(-1));
    if (rowsOfPage.length < PAGE_SIZE || last === null) break;
    afterSeq = last;
  }
  return rows.reverse();
}

export interface ReviewFile {
  /** Where the file is, absolute, for Open. */
  readonly path: string;
  /** What the card calls it: relative to the workspace where it lies in it. */
  readonly name: string;
  /** Whether it lies in the thread's workspace or storage, so Open may open it. */
  readonly openable: boolean;
  readonly preview: FilePreview;
}

export interface TurnReview {
  /** False when the turn has no reply and no changed file (or is unknown). */
  readonly found: boolean;
  /** The agent's question or, with none, the last paragraph of its reply, cut. */
  readonly ask: string;
  /** Whether `ask` is a question. */
  readonly question: boolean;
  /** The host the files are on, for Open. */
  readonly hostId: string | null;
  readonly files: ReviewFile[];
  /** Changed files beyond those listed. */
  readonly more: number;
}

export interface ReviewDeps {
  /** One page of the thread's events (`PAGE_SIZE` at most), filtered and ordered as asked. */
  list(page: EventPage): Promise<unknown[]>;
  roots(): Promise<{ workspace: Root | null; storage: Root | null }>;
  /** Reads a file inside the root it is given, as a value. */
  read(attempt: Attempt, maxBytes: number): Promise<FileContent>;
}

export async function turnReview(deps: ReviewDeps, turnId: string): Promise<TurnReview> {
  const [rows, roots] = await Promise.all([readTurnRows(deps.list, turnId), deps.roots()]);
  const content = turnContent(rows, turnId);
  const hostId = roots.workspace?.hostId ?? roots.storage?.hostId ?? null;
  const files: ReviewFile[] = [];
  let reads = 0;
  for (const requested of content.files.slice(0, MAX_FILES)) {
    // The path is the agent's: it must resolve inside the workspace or the thread's storage, else it is only named.
    const target = path.isAbsolute(requested) ? path.resolve(requested) : roots.workspace === null ? null : path.resolve(roots.workspace.path, requested);
    const root = target === null ? null : [roots.storage, roots.workspace].find((candidate) => candidate !== null && contains(candidate.path, target)) ?? null;
    if (target === null || root === null) {
      const shown = target ?? requested;
      files.push({ path: shown, name: shown, openable: false, preview: OUTSIDE });
      continue;
    }
    const inWorkspace = roots.workspace !== null && contains(roots.workspace.path, target);
    const name = inWorkspace ? path.relative(roots.workspace!.path, target) : target;
    if (reads >= MAX_READS) {
      files.push({ path: target, name, openable: true, preview: { kind: "none", note: "Too many files to preview here. Use Open to inspect it." } });
      continue;
    }
    reads++;
    files.push({ path: target, name, openable: true, preview: await previewFile(target, (maxBytes) => deps.read({ root, target }, maxBytes)) });
  }
  return {
    found: content.text.trim() !== "" || content.files.length > 0,
    ask: askText(content.text),
    question: asksQuestion(content.text),
    hostId,
    files,
    more: Math.max(0, content.files.length - MAX_FILES),
  };
}
