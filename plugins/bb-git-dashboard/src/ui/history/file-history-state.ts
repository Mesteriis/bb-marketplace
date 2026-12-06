// The file history dialog's state, as pure functions: no React, no I/O.
import type { FileBlame, FileHistoryEntry, FileHistoryPage } from "../../core/history/file.ts";

export type FileList = {entries: FileHistoryEntry[]; more: boolean; truncated: boolean; generation: number};
export const emptyList: FileList = {entries: [], more: false, truncated: false, generation: 0};

/** A fresh list for a new load; answers of earlier loads (an older generation) are no longer accepted. */
export const startList = (list: FileList): FileList => ({entries: [], more: false, truncated: false, generation: list.generation + 1});

/**
 * Takes the answer of a read of the page at `offset` made in `generation`. An answer of an older load, or one that does not continue the
 * list where it ends (a doubled request, a skipped page), changes nothing (the same object comes back). A page adds no entry twice.
 * An empty page that says more follows is the end: Git's answer was cut inside one record, and asking again would ask the same.
 */
export function applyPage(list: FileList, answer: {generation: number; offset: number; page: FileHistoryPage}): FileList {
  if (answer.generation !== list.generation || answer.offset !== list.entries.length) return list;
  const known = new Set(list.entries.map(entry => entry.hash));
  const entries = [...list.entries, ...answer.page.entries.filter(entry => !known.has(entry.hash))];
  const empty = answer.page.entries.length === 0;
  return {...list, entries, more: answer.page.more && !empty, truncated: answer.page.truncated || (answer.page.more && empty)};
}

/** What one blame read is: the same copy, path and revision are the same read, so it runs once. */
export const blameKey = (scope: string, path: string, revision: string | undefined) => JSON.stringify([scope, path, revision ?? null]);
/** Whether the answer of the read `key` is still wanted when `latest` is the read being waited for. */
export const isCurrent = (latest: string, key: string) => latest === key;

/** One blame read as the dialog holds it. */
export type BlameRead = {key: string; status: "loading" | "done" | "error"; value?: FileBlame; error?: string};
export const startedBlame = (key: string): BlameRead => ({key, status: "loading"});
/** A read starts when there is none for this key, or the one there failed (opening the tab again, or Retry, reads again); a running or finished one is kept. */
export const shouldStartBlame = (read: BlameRead | null, key: string) => !read || read.key !== key || read.status === "error";
/** The read after an answer: unchanged (the same object) when the answer is of a read that is no longer the one waited for (`latest`). */
export function settleBlame(read: BlameRead | null, latest: string, key: string, outcome: {value: FileBlame} | {error: string}): BlameRead | null {
  if (!isCurrent(latest, key)) return read;
  return "value" in outcome ? {key, status: "done", value: outcome.value} : {key, status: "error", error: outcome.error};
}
/** Whether a failed blame says the file is not there at the revision (`NOT_FOUND`), which the dialog words itself. */
export const blameFailure = (text: string): "missing" | "other" => /^NOT_FOUND\b/.test(text) ? "missing" : "other";
