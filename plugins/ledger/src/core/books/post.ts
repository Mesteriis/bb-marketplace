// Posting the books: from the lines the sources give now and the entries recorded, the entries to add. A changed document
// of a period whose recorded 303 list holds it keeps its filed entry: the change is posted beside it as a difference («por
// diferencias», RIVA art. 70 — rectifying the entries of the period when the error is known), so the book of the filed
// period still holds what was filed plus what corrects it. Any other changed document is reversed and posted anew («por
// sustitución»); a document gone is reversed. Nothing recorded is changed; the same lines and entries give the same new
// entries, numbered after the last number ever taken.
import { fingerprint, keyOf, lineOf, negated, type BookEntry, type BookLine } from "./model.ts";

/** The entries of each document still standing: not reversed and not themselves reversals (a difference stands too). */
export function standing(entries: readonly BookEntry[]) {
  const reversed = new Set(entries.flatMap(row => row.reverses === null ? [] : [row.reverses]));
  const result = new Map<string, BookEntry[]>();
  for (const row of [...entries].sort((a, b) => a.seq - b.seq)) {
    if (row.reverses !== null || reversed.has(row.seq)) continue;
    result.set(keyOf(row), [...result.get(keyOf(row)) ?? [], row]);
  }
  return result;
}

const plus = (a: string | undefined, b: string | undefined) => (BigInt(a ?? "0") + BigInt(b ?? "0")).toString();
const minus = (a: string | undefined, b: string | undefined) => (BigInt(a ?? "0") - BigInt(b ?? "0")).toString();

/** What the standing entries of a document hold together: the last one's fields with the amounts of all of them. */
function netOf(rows: readonly BookEntry[]): BookLine {
  const last = lineOf(rows[rows.length - 1]);
  // A difference entry is marked as amending its period; what stands together reads as the document did at first.
  const { amends: _amends, ...lastVat } = last.vat ?? {};
  const first = rows[0].vat?.amends;
  let vat = last.vat && { ...lastVat as NonNullable<BookLine["vat"]>, ...first ? { amends: first } : {}, baseMinor: "0", quotaMinor: "0", deductibleMinor: "0" };
  let irpf = last.irpf && { ...last.irpf, minor: "0", ...last.irpf.withheldMinor !== undefined ? { withheldMinor: "0" } : {} };
  for (const row of rows) {
    if (vat && row.vat) vat = { ...vat, baseMinor: plus(vat.baseMinor, row.vat.baseMinor), quotaMinor: plus(vat.quotaMinor, row.vat.quotaMinor),
      deductibleMinor: plus(vat.deductibleMinor, row.vat.deductibleMinor) };
    if (irpf && row.irpf) irpf = { ...irpf, minor: plus(irpf.minor, row.irpf.minor),
      ...irpf.withheldMinor !== undefined ? { withheldMinor: plus(irpf.withheldMinor, row.irpf.withheldMinor) } : {} };
  }
  return { ...last, vat, irpf };
}

const sameAmounts = (a: BookLine, b: BookLine) => JSON.stringify([a.vat?.baseMinor, a.vat?.quotaMinor, a.vat?.deductibleMinor, a.irpf?.minor, a.irpf?.withheldMinor ?? null])
  === JSON.stringify([b.vat?.baseMinor, b.vat?.quotaMinor, b.vat?.deductibleMinor, b.irpf?.minor, b.irpf?.withheldMinor ?? null]);

/** The change of a filed document as one entry: the line's fields, the amounts by which it differs from what stands. */
function difference(line: BookLine, net: BookLine): BookLine {
  return { ...line,
    vat: line.vat && { ...line.vat, baseMinor: minus(line.vat.baseMinor, net.vat?.baseMinor), quotaMinor: minus(line.vat.quotaMinor, net.vat?.quotaMinor),
      deductibleMinor: minus(line.vat.deductibleMinor, net.vat?.deductibleMinor), amends: line.period },
    irpf: line.irpf && { ...line.irpf, minor: minus(line.irpf.minor, net.irpf?.minor),
      ...line.irpf.withheldMinor !== undefined || net.irpf?.withheldMinor !== undefined ? { withheldMinor: minus(line.irpf.withheldMinor, net.irpf?.withheldMinor) } : {} } };
}

/** `lastSeq` — the highest number ever taken in the table (a damaged row keeps its number). */
export function postBooks(lines: readonly BookLine[], entries: readonly BookEntry[], recordedOn: string, lastSeq = 0): BookEntry[] {
  const now = standing(entries);
  const wanted = new Map(lines.map(line => [keyOf(line), line]));
  let seq = entries.reduce((max, row) => Math.max(max, row.seq), lastSeq);
  const added: BookEntry[] = [];
  for (const key of [...new Set([...now.keys(), ...wanted.keys()])].sort()) {
    const line = wanted.get(key);
    const rows = now.get(key) ?? [];
    if (line && rows.length) {
      const net = netOf(rows);
      if (fingerprint(net) === fingerprint(line)) continue;
      const samePeriod = rows.every(row => row.period.year === line.period.year && row.period.quarter === line.period.quarter);
      if (line.filed && samePeriod && line.vat && net.vat && !line.outside && !sameAmounts(net, line)) {
        added.push({ ...difference(line, net), seq: ++seq, recordedOn, reverses: null, difference: true });
        continue;
      }
    }
    for (const row of rows) added.push({ ...negated(lineOf(row)), seq: ++seq, recordedOn, reverses: row.seq });
    if (line) added.push({ ...line, seq: ++seq, recordedOn, reverses: null });
  }
  return added;
}
