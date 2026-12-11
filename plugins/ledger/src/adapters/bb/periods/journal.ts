// K3b: the period journal's table and the freezes Ledger keeps today as journal keys (spec §3 «Одна точка заморозки»):
// the month's calculation versions (F1), closed IRPF years (F5), filed 130/303/349 and rectificativas (F6–F8, a provisional
// list apart), declarations in the AEAT archive (F10), assets' frozen write-offs (F11). The snapshots stay where they are and
// hold the figures; the journal refers to them. `followJournal` appends what the freezes have and the journal lacks — at the
// start and a restore under `migration`, at a writer's action inside its own transaction; nothing to append — nothing written.
import { activeKeys, journalEntry, journalFollow, type FreezeKey, type JournalEntry } from "../../../core/periods/journal.ts";
import { closesToSupersede } from "./close-snapshots.ts";
import { romanQuarter } from "../../../core/spain-tax/text.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { ledgerZoneNow } from "./zone.ts";

export const periodJournalTable = "ledger_period_journal";
export const periodJournalTables = [periodJournalTable] as const;
export const periodJournalDdl = `
  CREATE TABLE IF NOT EXISTS ${periodJournalTable} (
    sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, key TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;`;

const has = (db: ImportDatabase, table: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table));
// A day as written (a form's date), or a moment's day in Ledger's zone (tails of K3: it was UTC's — a day early near midnight).
const dayOf = (value: unknown) => typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/u.test(value) ? "1970-01-01"
  : value.length === 10 ? value : civilDay(new Date(value), ledgerZoneNow());
const models: Record<string, string> = { "130": "Модель 130", "303": "Модель 303", "349": "Модель 349", "100": "Модель 100" };
const json = (value: unknown): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(String(value)) as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
};
const quarterCodes: Record<string, number> = { "1T": 1, "2T": 2, "3T": 3, "4T": 4 };

/** The freezes Ledger keeps today, each under its journal key. Reading only. */
export function currentFreezes(db: ImportDatabase): FreezeKey[] {
  const result: FreezeKey[] = [];
  if (has(db, "ledger_billing_versions")) {
    for (const row of db.prepare("SELECT contract_id, month, version, json_extract(body, '$.closedAt') AS at FROM ledger_billing_versions ORDER BY month, contract_id, version").all()) {
      const id = `${String(row.contract_id)}:${String(row.month)}:${Number(row.version)}`;
      result.push({ key: `billing:${id}`, level: "month", period: String(row.month), action: "closed", on: dayOf(row.at),
        ref: { store: "ledger_billing_versions", id }, label: `Расчёт месяца закрыт · ${String(row.contract_id)}, версия ${Number(row.version)}` });
    }
  }
  if (has(db, "ledger_irpf_closed_years")) {
    for (const row of db.prepare("SELECT year, at, json_extract(body, '$.reason') AS reason FROM ledger_irpf_closed_years ORDER BY year").all()) {
      const reason = String(row.reason);
      result.push({ key: `closed_year:${Number(row.year)}`, level: "year", period: String(row.year), action: "closed_year", on: dayOf(row.at),
        ref: { store: "ledger_irpf_closed_years", id: String(row.year) },
        label: reason === "filed_100" ? "Год закрыт: модель 100 в архиве AEAT" : reason === "migration" ? "Год закрыт (зафиксирован при обновлении Ledger)" : "Год закрыт владельцем" });
    }
  }
  if (has(db, "ledger_filed_periods")) {
    for (const row of db.prepare("SELECT id, body, at FROM ledger_filed_periods ORDER BY id").all()) {
      const id = String(row.id);
      const body = json(row.body);
      const amendment = /^amend:(\d{3}):(\d{4}):([1-4]):(\d+)$/u.exec(id);
      const own = /^(130|303|349):(\d{4}):([1-4])$/u.exec(id);
      const [model, year, quarter] = amendment ? [amendment[1], amendment[2], amendment[3]] : own ? [own[1], own[2], own[3]] : [];
      if (!model) continue;
      const provisional = body.provisional === true;
      result.push({ key: `filed:${id}${provisional ? "~provisional" : ""}`, level: "quarter", period: `${year}-Q${quarter}`, action: "filed",
        on: dayOf(typeof body.filedOn === "string" ? body.filedOn : row.at), ref: { store: "ledger_filed_periods", id },
        label: amendment ? `${models[model]}: rectificativa ${amendment[4]}` : `${models[model]}: ${provisional ? "предварительный список"
          : model === "130" ? "строки вычетов зафиксированы" : "подача записана"}` });
    }
  }
  if (has(db, "ledger_tax_archive")) {
    for (const row of db.prepare(`SELECT d.id AS id, d.recorded_at AS at, json_extract(d.body, '$.model') AS model, json_extract(per.body, '$.year') AS year,
        json_extract(per.body, '$.code') AS code FROM ledger_tax_archive d JOIN ledger_tax_archive per ON per.id = d.period_id AND per.kind = 'period'
        WHERE d.kind = 'declaration' ORDER BY d.sequence`).all()) {
      const model = String(row.model);
      if (!models[model]) continue;
      const quarter = quarterCodes[String(row.code)];
      if (model !== "100" && !quarter) continue;
      result.push({ key: `archive:${String(row.id)}`, level: model === "100" ? "year" : "quarter",
        period: model === "100" ? String(row.year) : `${Number(row.year)}-Q${quarter}`, action: "filed", on: dayOf(row.at),
        ref: { store: "ledger_tax_archive", id: String(row.id) },
        label: `${models[model]} в архиве AEAT${model === "100" ? ` за ${Number(row.year)}` : ` за ${romanQuarter[quarter - 1]} квартал ${Number(row.year)}`}` });
    }
  }
  if (has(db, "ledger_irpf_assets")) {
    for (const row of db.prepare("SELECT id, body FROM ledger_irpf_assets ORDER BY id").all()) {
      const body = json(row.body);
      const writeOff = body.writeOff && typeof body.writeOff === "object" ? body.writeOff as Record<string, unknown> : null;
      if (!writeOff) continue;
      const year = dayOf(body.inServiceOn).slice(0, 4);
      result.push({ key: `write_off:${String(row.id)}`, level: "year", period: year, action: "closed", on: dayOf(writeOff.frozenOn),
        ref: { store: "ledger_irpf_assets", id: String(row.id) },
        label: `Списание средства «${String(body.title ?? row.id)}» зафиксировано: ${writeOff.method === "free" ? "сразу" : "по таблице"}` });
    }
  }
  return result;
}

export function openPeriodJournal(db: ImportDatabase) {
  return {
    /** The journal in order; a read never creates the table. */
    all(): JournalEntry[] {
      if (!has(db, periodJournalTable)) return [];
      return db.prepare(`SELECT body FROM ${periodJournalTable} ORDER BY sequence`).all().flatMap(row => journalEntry.safeParse(json(row.body)).data ?? []);
    },
    append(entries: readonly JournalEntry[]) {
      if (!entries.length) return;
      db.exec(periodJournalDdl);
      const insert = db.prepare(`INSERT INTO ${periodJournalTable} (id, key, body) VALUES (?, ?, ?)`);
      for (const entry of entries) insert.run(entry.id, entry.key, JSON.stringify(journalEntry.parse(entry)));
    },
  };
}

/**
 * Appends what the freezes have and the journal lacks; inside the caller's transaction. `migration` — the move at the start
 * or a restore (each entry dated by its freeze's record); otherwise the writer's actor, moment and reason. How many entries.
 */
export function followJournal(db: ImportDatabase, context: { actor: string; at: string; reason: string | null }) {
  const journal = openPeriodJournal(db);
  const before = journal.all();
  const entries = journalFollow(currentFreezes(db), before, { ...context, newId: () => crypto.randomUUID() });
  journal.append(entries);
  // K3c-3: a quarter closed without filing and filed since — its close superseded, with what the filing changed.
  const after = [...before, ...entries];
  const last = new Map(after.map(entry => [entry.key, entry]));
  const superseded = closesToSupersede(db, after, activeKeys(after), last, { actor: context.actor, at: context.at, newId: () => crypto.randomUUID() });
  journal.append(superseded);
  return entries.length + superseded.length;
}

/**
 * The move alone (review 1, finding 2): the freezes the journal lacks enter it as the move — `migration`, «ledger», the day
 * of their own records — never as anyone's action of today. A writer calls it first in its own transaction, so that its
 * entry is the only one in its name; `except` — the writer's own freeze already written (the archive's declaration).
 */
export function moveJournal(db: ImportDatabase, except: ReadonlySet<string> = new Set()) {
  const journal = openPeriodJournal(db);
  const missing = currentFreezes(db).filter(item => !except.has(item.key));
  const entries = journalFollow(missing, journal.all(), { actor: "ledger", at: new Date().toISOString(), reason: "migration", newId: () => crypto.randomUUID() })
    .filter(entry => entry.reason === "migration" && entry.action !== "reopened" && entry.action !== "superseded");
  journal.append(entries);
  return entries.length;
}

/** A writer of a freeze: the move first, then the writer's own change, then its own entries — one transaction (the caller's). */
export function journalWrite<T>(db: ImportDatabase, context: { actor: string; at: string; reason: string | null }, run: () => T): T {
  moveJournal(db);
  const result = run();
  followJournal(db, context);
  return result;
}

/** Backup check: every row reads as an entry under its own id and key. */
export function verifyPeriodJournalRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, key, body FROM main.${periodJournalTable}`).all()) {
    const entry = journalEntry.safeParse(parseJson(row.body)).data;
    requireIntegrity(entry?.id === row.id && entry?.key === row.key);
  }
}
