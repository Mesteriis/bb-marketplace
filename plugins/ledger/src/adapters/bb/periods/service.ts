// K3a: the one state of the periods, gathered from the freezes Ledger keeps (spec docs/specs/2026-12-08-period-close-design.md
// §1): the month's calculation closed (F1), the filed 130/303/349 and their rectificativas (F6–F8), the AEAT archive (F10),
// a closed IRPF year (F5); what changed after each — «после подачи» of 303 and 130, «по действующему правилу было бы» of a
// closed year, documents the books have not posted. Reading only: nothing is written, nothing closes.
import { dryOfPeriod, pendingMonth, periodChecks, periodStates, thresholdClosed, type PeriodSources } from "../../../core/periods/state.ts";
import { documentFreezes, documentYears } from "./documents.ts";
import { stateSources } from "./state-sources.ts";
import { dryLines } from "./dry.ts";
import { moneyText } from "../../../core/money.ts";
import { activeKeys, journalChecks, journalRepeats, monthsWords, nativeKey, periodName, type JournalEntry } from "../../../core/periods/journal.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { loadedEarly } from "../../../core/tax-archive/model.ts";
import { replacementFindings } from "../tax-archive/replacement.ts";
import { createHash } from "node:crypto";
import { registryTransaction } from "../registry/migration.ts";
import { currentFreezes, moveJournal, openPeriodJournal, periodJournalDdl } from "./journal.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { euro, romanQuarter } from "../../../core/spain-tax/text.ts";
import { monthStates } from "../billing/month-state.ts";
import { archiveDeclarations } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import { closedYearsTable } from "../irpf/closed-years.ts";
import { filedPeriodsTable } from "../spain-tax/filed-periods.ts";
import { filings } from "../spain-tax/placed-sales.ts";
import type { VatQuarterView } from "../../../core/spain-tax/contract.ts";
import type { DeductionsView } from "../../../core/irpf/contract.ts";
import { afterClose, compositionText, migrationText, supersedeReason, type CloseComposition, type IncomeRow } from "../../../core/periods/close-snapshot.ts";
import { closeSnapshotsTable, closesInForce, filedParts, openCloseSnapshots } from "./close-snapshots.ts";

export type PeriodsDeps = {
  db: ImportDatabase; today(): string; actor: Actor;
  /** Ledger's time zone: a time entry and a meeting belong to the month of their day there, as the month's calculation counts. */
  timeZone?: string;
  quarter(year: number, quarter: number): Promise<VatQuarterView>;
  deductions(year: number): Promise<{ rows?: DeductionsView["rows"]; afterFiling?: readonly { quarter: number; id: string; title: string; differenceMinor: string }[] }>;
  /** K3c-7 review: «Снять остатки закрытия года» — the IRPF's preview (figures before and after) and the owner's action. */
  leftovers?: {
    preview(actor: Actor, year: number): Promise<{ title: string; assets: string[]; figures: string[]; note: string; token: string }>;
    release(actor: Actor, year: number, confirmation: string): Promise<{ changed: boolean }>;
  };
  /** K3c-3: the quarter's IRPF income as the target counts it now (what a filing of 130 fixes). */
  quarterIncome?(year: number, quarter: number): Promise<readonly IncomeRow[]>;
  annual(actor: Actor, year: number): Promise<{ notes: readonly string[] }>;
  pendingDocuments(): Promise<readonly { document: string; title: string; period: { year: number; quarter: number }; on: string;
    /** As the books name it, its counterparty and its sum (K3b: told apart in the closing dialog). */
    name?: string; counterparty?: string | null; amount?: { minor: string; currency: string } | null }[]>;
  /** K3b: a filed 130 quarter's income now against its snapshot (discrepancy 9). */
  incomeAfterFiling?(year: number): Promise<readonly { quarter: number; differenceMinor: string }[]>;
  /** The work time of the contracts by day, as the month's calculation counts it (time/work.ts). */
  work?(): readonly { day: string; contractId: string }[];
  /** The start's move into the journal: `null` when done, otherwise why not. A read waits for it, never writes itself. */
  moved?(): Promise<string | null>;
};

/** An IRPF refusal of an action started on «Периоды» (its code and words), said as this screen's own. */
async function asPeriods<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (error instanceof Error && (code === "invalid" || code === "conflict")) throw new PeriodsError(code, error.message);
    throw error;
  }
}

/** A refused action of «Периоды», said to the owner. */
export class PeriodsError extends Error {
  readonly code: "invalid" | "conflict";
  constructor(code: "invalid" | "conflict", message: string) {
    super(message);
    this.code = code;
  }
}

/** A sum and its sign never broken across lines (the review of 6217464e: «€» alone at 390): no-break spaces, as the screen's money. */
const unbroken = (text: string) => text.replace(/ /gu, "\u00a0");
/** «Не проведено в книгах: 05.12.2026 · Счёт DEAL/2026/1 · Клиент · 1 210,00 €». */
const pendingText = (row: { title: string; on: string; name?: string; counterparty?: string | null; amount?: { minor: string; currency: string } | null }) =>
  `Не проведено в книгах: ${[row.on.split("-").reverse().join("."), row.name ?? row.title, ...row.name && row.counterparty && !row.name.includes(row.counterparty) ? [row.counterparty] : [],
    ...row.amount ? [unbroken(moneyText(row.amount.minor, row.amount.currency))] : []].join(" · ")}`;
const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const qTitle = (year: number, quarter: number) => periodName(`${year}-Q${quarter}`);

const tableExists = (db: ImportDatabase, name: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const dayOf = (iso: string) => iso.slice(0, 10);

export function createPeriods(deps: PeriodsDeps) {
  const dryViews = () => dryLines(deps.db).map(({ id, at, day, action, text, path, preliminary, period }) =>
    ({ id, at, day, action, text, path, period, ...preliminary ? { preliminary } : {} }));
  const { db } = deps;
  /** K3c-3: the quarter's composition now — what «Закрыть без подачи» fixes and what its snapshot is compared with. */
  async function composition(year: number, quarter: number): Promise<CloseComposition> {
    return { vat: await deps.quarter(year, quarter), deductions: ((await deps.deductions(year)).rows ?? []).filter(row => row.quarter === quarter),
      income: [...await deps.quarterIncome?.(year, quarter) ?? []] };
  }
  /** The active closes without filing: each with its journal entry and the snapshot it wrote (`null` — none). */
  function activeCloses() {
    const entries = openPeriodJournal(db).all();
    const last = new Map(entries.map(entry => [entry.key, entry]));
    const snapshots = openCloseSnapshots(db);
    return [...activeKeys(entries)].flatMap(key => {
      const own = /^close:(\d{4}):([1-4])$/u.exec(key);
      if (!own) return [];
      const entry = last.get(key)!;
      return [{ year: Number(own[1]), quarter: Number(own[2]), entry, snapshot: snapshots.current(entries, key) }];
    });
  }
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
    // The freezes of periods: one reading with the writers' period gate (K3c-1).
    const state = stateSources(db);
    const { closedYears, withView, filings: filed, archive } = state;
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
    for (const year of [...new Set(filed.filter(item => item.model === "130").map(item => item.year))]) {
      for (const item of await deps.incomeAfterFiling?.(year) ?? []) {
        const value = BigInt(item.differenceMinor);
        changed.push({ kind: "after_filing", year, quarter: item.quarter, month: null, document: null,
          text: `После подачи 130 за ${romanQuarter[item.quarter - 1]} квартал ${year}: доход ${value < 0n ? "−" : "+"}${euro((value < 0n ? -value : value).toString())}` });
      }
    }
    // A filed 130's income fixed at the move, not at the filing (a filing before K3b; a year closed and reopened gets it at
    // the next start): said beside its quarter, as «Движение денег» says it for its own year (K3 tails). An empty one — none.
    if (tableExists(db, filedPeriodsTable)) {
      for (const row of db.prepare(`SELECT json_extract(body, '$.year') AS year, json_extract(body, '$.quarter') AS quarter, json_extract(body, '$.incomeAt') AS at
        FROM ${filedPeriodsTable} WHERE id LIKE '130:%' AND json_extract(body, '$.incomeReason') = 'migration' AND json_array_length(body, '$.income') > 0 ORDER BY id`).all()) {
        const year = Number(row.year);
        const quarter = Number(row.quarter);
        const day = civilDay(new Date(String(row.at)), deps.timeZone ?? "Europe/Madrid").split("-").reverse().join(".");
        changed.push({ kind: "after_filing", year, quarter, month: null, document: null,
          text: `Доход 130 за ${romanQuarter[quarter - 1]} квартал ${year} зафиксирован при обновлении Ledger ${day} по данным на ту дату, а не на дату подачи — сверьте с поданной формой.` });
      }
    }
    // K3c-3: a quarter closed without filing — its composition now against its snapshot, both ways; a snapshot fixed at the
    // update said with its day.
    // K3c-7: every closing in force (not reopened), superseded whole or not — its parts not filed are still compared.
    const journalNow = openPeriodJournal(db).all();
    const snapshots = openCloseSnapshots(db);
    for (const close of closesInForce(journalNow).map(row => ({ ...row, snapshot: snapshots.current(journalNow, row.key) }))) {
      if (!close.snapshot || closedYears.some(row => row.year === close.year)) continue;
      for (const line of afterClose(close.year, close.quarter, close.snapshot, await composition(close.year, close.quarter), filedParts(db, close.year, close.quarter))) {
        changed.push({ kind: "after_close", year: close.year, quarter: close.quarter, month: null, ...line });
      }
      if (close.snapshot.reason === "migration") changed.push({ kind: "after_close", year: close.year, quarter: close.quarter, month: null, document: null,
        text: migrationText(close.year, close.quarter, civilDay(new Date(close.snapshot.at), deps.timeZone ?? "Europe/Madrid")) });
    }
    // A closed year whose snapshot holds its view: what today's rules would give (reading it writes nothing).
    for (const year of withView) {
      for (const note of (await deps.annual(deps.actor, year)).notes) {
        if (note.startsWith("По действующему правилу было бы")) changed.push({ kind: "rule", year, quarter: null, month: null, document: null, text: note });
      }
    }
    // Each document told apart by the rule of the closing dialog (day · document · counterparty · sum), in the order of the days.
    // In the period of its placement (K3a review, finding 4): its month when its day is in that quarter, else the quarter's level.
    const pending = [...await deps.pendingDocuments()].sort((a, b) => a.on.localeCompare(b.on));
    for (const row of pending) {
      const month = pendingMonth(row);
      const span = month ? [month] : [1, 2, 3].map(index => `${row.period.year}-${String(row.period.quarter * 3 - 3 + index).padStart(2, "0")}`);
      if (!closedYears.some(item => item.year === row.period.year) && !filed.some(item => item.model !== "349" && item.year === row.period.year && item.quarter === row.period.quarter)
        && !months.some(item => span.includes(item.month))) continue;
      changed.push({ kind: "books_pending", year: row.period.year, quarter: row.period.quarter, month, document: row.document, text: pendingText(row) });
    }
    // K3b: the work of each month, the quarters closed without filing, the journal by period, a reopened year's leftovers.
    // The work of a month (consequence A): the work time the month's calculation of the contract counts — imported Jira
    // worklogs with their contract, Ledger's entries — by the time calendar's own rule (`deps.work`, time/work.ts), and the
    // meetings bound to the contract; each by its day in Ledger's time zone (`civilDay`).
    const zone = deps.timeZone ?? "Europe/Madrid";
    const monthOf = (at: string | number) => civilDay(new Date(at), zone).slice(0, 7);
    const work = (deps.work?.() ?? []).map(row => ({ month: row.day.slice(0, 7), contract: row.contractId }));
    if (tableExists(db, "ledger_meeting_bindings") && tableExists(db, "ledger_meeting_events")) {
      for (const row of db.prepare(`SELECT e.starts_at AS at, b.contract_id AS contract FROM ledger_meeting_events e JOIN ledger_meeting_bindings b
        ON b.contract_id IS NOT NULL AND ((b.scope='meeting' AND (b.subject=e.key OR b.subject=e.meeting_id)) OR (b.scope='series' AND b.subject=e.series))
        WHERE e.removed=0`).all()) work.push({ month: monthOf(Number(row.at)), contract: String(row.contract) });
    }
    if (tableExists(db, "ledger_meeting_bindings") && tableExists(db, "ledger_meeting_recordings")) {
      for (const row of db.prepare(`SELECT r.started_at AS at, b.contract_id AS contract FROM ledger_meeting_recordings r JOIN ledger_meeting_bindings b
        ON b.contract_id IS NOT NULL AND b.scope='meeting' AND b.subject=r.meeting_id`).all()) work.push({ month: monthOf(Number(row.at)), contract: String(row.contract) });
    }
    const { entries, active, last, quarterCloses } = state;
    const leftovers: { year: number; quarters: number[]; writeOffs: number; names: string[] }[] = [];
    for (const [key, entry] of last) {
      if (!key.startsWith("closed_year:") || entry.action !== "reopened") continue;
      const year = Number(entry.period);
      if (closedYears.some(item => item.year === year)) continue;
      // K3c-7 (§6.6): what a filing holds — the filed 130's rows, the write-offs within its dates — is a rule, not a leftover;
      // a write-off whose day no filing (nor another closed year) keeps is one (left by a build before K3c-7).
      const through = thresholdClosed({ filings: filed, archive, closedYears });
      const dayOf = (key: string) => tableExists(db, "ledger_irpf_assets") ? db.prepare("SELECT json_extract(body, '$.inServiceOn') AS day FROM ledger_irpf_assets WHERE id = ?")
        .get(key.slice("write_off:".length))?.day : undefined;
      const own = [...active].filter(item => item.startsWith("write_off:") && last.get(item)!.period === String(year))
        .filter(item => { const day = dayOf(item); return typeof day !== "string" || !through || day > through; });
      const names = own.map(item => {
        const row = tableExists(db, "ledger_irpf_assets") ? db.prepare("SELECT json_extract(body, '$.title') AS title, json_extract(body, '$.inServiceOn') AS day FROM ledger_irpf_assets WHERE id = ?")
          .get(item.slice("write_off:".length)) : undefined;
        return row ? `«${String(row.title)}» от ${String(row.day).split("-").reverse().join(".")}` : item;
      }).sort((a, b) => a.slice(a.lastIndexOf(" ") + 1).split(".").reverse().join("").localeCompare(b.slice(b.lastIndexOf(" ") + 1).split(".").reverse().join("")));
      if (own.length) leftovers.push({ year, quarters: [], writeOffs: own.length, names });
    }
    const journal = entries.map(entry => ({ period: entry.period, action: entry.action, label: entry.label, actor: entry.actor, at: entry.at, reason: entry.reason }));
    return { today, months, closedYears, filings: filed, archive, compositions: state.compositions, changed, work, quarterCloses, journal, leftovers,
      // K3 tails: the freezes of documents and dates; the years with documents start the ribbon too.
      documents: documentFreezes(db, deps.timeZone ?? "Europe/Madrid"),
      // K3c-1: the lines «отказал бы» of the dry mode, shown at their period; nothing is refused.
      dry: dryViews(), documentYears: [...documentYears(db), ...pending.map(row => row.period.year)] };
  }

  /** «договор «DEAL-1» (Клиент)» as the registry names it; an id the registry does not hold stays as it is. */
  function contractName(id: string) {
    if (!tableExists(db, "ledger_registry_records")) return id;
    const row = db.prepare(`SELECT json_extract(c.body, '$.reference') AS reference, json_extract(k.body, '$.name') AS client FROM ledger_registry_records c
      LEFT JOIN ledger_registry_records k ON k.kind = 'client' AND k.id = json_extract(c.body, '$.clientId') WHERE c.kind = 'contract' AND c.id = ?`).get(id);
    if (!row?.reference) return id;
    return `«${String(row.reference)}»${row.client ? ` (${String(row.client)})` : ""}`;
  }

  /** What «Закрыть квартал без подачи» fixes and warns of; refuses a quarter not to be closed so. */
  /** The month versions closed in a quarter (contract, month, last version). */
  function monthVersions(year: number, quarter: number) {
    const months = [0, 1, 2].map(index => `${year}-${String(quarter * 3 - 2 + index).padStart(2, "0")}`);
    return tableExists(db, "ledger_billing_versions") ? db.prepare(`SELECT contract_id, month, MAX(version) AS version FROM ledger_billing_versions
      WHERE month IN (?, ?, ?) GROUP BY contract_id, month ORDER BY month, contract_id`).all(...months)
      .map(row => ({ contract: String(row.contract_id), month: String(row.month), version: Number(row.version) })) : [];
  }
  /**
   * The guard's findings of a quarter (spec §7.4, item 3): months worked and not closed by contract, documents the books have
   * not posted. Said by «Закрыть без подачи» and by a declaration's preview; neither refuses by them.
   */
  async function guardWarnings(all: PeriodSources, year: number, quarter: number, versions = monthVersions(year, quarter)) {
    const months = [0, 1, 2].map(index => `${year}-${String(quarter * 3 - 2 + index).padStart(2, "0")}`);
    const open = new Map<string, string[]>();
    for (const row of all.work ?? []) {
      if (!months.includes(row.month) || versions.some(item => item.contract === row.contract && item.month === row.month)) continue;
      open.set(row.contract, [...open.get(row.contract) ?? [], row.month].sort());
    }
    // A contract as the owner sees it, its months in words; each document by its day, name, counterparty and sum (the probe on real data).
    return [...[...open].sort(([a], [b]) => a.localeCompare(b)).map(([contract, list]) => {
      const unique = [...new Set(list)];
      return `Расчёт не закрыт: договор ${contractName(contract)}, ${monthsWords(unique)}; счёт за ${unique.length > 1 ? "эти месяцы" : "этот месяц"} выйдет в открытом периоде.`;
    }), ...(await deps.pendingDocuments()).filter(row => row.period.year === year && row.period.quarter === quarter)
      .sort((a, b) => a.on.localeCompare(b.on)).map(pendingText)];
  }

  async function closePreview(year: number, quarter: number) {
    const all = await sources();
    const name = qTitle(year, quarter);
    if (all.closedYears.some(row => row.year === year)) throw new PeriodsError("invalid", `Год ${year} закрыт: ${name} уже закрыт годом.`);
    const filing = all.filings.find(row => row.year === year && row.quarter === quarter && row.model !== "349");
    if (filing) throw new PeriodsError("invalid", `${name} подан (модель ${filing.model}): закрывать без подачи нечего.`);
    const first = `${year}-${String(quarter * 3 - 2).padStart(2, "0")}`;
    if (first > all.today.slice(0, 7)) throw new PeriodsError("invalid", `${name} ещё не начался: закрывать нечего.`);
    const versions = monthVersions(year, quarter);
    // K3c-3: the quarter's composition is fixed with the month versions (spec §6.5).
    const own = await composition(year, quarter);
    const fixed = [...versions.map(row => `Расчёт месяца: ${monthsWords([row.month])} · договор ${contractName(row.contract)}, версия ${row.version}`),
      ...compositionText(own)];
    const refs = versions.map(row => ({ store: "ledger_billing_versions", id: `${row.contract}:${row.month}:${row.version}` }));
    // The coordinator's probe: a quarter not ended yet closes too, said first — with its last day.
    const lastDay = new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
    const running = all.today <= lastDay ? [`${name} ещё не закончился: последний день — ${lastDay.split("-").reverse().join(".")}.`] : [];
    const warnings = [...running, ...await guardWarnings(all, year, quarter, versions)];
    const closed = Boolean(all.quarterCloses?.some(row => row.year === year && row.quarter === quarter));
    return { title: `Закрыть ${name} без подачи`, fixed, warnings, refs, closed, composition: own,
      note: "Закрытие фиксирует состояние квартала и показывает «изменено после закрытия»; правки в закрытом квартале пока не запрещены.",
      // The state is no part of the token: a repeat of the same closing with its token succeeds without a new entry.
      token: sha256(["close-quarter-v1", year, quarter, fixed, warnings]) };
  }

  const reopenToken = (year: number, quarter: number, closeId: string) => sha256(["reopen-quarter-v1", year, quarter, closeId]);
  const closeActive = (year: number, quarter: number) => activeKeys(openPeriodJournal(db).all()).has(`close:${year}:${quarter}`);

  /** «Переоткрыть»: only a quarter closed without filing; a filed one has its own way — the rectificativa. */
  async function reopenPreview(year: number, quarter: number) {
    const all = await sources();
    const name = qTitle(year, quarter);
    const filing = all.filings.find(row => row.year === year && row.quarter === quarter && row.model !== "349");
    if (filing) throw new PeriodsError("invalid", `${name} подан (модель ${filing.model}): поданный период не переоткрывается — исправление подаётся rectificativa (303) или complementaria (349) за этот квартал.`);
    if (!all.quarterCloses?.some(row => row.year === year && row.quarter === quarter)) throw new PeriodsError("invalid", `${name} не закрыт без подачи: переоткрывать нечего.`);
    const entry = openPeriodJournal(db).all().filter(row => row.key === `close:${year}:${quarter}` && row.action === "closed").at(-1)!;
    return { text: `${name} снова откроется: закрытие без подачи снимается, запись остаётся в журнале периода.`, token: reopenToken(year, quarter, entry.id) };
  }
  return {
    /** K3c-1: a period's lines «отказал бы» in portions, newest first (the view carries only the latest). */
    dry(year: number, quarter: number | null, after: string | null, limit: number) {
      const own = dryOfPeriod(dryViews(), year, quarter);
      const from = after === null ? 0 : own.findIndex(row => row.id === after) + 1;
      if (from === 0 && after !== null) throw new PeriodsError("conflict", "Строка, после которой читать, не найдена у этого периода: обновите «Периоды».");
      return { lines: own.slice(from, from + limit), total: own.length };
    },
    /**
     * K3c-3, the move at the start: a quarter closed without filing before this version gets its snapshot once, by the
     * composition of that day (`migration`, said beside the quarter). Never waits for the start (it is part of it).
     */
    async fixCloseSnapshots() {
      const missing = activeCloses().filter(row => !row.snapshot);
      let written = 0;
      for (const row of missing) {
        const own = await composition(row.year, row.quarter);
        if (registryTransaction(db, () => openCloseSnapshots(db).add({ entry: row.entry.id, year: row.year, quarter: row.quarter, at: new Date().toISOString(),
          reason: "migration", ...own }))) written++;
      }
      return written;
    },
    async view() {
      await deps.moved?.();
      return periodStates(await sources());
    },
    async check() {
      // The start's move first (a read waits for it; it never writes): no false «not in the journal» in the start's window.
      const failed = await deps.moved?.() ?? null;
      // K3b: until the calculations read the journal (K3d), it and today's freezes must agree; a disagreement is a finding.
      const found = periodChecks(await sources());
      const entries = openPeriodJournal(db).all();
      const journal = [...journalChecks(currentFreezes(db), entries), ...journalRepeats(entries)];
      // A writer since completed the move in its own transaction (review 2, low): the journal agrees — nothing to say.
      const move = failed && journal.length ? [{ period: "Журнал периода",
        text: "Перенос заморозок в журнал периода при запуске не выполнен: заморозки сверяются с неполным журналом. Перезапустите плагин; если повторится — сообщите." }] : [];
      // K3c-3: a quarter closed without filing whose composition is not fixed (the start's move did not run or failed).
      const unfixed = activeCloses().filter(row => !row.snapshot).map(row => ({ period: qTitle(row.year, row.quarter),
        text: "Квартал закрыт без подачи, а состав закрытия не зафиксирован: «изменено после закрытия» не с чем сравнить. Перезапустите плагин; если повторится — сообщите." }));
      // K3d-6b, decision 3: a declaration an earlier build let in before its period ended — kept, named.
      const replaced = tableExists(db, "ledger_tax_archive") ? replacementFindings(db) : [];
      const early = tableExists(db, "ledger_tax_archive") ? db.prepare(`SELECT json_extract(d.body, '$.model') AS model, json_extract(p.body, '$.year') AS year,
          json_extract(p.body, '$.code') AS code, d.recorded_at AS at FROM ledger_tax_archive d JOIN ledger_tax_archive p ON p.id = d.period_id AND p.kind = 'period'
          WHERE d.kind = 'declaration' ORDER BY d.sequence`).all().flatMap(row => {
        const code = String(row.code);
        const text = loadedEarly({ model: String(row.model), year: Number(row.year), code, loadedOn: civilDay(new Date(String(row.at)), "Europe/Madrid") });
        return text ? [{ period: code.endsWith("T") ? qTitle(Number(row.year), Number(code[0])) : `${code} ${row.year}`, text }] : [];
      }) : [];
      return { ok: found.ok && journal.length === 0 && !move.length && !unfixed.length && !early.length && !replaced.length,
        findings: [...move, ...found.findings, ...early, ...replaced, ...journal, ...unfixed] };
    },
    async previewCloseQuarter(year: number, quarter: number) {
      const { refs: _refs, closed: _closed, composition: _composition, ...preview } = await closePreview(year, quarter);
      return preview;
    },
    async closeQuarter(actor: Actor, year: number, quarter: number, confirmation: string) {
      const preview = await closePreview(year, quarter);
      if (preview.token !== confirmation) throw new PeriodsError("conflict", "Предпросмотр закрытия устарел: посмотрите его снова.");
      // The state checked and the entry written in one transaction: a second closing at once (a double click) writes nothing.
      return registryTransaction(db, () => {
        if (closeActive(year, quarter)) return { changed: false };
        db.exec(periodJournalDdl);
        moveJournal(db);
        const id = crypto.randomUUID();
        const at = new Date().toISOString();
        // K3c-3: the composition fixed under the entry's id, the entry refers to it.
        openCloseSnapshots(db).add({ entry: id, year, quarter, at, reason: "close", ...preview.composition });
        openPeriodJournal(db).append([{ id, key: `close:${year}:${quarter}`, level: "quarter", period: `${year}-Q${quarter}`, action: "closed",
          actor: actor.id, at, reason: null, ref: { store: "ledger_period_journal", id: `close:${year}:${quarter}` },
          label: "Квартал закрыт без подачи", fixed: [...preview.refs, { store: closeSnapshotsTable, id }] }]);
        return { changed: true };
      });
    },
    previewReopenQuarter: reopenPreview,
    /**
     * K3d-6b, decision 1: what a declaration of 130, 303 or 349 about to enter the archive fixes (what its load writes,
     * counted by the caller), the close without filing it takes off with what changed against it, the guard's findings.
     */
    async declarationPreview(year: number, quarter: number, model: "130" | "303" | "349",
      filed: { vat?: VatQuarterView; form349?: VatQuarterView["form349"]; deductions?: CloseComposition["deductions"]; income?: readonly IncomeRow[] }) {
      const name = qTitle(year, quarter);
      const lines = compositionText({ vat: filed.vat ?? { rows: [] } as unknown as VatQuarterView, deductions: filed.deductions ?? [], income: filed.income ?? [] });
      const fixed = model === "303" ? lines.slice(0, 1) : model === "130" ? lines.slice(-2)
        : [`Состав 349: строк ${filed.form349?.rows.length ?? 0}, база ${euro(String((filed.form349?.rows ?? []).reduce((sum, row) => sum + BigInt(row.baseMinor), 0n)))}`];
      const close = activeCloses().find(row => row.year === year && row.quarter === quarter);
      const reason = close?.snapshot ? supersedeReason(close.snapshot, model === "303" ? { vat: filed.vat! } : model === "349" ? { form349: filed.form349! }
        : { deductions: filed.deductions ?? [], income: filed.income ?? [] }, quarter) : null;
      const superseded = close ? `${name} закрыт без подачи ${civilDay(new Date(close.entry.at), deps.timeZone ?? "Europe/Madrid").split("-").reverse().join(".")}: подача ${model} снимает эту часть закрытия. ${reason ?? "Состав тот же."}` : null;
      return { fixed, superseded, findings: await guardWarnings(await sources(), year, quarter) };
    },
    async previewReleaseYear(actor: Actor, year: number) {
      if (!deps.leftovers) throw new PeriodsError("invalid", "Снятие остатков закрытия года недоступно.");
      const { title, assets, figures, note, token } = await asPeriods(() => deps.leftovers!.preview(actor, year));
      return { title, assets, figures, note, token };
    },
    async releaseYear(actor: Actor, year: number, confirmation: string) {
      if (!deps.leftovers) throw new PeriodsError("invalid", "Снятие остатков закрытия года недоступно.");
      return asPeriods(() => deps.leftovers!.release(actor, year, confirmation));
    },
    async reopenQuarter(actor: Actor, year: number, quarter: number, reason: string, confirmation: string) {
      const why = reason.trim();
      if (!why) throw new PeriodsError("invalid", "Укажите причину переоткрытия.");
      // Characters, not UTF-16 units (review 2, low): an emoji is one.
      const length = [...why].length;
      if (length > 500) throw new PeriodsError("invalid", `Причина длиннее 500 знаков (сейчас ${length}): сократите её.`);
      // A repeat with the token of a reopening already written (a double click): a success without a new entry.
      const key = `close:${year}:${quarter}`;
      const entries = openPeriodJournal(db).all().filter(row => row.key === key);
      const lastClose = entries.filter(row => row.action === "closed").at(-1);
      if (entries.at(-1)?.action === "reopened" && lastClose && reopenToken(year, quarter, lastClose.id) === confirmation) return { changed: false };
      const preview = await reopenPreview(year, quarter);
      if (preview.token !== confirmation) throw new PeriodsError("conflict", "Предпросмотр переоткрытия устарел: посмотрите его снова.");
      return registryTransaction(db, () => {
        if (!closeActive(year, quarter)) return { changed: false };
        moveJournal(db);
        openPeriodJournal(db).append([{ id: crypto.randomUUID(), key, level: "quarter", period: `${year}-Q${quarter}`, action: "reopened", actor: actor.id,
          at: new Date().toISOString(), reason: why, ref: { store: "ledger_period_journal", id: key }, label: "Квартал закрыт без подачи" }]);
        return { changed: true };
      });
    },
  };
}
export type PeriodsService = ReturnType<typeof createPeriods>;
