// Journals without personal values: the registry journal keeps its records with the personal fields taken out (their
// names, when they changed, apart in ledger_registry_journal_fields); the «IRPF» entries of the tax journal keep the
// non-personal part and the names of the personal fields that changed. The one-time migration rewrites what earlier
// versions wrote — irreversibly: the old values are gone from the journals (they stay only in the current records).
import { changedPersonal, freeTextFields, registryPersonalKind, withoutPersonal, type PersonalKind } from "../../../core/privacy/personal-fields.ts";
import type { ImportDatabase } from "../import.ts";

export const journalFieldsTable = "ledger_registry_journal_fields";
export const journalFieldsTables = [journalFieldsTable] as const;
export const journalFieldsDdl = `
  CREATE TABLE IF NOT EXISTS ${journalFieldsTable} (
    sequence INTEGER PRIMARY KEY NOT NULL, fields TEXT NOT NULL CHECK(json_valid(fields))
  ) STRICT;`;
/** Required fields of a registry record that stay with a placeholder (the record must still read). */
const requiredOf = (kind: string): string[] => kind === "jiraConnection" ? ["email"] : kind === "client" ? ["name"]
  : kind in freeTextFields ? [...freeTextFields[kind as keyof typeof freeTextFields]] : [];

type Body = Record<string, unknown>;
const parse = (value: unknown): Body | null => {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Body : null;
  } catch {
    return null;
  }
};

/** A registry record as the journal keeps it, and the personal fields that changed between its two versions. */
export function registryJournalBodies(kind: string, before: Body | null, after: Body) {
  const personal = registryPersonalKind(kind, before, after);
  if (!personal) return { before, after, changed: [] as string[] };
  return { before: before && withoutPersonal(before, personal, requiredOf(kind)), after: withoutPersonal(after, personal, requiredOf(kind)),
    changed: changedPersonal(before, after, personal) };
}

/** An owner account's journal view as it is kept: without the holder, with the names of the personal fields that changed. */
export function accountJournalView(before: Body | null, after: Body) {
  return { ...withoutPersonal(after, "account"), changed: changedPersonal(before, after, "account") };
}

/** The «IRPF» journal entries with personal values: their kind of record. */
const irpfActions: Record<string, PersonalKind> = { "irpf.saveFamily": "family", "irpf.saveResidence": "residence", "irpf.saveSettings": "yearSettings" };
/** A tax journal entry as it is kept: the non-personal part and the names of the personal fields that changed. */
export function taxJournalDetail(action: string, before: Body | null, after: Body) {
  const kind = irpfActions[action];
  return kind ? { ...withoutPersonal(after, kind), changed: changedPersonal(before, after, kind) } : after;
}

const hasPersonal = (body: Body | null, kind: PersonalKind, required: readonly string[]) =>
  Boolean(body) && changedPersonal(withoutPersonal(body!, kind, required), body, kind).length > 0;

/** The one-time rewrite of earlier journals; a repeat finds nothing to do. Inside the caller's transaction. */
export function redactJournals(db: ImportDatabase, taxJournal?: string) {
  db.exec(journalFieldsDdl);
  let rewritten = 0;
  const exists = (name: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
  if (exists("ledger_registry_journal")) {
    for (const row of db.prepare("SELECT sequence, kind, before_body, after_body FROM ledger_registry_journal ORDER BY sequence").all()) {
      const kind = String(row.kind);
      const before = parse(row.before_body);
      const after = parse(row.after_body);
      const personal = registryPersonalKind(kind, before, after);
      if (!personal || !after || !(hasPersonal(before, personal, requiredOf(kind)) || hasPersonal(after, personal, requiredOf(kind)))) continue;
      const kept = registryJournalBodies(kind, before, after);
      // An entry an earlier rewrite already listed keeps its list; the fields found now join it (review 2, finding 4).
      const listed = db.prepare(`SELECT fields FROM ${journalFieldsTable} WHERE sequence=?`).get(Number(row.sequence));
      const earlier: string[] = listed ? JSON.parse(String(listed.fields)) as string[] : [];
      const fields = [...earlier, ...kept.changed.filter(field => !earlier.includes(field))];
      db.prepare(`INSERT INTO ${journalFieldsTable} (sequence, fields) VALUES (?, ?) ON CONFLICT(sequence) DO UPDATE SET fields=excluded.fields`)
        .run(Number(row.sequence), JSON.stringify(fields));
      db.prepare("UPDATE ledger_registry_journal SET before_body=?, after_body=? WHERE sequence=?")
        .run(kept.before === null ? null : JSON.stringify(kept.before), JSON.stringify(kept.after), Number(row.sequence));
      rewritten++;
    }
  }
  if (exists("ledger_owner_account_journal")) {
    // The view before, per account: what «changed» compares with (an entry already without the holder tells nothing of it).
    const previous = new Map<string, Body>();
    for (const row of db.prepare("SELECT sequence, account, view FROM ledger_owner_account_journal ORDER BY sequence").all()) {
      const view = parse(row.view);
      if (!view || !hasPersonal(view, "account", [])) continue;
      const account = String(row.account);
      db.prepare("UPDATE ledger_owner_account_journal SET view=? WHERE sequence=?")
        .run(JSON.stringify(accountJournalView(previous.get(account) ?? null, view)), Number(row.sequence));
      previous.set(account, view);
      rewritten++;
    }
  }
  if (taxJournal && exists(taxJournal)) {
    // The entry before, per action (and per year where the record is a year's): what «changed» compares with.
    const previous = new Map<string, Body>();
    for (const row of db.prepare(`SELECT rowid AS id, action, detail FROM ${taxJournal} WHERE action IN (${Object.keys(irpfActions).map(() => "?").join(",")})
      ORDER BY at, rowid`).all(...Object.keys(irpfActions))) {
      const action = String(row.action);
      const detail = parse(row.detail);
      if (!detail) continue;
      const key = `${action}:${typeof detail.year === "number" ? detail.year : ""}`;
      // An entry already without values tells nothing of them: the last values known stay what the next one compares with.
      if (!hasPersonal(detail, irpfActions[action], [])) continue;
      db.prepare(`UPDATE ${taxJournal} SET detail=? WHERE rowid=?`).run(JSON.stringify(taxJournalDetail(action, previous.get(key) ?? null, detail)), Number(row.id));
      previous.set(key, detail);
      rewritten++;
    }
  }
  return rewritten;
}
