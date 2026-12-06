// The guard of the books (as settlements.check). Errors: an entry that does not read (damaged), a number twice, a document
// with two standing entries or standing in two periods of a book. Apart from errors — what waits for «Провести»: a
// document not posted yet, changed since, or gone from the sources. Not posting today is not an error.
import { euro } from "../spain-tax/text.ts";
import { bookTitles, keyOf, type BookEntry, type BookLine } from "./model.ts";
import { standing } from "./post.ts";

type Sums = { base: bigint; vat: bigint; irpf: bigint; other: bigint };
const zero = (): Sums => ({ base: 0n, vat: 0n, irpf: 0n, other: 0n });
const add = (sums: Sums, line: BookLine) => {
  sums.base += BigInt(line.vat?.baseMinor ?? "0");
  sums.vat += BigInt(line.book === "received" ? line.vat?.deductibleMinor ?? "0" : line.vat?.quotaMinor ?? "0");
  sums.irpf += BigInt(line.irpf?.minor ?? "0");
  sums.other += BigInt(line.foreign?.minor ?? line.amountMinor ?? "0");
};
const sameSums = (a: Sums, b: Sums) => a.base === b.base && a.vat === b.vat && a.irpf === b.irpf && a.other === b.other;
const text = (sums: Sums) => [`база ${euro(sums.base.toString())}`, `IVA ${euro(sums.vat.toString())}`, `IRPF ${euro(sums.irpf.toString())}`].join(", ");
const name = (key: string) => {
  const [book, document] = key.split("\u0000");
  return `Документ ${document} в книге «${bookTitles[book as BookLine["book"]]}»`;
};

/** `damaged` — numbers of stored entries that do not read as an entry. */
export function checkBooks(entries: readonly BookEntry[], lines: readonly BookLine[], damaged: readonly number[] = []) {
  const problems: string[] = damaged.map(seq => `Запись № ${seq} повреждена: не читается как запись книги — восстановите книгу из копии.`);
  const pending: string[] = [];
  const seqs = new Set<number>();
  for (const row of entries) {
    if (seqs.has(row.seq)) problems.push(`Запись № ${row.seq} повторяется.`);
    seqs.add(row.seq);
  }
  const now = standing(entries);
  const wanted = new Map(lines.map(line => [keyOf(line), line]));
  const nets = new Map<string, Map<string, Sums>>();
  for (const row of entries) {
    const periods = nets.get(keyOf(row)) ?? new Map<string, Sums>();
    const period = `${row.period.year}:${row.period.quarter}`;
    const sums = periods.get(period) ?? zero();
    add(sums, row);
    periods.set(period, sums);
    nets.set(keyOf(row), periods);
  }
  for (const key of [...new Set([...nets.keys(), ...wanted.keys()])].sort()) {
    const rows = now.get(key) ?? [];
    const periods = nets.get(key) ?? new Map<string, Sums>();
    const live = [...periods.entries()].filter(([, sums]) => sums.base !== 0n || sums.vat !== 0n || sums.irpf !== 0n || sums.other !== 0n);
    if (rows.filter(row => !row.difference).length > 1) problems.push(`${name(key)}: две действующие записи.`);
    if (live.length > 1) problems.push(`${name(key)}: остаток в двух периодах (${live.map(([period]) => period.replace(":", "-T")).join(", ")}).`);
    const line = wanted.get(key);
    if (!line) {
      if (rows.length) pending.push(`${name(key)}: в источнике его больше нет — «Провести» сторнирует запись.`);
      continue;
    }
    if (!rows.length) {
      pending.push(`${name(key)}: не проведён.`);
      continue;
    }
    const recorded = zero();
    for (const sums of periods.values()) {
      recorded.base += sums.base; recorded.vat += sums.vat; recorded.irpf += sums.irpf; recorded.other += sums.other;
    }
    const source = zero();
    add(source, line);
    if (!sameSums(recorded, source)) pending.push(`${name(key)}: записано ${text(recorded)}, сейчас ${text(source)} — ждёт «Провести».`);
  }
  return { ok: problems.length === 0, problems, pending };
}
