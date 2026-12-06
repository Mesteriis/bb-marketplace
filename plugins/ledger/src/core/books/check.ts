// The guard of the books (as settlements.check): no document with two standing entries, none standing in two periods of
// a book, none missing or extra, and every document's recorded sums equal to what its source gives.
import { euro } from "../spain-tax/text.ts";
import { bookTitles, keyOf, type BookEntry, type BookLine } from "./model.ts";
import { standing } from "./post.ts";

type Sums = { base: bigint; vat: bigint; irpf: bigint };
const zero = (): Sums => ({ base: 0n, vat: 0n, irpf: 0n });
const add = (sums: Sums, line: BookLine) => {
  sums.base += BigInt(line.vat?.baseMinor ?? "0");
  sums.vat += BigInt(line.book === "received" ? line.vat?.deductibleMinor ?? "0" : line.vat?.quotaMinor ?? "0");
  sums.irpf += BigInt(line.irpf?.minor ?? "0");
};
const text = (sums: Sums) => [`база ${euro(sums.base.toString())}`, `IVA ${euro(sums.vat.toString())}`,
  ...sums.irpf !== sums.base ? [`IRPF ${euro(sums.irpf.toString())}`] : []].join(", ");

export function checkBooks(entries: readonly BookEntry[], lines: readonly BookLine[]) {
  const problems: string[] = [];
  const name = (key: string) => {
    const [book, document] = key.split("\u0000");
    return `Документ ${document} в книге «${bookTitles[book as BookLine["book"]]}»`;
  };
  const seqs = new Set<number>();
  for (const row of entries) {
    if (seqs.has(row.seq)) problems.push(`Запись № ${row.seq} повторяется.`);
    seqs.add(row.seq);
  }
  const now = standing(entries);
  const wanted = new Map(lines.map(line => [keyOf(line), line]));
  // Net of every document by period: what all its entries (with the reversals) leave there.
  const nets = new Map<string, Map<string, Sums>>();
  for (const row of entries) {
    const periods = nets.get(keyOf(row)) ?? new Map<string, Sums>();
    const period = `${row.period.year}:${row.period.quarter}`;
    const sums = periods.get(period) ?? zero();
    add(sums, row);
    periods.set(period, sums);
    nets.set(keyOf(row), periods);
  }
  const keys = [...new Set([...nets.keys(), ...wanted.keys()])].sort();
  for (const key of keys) {
    const rows = now.get(key) ?? [];
    if (rows.length > 1) problems.push(`${name(key)}: две действующие записи.`);
    const line = wanted.get(key);
    if (!line) {
      if (rows.length) problems.push(`${name(key)}: записан, а в источнике его нет.`);
      continue;
    }
    if (!rows.length) {
      problems.push(`${name(key)}: не проведён.`);
      continue;
    }
    const periods = nets.get(key) ?? new Map<string, Sums>();
    const live = [...periods.entries()].filter(([, sums]) => sums.base !== 0n || sums.vat !== 0n || sums.irpf !== 0n);
    if (live.length > 1) problems.push(`${name(key)}: остаток в двух периодах (${live.map(([period]) => period.replace(":", "-T")).join(", ")}).`);
    const recorded = zero();
    for (const sums of periods.values()) {
      recorded.base += sums.base;
      recorded.vat += sums.vat;
      recorded.irpf += sums.irpf;
    }
    const source = zero();
    add(source, line);
    if (recorded.base !== source.base || recorded.vat !== source.vat || recorded.irpf !== source.irpf) {
      problems.push(`${name(key)}: записано ${text(recorded)}, в источнике ${text(source)}.`);
    }
  }
  return { ok: problems.length === 0, problems };
}
