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
import { stateSources } from "./state-sources.ts";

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
    /** The snapshot of a key's current closing: of its latest closing entry since the last reopening that has one (a
     * repeated entry — the guard's finding — has none of its own). A supersession does not end it (K3c-7): the part not
     * filed is still compared with it. */
    current(journal: readonly JournalEntry[], key: string): CloseSnapshot | null {
      let since: JournalEntry[] = [];
      for (const entry of journal) {
        if (entry.key !== key) continue;
        since = entry.action === "reopened" ? [] : [...since, entry];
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

/**
 * The parts of a closing a filing replaces (K3c-3.1, K3c-7): 303 — its 303 rows, 349 — its intra-EU operations, 130 — its
 * IRPF (deductions and income). What is filed decides it, not the journal's entries about parts: a close superseded whole by
 * an earlier build keeps comparing the part not filed.
 */
/**
 * K3d-4: the models filed for a quarter as «Периоды» count them (`stateSources().filings` — what `levelStates` reads, with the
 * 349 a recorded 303 holds for an archived 349 of an earlier layout), never the filed periods' table apart.
 */
export function filedParts(db: ImportDatabase, year: number, quarter: number) {
  const own = stateSources(db).filings.filter(row => row.year === year && row.quarter === quarter);
  const has = (model: string) => own.some(row => row.model === model);
  return { v303: has("303"), v349: has("349"), irpf: has("130") };
}
const partLabels = { "303": "Квартал закрыт без подачи: часть 303 заменена подачей",
  "349": "Квартал закрыт без подачи: часть 349 (внутрисоюзные операции) заменена подачей", "130": "Квартал закрыт без подачи: часть IRPF (130) заменена подачей" };
/** Entries of parts written before K3c-7 (`:vat` — 303 or 349, `:irpf` — 130). */
const legacyParts = { "303": "vat", "349": "vat", "130": "irpf" } as const;

/** The closes without filing in force — not reopened since (a supersession does not end the comparison of parts not filed). */
export function closesInForce(journal: readonly JournalEntry[]) {
  const last = new Map<string, JournalEntry>();
  for (const entry of journal) if (/^close:\d{4}:[1-4]$/u.test(entry.key) && (entry.action === "closed" || entry.action === "reopened")) last.set(entry.key, entry);
  return [...last].flatMap(([key, entry]) => entry.action === "closed" ? [{ key, year: Number(key.split(":")[1]), quarter: Number(key.split(":")[2]), entry }] : []);
}

/**
 * A quarter closed without filing and filed since: each filed part of its snapshot is superseded by the filing — `close:Y:Q:303`,
 * `:349`, `:130` — with what changed between them; the part not filed keeps being compared with the snapshot. 303 and 130
 * filed — the close itself is superseded (349 needs no filing of its own). Entries for the caller's journal.
 */
export function closesToSupersede(db: ImportDatabase, journal: readonly JournalEntry[], active: ReadonlySet<string>, _last: ReadonlyMap<string, JournalEntry>,
  context: { actor: string; at: string; newId(): string }): JournalEntry[] {
  const filed = openFiledPeriods(db);
  const snapshots = openCloseSnapshots(db);
  const result: JournalEntry[] = [];
  for (const { key, year, quarter, entry: was } of closesInForce(journal)) {
    const parts = filedParts(db, year, quarter);
    if (!parts.v303 && !parts.v349 && !parts.irpf) continue;
    let since = 0;
    journal.forEach((entry, index) => { if (entry.key === key && entry.action === "closed") since = index; });
    const [v303, v349, irpf] = [filed.get("303", year, quarter), filed.get("349", year, quarter), filed.get("130", year, quarter)];
    // An entry `:vat` of a build before K3c-7 stands for the model filed when it was written (K3c-7 review, item 5): 303 if it
    // was filed by then, otherwise 349.
    const legacyModel = (entry: JournalEntry) => entry.key.endsWith(":irpf") ? "130" : v303 && v303.at <= entry.at ? "303" : "349";
    const done = (model: "303" | "349" | "130") => journal.slice(since).some(entry => entry.key === `${key}:${model}`
      || (entry.key === `${key}:${legacyParts[model]}` && legacyModel(entry) === model));
    const snapshot = snapshots.current(journal, key);
    const reasons = {
      "303": snapshot && v303 ? supersedeReason(snapshot, { vat: v303.value as VatQuarterView }, quarter) : null,
      "349": snapshot && v349 ? supersedeReason(snapshot, { form349: v349.value as VatQuarterView["form349"] }, quarter) : null,
      "130": snapshot && irpf ? supersedeReason(snapshot, { deductions: irpf.value as CloseComposition["deductions"], ...irpf.income ? { income: irpf.income } : {} }, quarter) : null,
    };
    const filedModel = { "303": parts.v303, "349": parts.v349, "130": parts.irpf };
    for (const model of ["303", "349", "130"] as const) {
      if (!filedModel[model] || done(model)) continue;
      result.push({ id: context.newId(), key: `${key}:${model}`, level: was.level, period: was.period, action: "superseded", actor: context.actor, at: context.at,
        reason: reasons[model], ref: was.ref, label: partLabels[model] });
    }
    if (parts.v303 && parts.irpf && active.has(key)) result.push({ id: context.newId(), key, level: was.level, period: was.period, action: "superseded",
      actor: context.actor, at: context.at, reason: null, ref: was.ref, label: was.label });
  }
  return result;
}

/** Backup check: every row reads as a snapshot under its own entry. */
export function verifyCloseSnapshotRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${closeSnapshotsTable}`).all()) {
    requireIntegrity(closeSnapshot.safeParse(parseJson(row.body)).data?.entry === row.id);
  }
}
