// Posting the books: from the lines the sources give now and the entries recorded, the entries to add — for each document
// whose line changed, the reversal of its standing entry and its new line; for a document gone, the reversal. Nothing
// recorded is changed. Deterministic: the same lines and entries give the same new entries, numbered after the last.
import { fingerprint, keyOf, lineOf, negated, type BookEntry, type BookLine } from "./model.ts";

/** The entry of each document still standing: the last one not reversed and not itself a reversal. */
export function standing(entries: readonly BookEntry[]) {
  const reversed = new Set(entries.flatMap(row => row.reverses === null ? [] : [row.reverses]));
  const result = new Map<string, BookEntry[]>();
  for (const row of [...entries].sort((a, b) => a.seq - b.seq)) {
    if (row.reverses !== null || reversed.has(row.seq)) continue;
    result.set(keyOf(row), [...result.get(keyOf(row)) ?? [], row]);
  }
  return result;
}

const order = (a: { book: string; document: string }, b: { book: string; document: string }) => a.book.localeCompare(b.book) || a.document.localeCompare(b.document);

export function postBooks(lines: readonly BookLine[], entries: readonly BookEntry[], recordedOn: string): BookEntry[] {
  const now = standing(entries);
  const wanted = new Map(lines.map(line => [keyOf(line), line]));
  let seq = entries.reduce((max, row) => Math.max(max, row.seq), 0);
  const added: BookEntry[] = [];
  const keys = [...new Set([...now.keys(), ...wanted.keys()])].sort((a, b) => order(
    { book: a.split("\u0000")[0], document: a.split("\u0000")[1] }, { book: b.split("\u0000")[0], document: b.split("\u0000")[1] }));
  for (const key of keys) {
    const line = wanted.get(key);
    const standingRows = now.get(key) ?? [];
    if (line && standingRows.length === 1 && fingerprint(lineOf(standingRows[0])) === fingerprint(line)) continue;
    // Whatever stands is reversed (one entry normally; more only if the books were damaged), then the line is posted.
    for (const row of standingRows) added.push({ ...negated(lineOf(row)), seq: ++seq, recordedOn, reverses: row.seq });
    if (line) added.push({ ...line, seq: ++seq, recordedOn, reverses: null });
  }
  return added;
}
