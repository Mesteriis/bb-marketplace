// K3c-3 (spec §6.5): the snapshot «Закрыть без подачи» writes — the quarter's composition under the id of its journal entry
// `close:Y:Q`, which refers to it in `fixed`. Append only: a reopening or a filing takes it off by the journal (`reopened`,
// `superseded`), never by changing or deleting the row. A table of its own: a build before K3c-3 does not know it and
// leaves it alone. No calculation reads it — «Периоды» compare the live composition with it.
import { z } from "zod";
import { supersedeReason, type CloseComposition } from "../../../core/periods/close-snapshot.ts";
import type { JournalEntry } from "../../../core/periods/journal.ts";
import type { VatQuarterView } from "../../../core/spain-tax/contract.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";
import { openFiledPeriods } from "../spain-tax/filed-periods.ts";

export const closeSnapshotsTable = "ledger_period_close_snapshots";
export const closeSnapshotsTables = [closeSnapshotsTable] as const;
export const closeSnapshotsDdl = `
  CREATE TABLE IF NOT EXISTS ${closeSnapshotsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;`;

const income = z.strictObject({ id: z.string().min(1).max(500), date: z.iso.date(), minor: z.string().regex(/^-?\d{1,30}$/u), description: z.string().max(500) });
export const closeSnapshot = z.strictObject({
  /** The journal entry `close:Y:Q` that wrote it — the snapshot's id. */
  entry: z.string().min(1).max(100),
  year: z.int().min(2000).max(2100), quarter: z.int().min(1).max(4), at: z.iso.datetime(),
  /** `close` — at the owner's closing; `migration` — a quarter closed before K3c-3, fixed at the start by that day's data. */
  reason: z.enum(["close", "migration"]),
  /** 303: the quarter's view with its 349 rows; IRPF: the quarter's deduction rows; the quarter's income. */
  vat: z.unknown(), deductions: z.array(z.unknown()).max(20_000), income: income.array().max(20_000),
});
export type CloseSnapshot = Omit<z.output<typeof closeSnapshot>, "vat" | "deductions" | "income"> & CloseComposition;

const has = (db: ImportDatabase) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(closeSnapshotsTable));
const read = (body: unknown) => closeSnapshot.parse(JSON.parse(String(body))) as unknown as CloseSnapshot;

export function openCloseSnapshots(db: ImportDatabase) {
  const get = (entry: string): CloseSnapshot | null => {
    if (!has(db)) return null;
    const row = db.prepare(`SELECT body FROM ${closeSnapshotsTable} WHERE id=?`).get(entry);
    return row ? read(row.body) : null;
  };
  return {
    /** The snapshot of a key's current closing: of its latest closing entry since the last reopening or supersession that
     * has one (a repeated entry — the guard's finding — has none of its own). */
    current(journal: readonly JournalEntry[], key: string): CloseSnapshot | null {
      let since: JournalEntry[] = [];
      for (const entry of journal) {
        if (entry.key !== key) continue;
        since = entry.action === "reopened" || entry.action === "superseded" ? [] : [...since, entry];
      }
      for (const entry of [...since].reverse()) {
        const found = entry.action === "closed" ? get(entry.id) : null;
        if (found) return found;
      }
      return null;
    },
    /** The snapshot a closing entry wrote; a read never creates the table. */
    get,
    /** Writes it once under its entry; a second write of the same entry writes nothing. */
    add(snapshot: CloseSnapshot) {
      db.exec(closeSnapshotsDdl);
      const own = closeSnapshot.parse(snapshot);
      const result = db.prepare(`INSERT OR IGNORE INTO ${closeSnapshotsTable} (id, body) VALUES (?, ?)`).run(own.entry, JSON.stringify(own)) as { changes?: number | bigint };
      return Number(result.changes ?? 0) > 0;
    },
  };
}

/** The parts of a closing a filing replaces (K3c-3.1): 303 or 349 — its IVA part, 130 — its IRPF part (deductions and income). */
export function filedParts(db: ImportDatabase, year: number, quarter: number) {
  const filed = openFiledPeriods(db);
  return { vat: Boolean(filed.get("303", year, quarter) || filed.get("349", year, quarter)), irpf: Boolean(filed.get("130", year, quarter)) };
}
const partLabels = { vat: "Квартал закрыт без подачи: часть IVA (303, 349) заменена подачей", irpf: "Квартал закрыт без подачи: часть IRPF (130) заменена подачей" };

/**
 * A quarter closed without filing and filed since: each filed part of its snapshot is superseded by the filing — `close:Y:Q:vat`
 * by 303 or 349, `close:Y:Q:irpf` by 130 — with what changed between them (`null` — nothing, or nothing to compare); the part
 * not filed keeps being compared with the snapshot. Both filed — the close itself is superseded. Entries for the caller's journal.
 */
export function closesToSupersede(db: ImportDatabase, journal: readonly JournalEntry[], active: ReadonlySet<string>, last: ReadonlyMap<string, JournalEntry>,
  context: { actor: string; at: string; newId(): string }): JournalEntry[] {
  const filed = openFiledPeriods(db);
  const snapshots = openCloseSnapshots(db);
  const result: JournalEntry[] = [];
  for (const key of active) {
    const own = /^close:(\d{4}):([1-4])$/u.exec(key);
    if (!own) continue;
    const [year, quarter] = [Number(own[1]), Number(own[2])];
    const parts = filedParts(db, year, quarter);
    if (!parts.vat && !parts.irpf) continue;
    const was = last.get(key)!;
    // The parts already superseded since this closing.
    let since = 0;
    journal.forEach((entry, index) => { if (entry.key === key && entry.action === "closed") since = index; });
    const done = (part: "vat" | "irpf") => journal.slice(since).some(entry => entry.key === `${key}:${part}`);
    const snapshot = snapshots.current(journal, key);
    const [vat, irpf] = [filed.get("303", year, quarter), filed.get("130", year, quarter)];
    const reasons = {
      vat: snapshot && vat ? supersedeReason(snapshot, { vat: vat.value as VatQuarterView }, quarter) : null,
      irpf: snapshot && irpf ? supersedeReason(snapshot, { deductions: irpf.value as CloseComposition["deductions"], ...irpf.income ? { income: irpf.income } : {} }, quarter) : null,
    };
    for (const part of ["vat", "irpf"] as const) {
      if (!parts[part] || done(part)) continue;
      result.push({ id: context.newId(), key: `${key}:${part}`, level: was.level, period: was.period, action: "superseded", actor: context.actor, at: context.at,
        reason: reasons[part], ref: was.ref, label: partLabels[part] });
    }
    if (parts.vat && parts.irpf) result.push({ id: context.newId(), key, level: was.level, period: was.period, action: "superseded", actor: context.actor,
      at: context.at, reason: null, ref: was.ref, label: was.label });
  }
  return result;
}

/** Backup check: every row reads as a snapshot under its own entry. */
export function verifyCloseSnapshotRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${closeSnapshotsTable}`).all()) {
    requireIntegrity(closeSnapshot.safeParse(parseJson(row.body)).data?.entry === row.id);
  }
}
