// K3a: the one state of the periods, gathered from the freezes Ledger keeps (spec docs/specs/2026-12-08-period-close-design.md
// §1): the month's calculation closed (F1), the filed 130/303/349 and their rectificativas (F6–F8), the AEAT archive (F10),
// a closed IRPF year (F5); what changed after each — «после подачи» of 303 and 130, «по действующему правилу было бы» of a
// closed year, documents the books have not posted. Reading only: nothing is written, nothing closes.
import { periodChecks, periodStates, type PeriodSources } from "../../../core/periods/state.ts";
import { journalChecks } from "../../../core/periods/journal.ts";
import { currentFreezes, openPeriodJournal } from "./journal.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { euro, romanQuarter } from "../../../core/spain-tax/text.ts";
import { monthStates } from "../billing/month-state.ts";
import { archiveDeclarations } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import { closedYearsTable } from "../irpf/closed-years.ts";
import { filedPeriodsTable } from "../spain-tax/filed-periods.ts";
import { filings } from "../spain-tax/placed-sales.ts";
import type { VatQuarterView } from "../../../core/spain-tax/contract.ts";

export type PeriodsDeps = {
  db: ImportDatabase; today(): string; actor: Actor;
  quarter(year: number, quarter: number): Promise<VatQuarterView>;
  deductions(year: number): Promise<{ afterFiling?: readonly { quarter: number; id: string; title: string; differenceMinor: string }[] }>;
  annual(actor: Actor, year: number): Promise<{ notes: readonly string[] }>;
  pendingDocuments(): Promise<readonly { document: string; title: string; period: { year: number; quarter: number }; on: string }[]>;
};

const tableExists = (db: ImportDatabase, name: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const dayOf = (iso: string) => iso.slice(0, 10);

export function createPeriods(deps: PeriodsDeps) {
  const { db } = deps;
  async function sources(): Promise<PeriodSources> {
    const today = deps.today();
    const months: PeriodSources["months"][number][] = [];
    if (tableExists(db, "ledger_billing_versions")) {
      const closedAt = new Map(db.prepare(`SELECT contract_id, month, json_extract(body, '$.closedAt') AS at FROM ledger_billing_versions v
        WHERE version = (SELECT MAX(version) FROM ledger_billing_versions w WHERE w.contract_id = v.contract_id AND w.month = v.month)`).all()
        .map(row => [`${String(row.contract_id)}\u0000${String(row.month)}`, typeof row.at === "string" ? dayOf(row.at) : null]));
      for (const { contract_id } of db.prepare("SELECT DISTINCT contract_id FROM ledger_billing_versions ORDER BY contract_id").all()) {
        const contract = String(contract_id);
        for (const row of monthStates(db, contract)) months.push({ month: row.month, contract, state: row.state, closedOn: closedAt.get(`${contract}\u0000${row.month}`) ?? null });
      }
    }
    const closedYears: PeriodSources["closedYears"][number][] = [];
    const withView = new Set<number>();
    if (tableExists(db, closedYearsTable)) {
      for (const row of db.prepare(`SELECT year, at, json_extract(body, '$.reason') AS reason, json_type(body, '$.view') AS view FROM ${closedYearsTable} ORDER BY year`).all()) {
        const reason = String(row.reason);
        closedYears.push({ year: Number(row.year), reason: reason === "filed_100" || reason === "migration" ? reason : "closed", on: dayOf(String(row.at)) });
        if (row.view === "object") withView.add(Number(row.year));
      }
    }
    const filed: PeriodSources["filings"][number][] = filings(db).map(row => ({ model: row.model, year: row.year, quarter: row.quarter, provisional: row.provisional,
      on: row.record.filedOn ?? dayOf(row.record.at), amendments: row.amendments?.length ?? 0 }));
    if (tableExists(db, filedPeriodsTable)) {
      for (const row of db.prepare(`SELECT json_extract(body, '$.year') AS year, json_extract(body, '$.quarter') AS quarter, at FROM ${filedPeriodsTable} WHERE id LIKE '130:%' ORDER BY id`).all()) {
        filed.push({ model: "130", year: Number(row.year), quarter: Number(row.quarter), provisional: false, on: dayOf(String(row.at)), amendments: 0 });
      }
    }
    const models = new Set(["130", "303", "349", "100"] as const);
    const archive: PeriodSources["archive"][number][] = archiveDeclarations(db).flatMap(row => models.has(row.model as "100")
      ? [{ model: row.model as "130" | "303" | "349" | "100", year: row.year, quarter: row.model === "100" ? null : row.quarter }] : []);
    const changed: PeriodSources["changed"][number][] = [];
    for (const row of filed.filter(item => item.model === "303")) {
      const view = await deps.quarter(row.year, row.quarter);
      for (const item of view.afterFiling?.rows ?? []) changed.push({ kind: "after_filing", year: row.year, quarter: row.quarter, month: null, document: `${item.kind}:${item.id}`,
        text: `После подачи 303 за ${romanQuarter[row.quarter - 1]} квартал ${row.year}: ${item.title} — база ${euro(item.baseMinor)}, IVA ${euro(item.vatMinor)}` });
    }
    for (const year of [...new Set(filed.filter(item => item.model === "130").map(item => item.year))]) {
      for (const item of (await deps.deductions(year)).afterFiling ?? []) changed.push({ kind: "after_filing", year, quarter: item.quarter, month: null, document: item.id,
        text: `После подачи 130 за ${romanQuarter[item.quarter - 1]} квартал ${year}: ${item.title} — ${euro(item.differenceMinor)}` });
    }
    // A closed year whose snapshot holds its view: what today's rules would give (reading it writes nothing).
    for (const year of withView) {
      for (const note of (await deps.annual(deps.actor, year)).notes) {
        if (note.startsWith("По действующему правилу было бы")) changed.push({ kind: "rule", year, quarter: null, month: null, document: null, text: note });
      }
    }
    for (const row of await deps.pendingDocuments()) {
      if (!closedYears.some(item => item.year === row.period.year) && !filed.some(item => item.model !== "349" && item.year === row.period.year && item.quarter === row.period.quarter)
        && !months.some(item => item.month === row.on.slice(0, 7))) continue;
      changed.push({ kind: "books_pending", year: row.period.year, quarter: row.period.quarter, month: row.on.slice(0, 7), document: row.document,
        text: `Не проведено в книгах: ${row.title}` });
    }
    return { today, months, closedYears, filings: filed, archive, changed };
  }
  return {
    async view() {
      return periodStates(await sources());
    },
    async check() {
      // K3b: until the calculations read the journal (K3d), it and today's freezes must agree; a disagreement is a finding.
      const found = periodChecks(await sources());
      const journal = journalChecks(currentFreezes(db), openPeriodJournal(db).all());
      return { ok: found.ok && journal.length === 0, findings: [...found.findings, ...journal] };
    },
  };
}
export type PeriodsService = ReturnType<typeof createPeriods>;
