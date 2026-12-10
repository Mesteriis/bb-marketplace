import { openAccountStore } from "../accounts/store.ts";
import { keepFirstLabels } from "../personal/first-labels.ts";
import { openPersonalStore } from "../personal/store.ts";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { migratePaymentNumbers, usesLegacyPaymentNumbers } from "../reconciliation/schema.ts";
import { registryTransaction } from "../registry/migration.ts";
import { migrateTimeAssignments } from "../time/store.ts";
import { meetingTables } from "../meetings/store.ts";
import { marksTable } from "../expenses/marks.ts";
import { payrollMarksTable, verifyPayrollMarks } from "../payroll/marks.ts";
import { accountTables, verifyAccountRows } from "../accounts/schema.ts";
import { personalTables, verifyPersonalRows } from "../personal/schema.ts";
import { verifyZenmoneyRows, zenmoneyTables } from "../zenmoney/schema.ts";
import { subscriptionTables, verifySubscriptionRows } from "../subscriptions/schema.ts";
import { spainJournalTable, spainTaxTables, verifySpainTaxRows } from "../spain-tax/schema.ts";
import { irpfFirstTables, irpfRulesTable, irpfTables, verifyIrpfRows } from "../irpf/schema.ts";
import { migrateInvoiceRegimes, migrateResidence } from "../spain-tax/store.ts";
import { cashTables, verifyCashRows } from "../accounts/cash-schema.ts";
import { budgetTables, verifyBudgetRows } from "../budget/schema.ts";
import { exchangeTables, verifyExchangeRows } from "../personal/exchange.ts";
import { goalTables, verifyGoalRows } from "../goals/schema.ts";
import { familyTables, verifyFamilyRows } from "../irpf/family.ts";
import { closedYearsTables, verifyClosedYearRows } from "../irpf/closed-years.ts";
import { filedPeriodsTables, verifyFiledPeriodRows } from "../spain-tax/filed-periods.ts";
import { journalFieldsTables, redactJournals } from "../registry/journal-privacy.ts";
import { taxLinksTables, verifyTaxLinkRows } from "../taxes/links.ts";
import { radarOpportunityTables, radarTables, radarWatchTables, verifyRadarRows } from "../radar/schema.ts";
import { contractReviewTables, verifyContractReviewRows } from "../contract-review/schema.ts";
import { invoiceNumberingTables, invoicePartiesTables, invoiceTables, verifyInvoiceRows } from "../invoices/schema.ts";
import { fixMissingParties } from "../invoices/parties.ts";
import { ledgerDay } from "../../../core/settlements/ledger-day.ts";
import { settlementTables, verifySettlementRows } from "../settlements/schema.ts";
import { booksTables, verifyBookRows } from "../books/store.ts";
import { contractActionTables, verifyContractActionRows } from "../contract-actions/schema.ts";
import { saleRateTables, verifySaleRateRows } from "../spain-tax/sale-rates.ts";
import { clientTerritoryTables, verifyClientTerritoryRows } from "../spain-tax/client-territory.ts";
import { verifyZenmoneyOutsideRows, zenmoneyOutsideTables } from "../zenmoney/schema.ts";
import { cbrEurTables, verifyCbrEurRows } from "../russia-tax/cbr-store.ts";
import { ecbRateTables, ecbRunTables, verifyEcbRateRows, verifyEcbRunRows } from "../spain-tax/ecb-rates.ts";
import { cbrHistoryTables, verifyCbrHistoryRows } from "../russia-tax/cbr-history.ts";
import { followJournal, periodJournalTables, verifyPeriodJournalRows } from "../periods/journal.ts";
import { periodDryTables, verifyPeriodDryRows } from "../periods/dry.ts";
import { closeSnapshotsTables, verifyCloseSnapshotRows } from "../periods/close-snapshots.ts";
import { exchangeDealTables, verifyExchangeDealRows } from "../personal/exchange-deals.ts";
import { storedMoves, postSettlements } from "../settlements/register.ts";
import { randomUUID } from "node:crypto";
import { openInvoiceDocuments } from "../invoices/documents.ts";
import { ownerAccount } from "../../../core/accounts/model.ts";
import { verifyNonInvoiceReceipts } from "./reconciliation.ts";
import { verifyLedgerData } from "./verify.ts";
import { historicLayouts } from "./history.ts";

// Explicitly excludes authentication, settings and installation-specific state.
const nonInvoiceTable = "ledger_bank_non_invoice";
const timeAssignmentsTable = "ledger_time_assignments";
const previousTables = [
  "imported_invoices", "imported_worklogs", "mactower_connections", "mactower_import_runs",
  "ledger_registry_records", "ledger_registry_files", "ledger_registry_journal",
  "ledger_time_entries", timeAssignmentsTable,
  "ledger_billing_versions", "ledger_billing_confirmations", "ledger_billing_documents",
  "ledger_expenses", "ledger_expense_originals", "ledger_confirmed_compensations", "ledger_bank_operations", "ledger_bank_payments",
  "ledger_tax_archive", "ledger_gestoria_exports",
  "ledger_tax_planning_profiles", "ledger_tax_planning_profile_closures", "ledger_tax_planning_scenarios",
  "ledger_tax_planning_forecasts", "ledger_tax_planning_ack", "ledger_tax_planning_annual_payments",
  "ledger_tax_planning_bank_matches",
] as const;
const documentsTable = "ledger_documents";
const beforeDocuments = [...previousTables, nonInvoiceTable] as const;
const beforeMeetings = [...beforeDocuments, documentsTable] as const;
// Expense marks shipped before payroll marks: a snapshot may hold both, marks only, or neither.
const beforeMarks = [...beforeMeetings, ...meetingTables] as const;
const beforePayroll = [...beforeMarks, marksTable] as const;
const beforeAccounts = [...beforePayroll, payrollMarksTable] as const;
// The owner's accounts came after payroll marks (64effd78): older snapshots restore without them.
const beforePersonal = [...beforeAccounts, ...accountTables] as const;
// Personal labels, categories and rules came after the accounts (b8f67950).
const beforeZenmoney = [...beforePersonal, ...personalTables] as const;
// The ZenMoney sync came after the personal operations (f33851d6).
const beforeSubscriptions = [...beforeZenmoney, ...zenmoneyTables] as const;
// The owner's subscription decisions came after ZenMoney (4f6193a6).
const beforeSpainTax = [...beforeSubscriptions, ...subscriptionTables] as const;
// «Налоги Испании» (suppliers, invoice regimes, filed results, tax residence) came after the cashflow (be66eb42).
const beforeIrpf = [...beforeSpainTax, ...spainTaxTables] as const;
// «IRPF» (fixed assets, the year's decisions) came after «Налоги Испании» A (af0c7694).
const beforeLowValueRules = [...beforeIrpf, ...irpfFirstTables] as const;
// The owner's escaso valor versions came after 56170d9f.
const beforeBudget = [...beforeLowValueRules, irpfRulesTable] as const;
// Cash wallets' counts and the family budget came after e41d610a.
const beforeGoals = [...beforeBudget, ...cashTables, ...budgetTables, ...exchangeTables] as const;
// Savings goals and the family questionnaire came after 8efa84d1.
const beforeRadar = [...beforeGoals, ...goalTables, ...familyTables] as const;
// «Фискальный радар» (findings, proposals with verdicts, runs, journal, settings) came after dc216800.
const beforeOpportunities = [...beforeRadar, ...radarWatchTables] as const;
// Its opportunities, their proposals and the owner's questionnaire came after ec626479.
const beforeClosedYears = [...beforeOpportunities, ...radarOpportunityTables] as const;
// What closed IRPF years were counted from and what filed quarters were filed with came after a16f58ec.
// The names of personal fields a registry journal entry changed (their values are no longer journalled) came with them.
const beforeTaxLinks = [...beforeClosedYears, ...closedYearsTables, ...filedPeriodsTables, ...journalFieldsTables] as const;
// The owner's word on what paid a tax obligation that «требует сверки» came after e087c122.
const beforeK1 = [...beforeTaxLinks, ...taxLinksTables] as const;
// «Учётное ядро» K1 (manual invoices, payments over invoices, the settlements register), K1b (series codes, documents
// at an invoice) and the parties fixed for invoices not issued by the new path came on their branch, merged after the
// installed version's audit fixes (b38d3f11): a copy of that branch's c78f004f is restored by column names (history.ts).
const beforeContractReview = [...beforeK1, ...invoiceTables, ...settlementTables, ...invoiceNumberingTables, ...invoicePartiesTables] as const;
// «Юридическая оценка договора» (settings, profiles, masked texts, runs, assessments with verdicts and the owner's decisions,
// journal) came after 914ec73d.
const beforeBooks = [...beforeContractReview, ...contractReviewTables] as const;
// «Книги» (K2a): the record books' entries, added after the contract review (7f7443f6); a copy made before restores without them.
const beforeContractActions = [...beforeBooks, ...booksTables] as const;
// Quick actions on a contract (packages of documents), added after the books; a copy made before restores without them.
const beforeSaleRates = [...beforeContractActions, ...contractActionTables] as const;
// The owner's rates of invoices in another currency (fx income, slice 3) came after the contract actions.
const beforeCbrRates = [...beforeSaleRates, ...saleRateTables] as const;
// The Bank of Russia's euro rates Ledger stores and the runs of the step that fills them (small slice 10) came after the
// owner's rates of invoices; a copy made before restores without them (the next run fills them again).
const beforeEcbRates = [...beforeCbrRates, ...cbrEurTables] as const;
// The ECB's reference quotes the owner asked for (ECB rate slice) came after the Bank of Russia's rates.
const beforeEcbRuns = [...beforeEcbRates, ...ecbRateTables] as const;
// The runs of the step that keeps the ECB's history (rates history slice) came after the quotes; a copy made before restores
// without them, and the next run takes the history on from the quotes it brings.
const beforeCbrHistory = [...beforeEcbRuns, ...ecbRunTables] as const;
// The Bank of Russia's history (the days of setting and its runs) came after the ECB's runs, in the same slice.
const beforePeriodJournal = [...beforeCbrHistory, ...cbrHistoryTables] as const;
// The period journal (K3b) came after the rates history; a copy made before restores without it, and the move after the
// restore writes it from the copy's freezes once.
const beforePeriodDry = [...beforePeriodJournal, ...periodJournalTables] as const;
// The lines «отказал бы» of K3c's dry mode came after the period journal; a copy made before restores without them.
const beforeCloseSnapshots = [...beforePeriodDry, ...periodDryTables] as const;
// The snapshots of quarters closed without filing (K3c-3) came after the dry mode; a copy made before restores without them
// (the start's move fixes the closed quarters' composition again, `migration`).
const beforeExchangeDeals = [...beforeCloseSnapshots, ...closeSnapshotsTables] as const;
// Exchange deals (small slice 18: debits and credits, expected credits a statement closes) came after the close snapshots;
// a copy made before restores without them (its pairs read as deals as before).
const beforeClientTerritory = [...beforeExchangeDeals, ...exchangeDealTables] as const;
// The owner's mark of a business client outside the territory of IVA (tax audit of 10.12.2026, item 7) came after the
// exchange deals; a copy made before restores without it (no client is marked).
const beforeZenmoneyOutside = [...beforeClientTerritory, ...clientTerritoryTables] as const;
// The owner's answers on ZenMoney accounts not bound in Ledger (small slice 20) came after the client's territory; a copy
// made before restores without them (no account answered: the operations count as before).
const tables = [...beforeZenmoneyOutside, ...zenmoneyOutsideTables] as const;

/**
 * The snapshot's tables as groups in the order they shipped: each prefix of the groups is the layout of an earlier release,
 * and a copy it made must restore (tests/backup/layouts.test.ts checks every prefix is accepted). A new group goes last
 * here and in `tables`, and the layout before it into `acceptedLayouts`.
 */
export const snapshotGroups: readonly (readonly string[])[] = [previousTables, [nonInvoiceTable], [documentsTable], meetingTables, [marksTable],
  [payrollMarksTable], accountTables, personalTables, zenmoneyTables, subscriptionTables, spainTaxTables, irpfFirstTables, [irpfRulesTable],
  [...cashTables, ...budgetTables, ...exchangeTables], [...goalTables, ...familyTables], radarWatchTables, radarOpportunityTables,
  [...closedYearsTables, ...filedPeriodsTables, ...journalFieldsTables], taxLinksTables,
  [...invoiceTables, ...settlementTables, ...invoiceNumberingTables, ...invoicePartiesTables], contractReviewTables, booksTables, contractActionTables,
  saleRateTables, cbrEurTables, ecbRateTables, ecbRunTables, cbrHistoryTables, periodJournalTables, periodDryTables, closeSnapshotsTables, exchangeDealTables, clientTerritoryTables,
  zenmoneyOutsideTables];
export const snapshotTables: readonly string[] = tables;
/** Every layout a copy may come in: this release's and each earlier one's (the longest first). */
const acceptedLayouts = [tables, beforeZenmoneyOutside, beforeClientTerritory, beforeExchangeDeals, beforeCloseSnapshots, beforePeriodDry, beforePeriodJournal, beforeCbrHistory, beforeEcbRuns, beforeEcbRates, beforeCbrRates, beforeSaleRates, beforeContractActions, beforeBooks, beforeContractReview, beforeK1, beforeTaxLinks, beforeClosedYears,
  beforeOpportunities, beforeRadar, beforeGoals, beforeBudget, beforeLowValueRules, beforeIrpf, beforeSpainTax, beforeSubscriptions, beforeZenmoney,
  beforePersonal, beforeAccounts, beforePayroll, beforeMarks, beforeMeetings, beforeDocuments, previousTables] as const;
export const snapshotAcceptedLayouts: readonly (readonly string[])[] = acceptedLayouts;

const cell = z.union([z.null(), z.string(), z.number().refine(value =>
  !Number.isInteger(value) || Number.isSafeInteger(value)), z.strictObject({ base64: z.base64() })]);
const envelope = z.strictObject({
  version: z.literal(1),
  schema: z.hash("sha256"),
  capturedAt: z.iso.datetime(),
  tables: z.record(z.string(), z.array(z.array(cell))),
});
type Snapshot = z.infer<typeof envelope>;
type Schema = ReturnType<typeof schema>;

const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';

function schema(db: ImportDatabase, includedTables: readonly (typeof tables)[number][] = tables) {
  const marker = db.prepare("SELECT version FROM main.ledger_registry_schema").all();
  if (marker.length !== 1 || marker[0].version !== 1) throw new Error("Схема реестра несовместима со снимком.");
  const objects = db.prepare(`SELECT type, name, tbl_name, sql FROM main.sqlite_schema
    WHERE sql IS NOT NULL AND tbl_name IN (${includedTables.map(() => "?").join(",")})
    ORDER BY type DESC, name`).all(...includedTables);
  if (objects.some(row => row.type !== "table" && row.type !== "index")) {
    throw new Error("Схема Ledger содержит неподдерживаемые объекты.");
  }
  const columns = includedTables.map(table => {
    const list = db.prepare("SELECT name, hidden FROM pragma_table_xinfo(?, 'main') ORDER BY cid").all(table);
    if (!list.length || list.some(row => row.hidden !== 0) || !objects.some(row => row.type === "table" && row.name === table)) {
      throw new Error("Схема Ledger неполная или несовместимая.");
    }
    return list.map(row => String(row.name));
  });
  const digestFor = (entries: typeof objects, included: typeof columns) =>
    sha256(JSON.stringify([marker, entries, included]));
  const assignmentIndex = includedTables.indexOf(timeAssignmentsTable);
  const legacyAssignmentColumns = columns.map((names, index) =>
    index === assignmentIndex ? names.filter(name => name !== "contract_id") : names);
  // Reverse stored DDL changes to recognize older snapshot fingerprints.
  const legacyAssignments = (entries: typeof objects) => entries.map(row =>
    row.name === timeAssignmentsTable && typeof row.sql === "string"
      ? { ...row, sql: row.sql.replace(", contract_id TEXT,", ",") } : row);
  const integerPayments = (entries: typeof objects) => entries.map(row =>
    row.name === "ledger_bank_payments" && typeof row.sql === "string"
      ? { ...row, sql: row.sql.replace("number ANY NOT NULL", "number INTEGER NOT NULL") } : row);

  const snapshotLayouts = acceptedLayouts
    .filter(group => group.length <= includedTables.length)
    .flatMap(group => {
      const entries = objects.filter(row => group.some(table => table === row.tbl_name));
      const currentColumns = columns.slice(0, group.length);
      const oldColumns = legacyAssignmentColumns.slice(0, group.length);
      return [
        { columns: currentColumns, digest: digestFor(entries, currentColumns) },
        { columns: currentColumns, digest: digestFor(integerPayments(entries), currentColumns) },
        { columns: oldColumns, digest: digestFor(legacyAssignments(entries), oldColumns) },
        { columns: oldColumns, digest: digestFor(legacyAssignments(integerPayments(entries)), oldColumns) },
      ];
    });
  return { columns, objects, digest: digestFor(objects, columns), integerDigest: digestFor(integerPayments(objects), columns), snapshotLayouts };
}

export class SnapshotSizeError extends Error {
  constructor() { super("Снимок Ledger превышает установленный размер."); }
}

export function capture(db: ImportDatabase, capturedAt: string, limit: number): Buffer {
  return registryTransaction(db, () => {
    const layout = schema(db);
    const chunks: Buffer[] = [];
    let total = 0;
    function append(value: string) {
      total += Buffer.byteLength(value);
      if (total > limit) throw new SnapshotSizeError();
      chunks.push(Buffer.from(value));
    }
    append(`{"version":1,"schema":"${layout.digest}","capturedAt":${JSON.stringify(capturedAt)},"tables":{`);
    for (const [index, table] of tables.entries()) {
      append(`${index ? "," : ""}"${table}":[`);
      const columns = layout.columns[index];
      const width = columns.map(column => `coalesce(length(CAST(${quote(column)} AS BLOB)),0)`).join("+");
      const next = db.prepare(`SELECT CAST(rowid AS TEXT) AS backup_rowid, ${width} AS backup_width
        FROM main.${table} WHERE rowid >= CAST(? AS INTEGER) ORDER BY rowid LIMIT 1`);
      const read = db.prepare(`SELECT ${columns.map(quote).join(",")} FROM main.${table} WHERE rowid=CAST(? AS INTEGER)`);
      let cursor = "-9223372036854775808";
      let separator = "";
      for (let entry = next.get(cursor); entry; entry = next.get(cursor)) {
        if (Number(entry.backup_width) > limit - total) throw new SnapshotSizeError();
        const key = String(entry.backup_rowid);
        const row = read.get(key);
        if (!row) throw new Error("Строка Ledger недоступна внутри снимка.");
        const values = columns.map(column => {
          const value = row[column];
          return cell.parse(value instanceof Uint8Array ? { base64: Buffer.from(value).toString("base64") } : value);
        });
        append(separator + JSON.stringify(values));
        separator = ",";
        if (key === "9223372036854775807") break;
        cursor = String(BigInt(key) + 1n);
      }
      append("]");
    }
    append("}}");
    verify(db);
    return Buffer.concat(chunks, total);
  });
}

function verify(db: ImportDatabase) {
  for (const table of tables) {
    if (db.prepare(`PRAGMA main.foreign_key_check(${table})`).get()) {
      throw new Error("Нарушена целостность ссылок снимка Ledger.");
    }
  }
  verifyLedgerData(db);
  verifyNonInvoiceReceipts(db);
  verifyPayrollMarks(db);
  verifyPersonalRows(db);
  verifyZenmoneyRows(db);
  verifySubscriptionRows(db);
  verifySpainTaxRows(db);
  verifyIrpfRows(db);
  verifyCashRows(db);
  verifyBudgetRows(db);
  verifyExchangeRows(db);
  verifyExchangeDealRows(db);
  verifyGoalRows(db);
  verifyFamilyRows(db);
  verifyClosedYearRows(db);
  verifyFiledPeriodRows(db);
  verifyTaxLinkRows(db);
  verifyRadarRows(db);
  verifyContractReviewRows(db);
  verifyInvoiceRows(db);
  verifySettlementRows(db);
  verifyBookRows(db);
  verifyContractActionRows(db);
  verifySaleRateRows(db);
  verifyClientTerritoryRows(db);
  verifyZenmoneyOutsideRows(db);
  verifyCbrEurRows(db);
  verifyEcbRateRows(db);
  verifyEcbRunRows(db);
  verifyCbrHistoryRows(db);
  verifyPeriodJournalRows(db);
  verifyPeriodDryRows(db);
  verifyCloseSnapshotRows(db);
  verifyAccountRows(db, row => {
    try {
      const secret = row.requisites === null ? {} : JSON.parse(String(row.requisites));
      return ownerAccount.safeParse({ ...JSON.parse(String(row.body)), ...secret }).data?.id === row.id;
    } catch {
      return false;
    }
  });
}

/** What a snapshot fills: each of its tables with the columns its rows carry, in order. */
type Fill = readonly (readonly [string, readonly string[]])[];

function insert(db: ImportDatabase, fill: Fill, snapshot: Snapshot) {
  db.exec("PRAGMA defer_foreign_keys = ON");
  for (const [table, columns] of fill) {
    if (!(snapshot.tables[table] ?? []).length) continue;
    const put = db.prepare(`INSERT INTO main.${table} (${columns.map(quote).join(",")}) VALUES (${columns.map(() => "?").join(",")})`);
    for (const row of snapshot.tables[table] ?? []) {
      put.run(...row.map(value => value !== null && typeof value === "object" ? Buffer.from(value.base64, "base64") : value));
    }
  }
  verify(db);
}

const incompatible = () => new Error("Схема профиля несовместима со снимком Ledger.");

/**
 * The tables and columns a snapshot fills: a layout of a release (the current tables or a prefix of them), else a layout of
 * an intermediate build from the catalog, restored by column names — a table of it in a format the current one cannot take
 * (a column gone, or a required new one missing) is refused only when the snapshot has rows in it.
 */
function checkLayout(db: ImportDatabase, layout: Schema, snapshot: Snapshot): Fill {
  const columns = layout.snapshotLayouts.find(item => item.digest === snapshot.schema)?.columns;
  if (columns) {
    if (Object.keys(snapshot.tables).length !== columns.length ||
        columns.some((names, i) => !snapshot.tables[tables[i]]?.every(row => row.length === names.length))) throw incompatible();
    return columns.map((names, index) => [tables[index], names] as const);
  }
  const historic = historicLayouts.find(item => item.digest === snapshot.schema);
  if (!historic || Object.keys(snapshot.tables).length !== historic.tables.length) throw incompatible();
  const current = new Map(tables.map((table, index) => [table as string, layout.columns[index]]));
  for (const [table, names] of historic.tables) {
    const rows = snapshot.tables[table];
    const own = current.get(table);
    if (!rows || !own || !rows.every(row => row.length === names.length)) throw incompatible();
    if (!rows.length) continue;
    const required = db.prepare("SELECT name FROM pragma_table_info(?, 'main') WHERE \"notnull\"=1 AND dflt_value IS NULL AND pk=0").all(table)
      .map(row => String(row.name));
    if (names.some(name => !own.includes(name)) || required.some(name => !names.includes(name))) {
      throw new Error(`Снимок промежуточной сборки ${historic.revision}: таблица ${table} в прежнем формате с данными — не восстанавливается.`);
    }
  }
  return historic.tables;
}

export function decode(bytes: Uint8Array): Snapshot {
  return envelope.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
}

export function preview(db: ImportDatabase, snapshot: Snapshot) {
  const layout = registryTransaction(db, () => schema(db));
  const columns = checkLayout(db, layout, snapshot);
  const scratch = new DatabaseSync(":memory:");
  try {
    for (const object of layout.objects) scratch.exec(String(object.sql));
    registryTransaction(scratch, () => insert(scratch, columns, snapshot));
  } finally {
    scratch.close();
  }
  return Object.fromEntries(tables.map(table => [table, snapshot.tables[table]?.length ?? 0]));
}

/**
 * Restores a copy into an empty profile. The data is in when the call returns (its refusals — a profile not empty, a copy
 * that fails its checks — reject the promise, never throw); the running plugin's own steps after it (`afterRestore`: what
 * its start writes from the data — K3d-R) are the rest of the promise: a failed step rejects it.
 */
export async function restore(db: ImportDatabase, snapshot: Snapshot): Promise<void> {
  registryTransaction(db, () => {
    const layout = schema(db);
    const columns = checkLayout(db, layout, snapshot);
    if (tables.some(table => db.prepare(`SELECT 1 FROM main.${table} LIMIT 1`).get())) {
      throw new Error("Для восстановления нужен пустой профиль Ledger.");
    }
    insert(db, columns, snapshot);
    // Copies up to af0c7694 name regime 4 `non_eu_reverse`.
    migrateInvoiceRegimes(db);
    // Copies up to 709cad18 keep one country of residence a year.
    migrateResidence(db);
    // Copies before a075d4bb journalled personal values: the restored journals lose them in the same transaction.
    redactJournals(db, spainJournalTable);
    // Copies up to 3e82031c carry no settlements register: posting the restored documents fills it; a newer copy
    // already holds every move, and posting adds none.
    postSettlements(db, new Date().toISOString());
    // The same procedure as the plugin's start (tech audit 18): receipts of the earlier reconciliation's links at
    // invoices with a series number, once each — the restored profile is ready when restore returns.
    openInvoiceDocuments(db, () => new Date().toISOString()).legacyReceipts({ id: "ledger" }, () => storedMoves(db), randomUUID);
    // The restored invoices without fixed parties take them from the restored card, marked (review of the K1 audit, 3).
    fixMissingParties(db, ledgerDay());
  });
  // The owner's accounts follow the restored registry and statements now, and the restored operations get their first
  // labels (the copy's rules), not at the first read (small slice 12).
  openAccountStore(db).sync();
  const personal = openPersonalStore(db);
  registryTransaction(db, () => keepFirstLabels(personal));
  // K3b: the restored freezes enter the period journal once — the move, as at a start (a copy carrying its journal adds
  // nothing).
  registryTransaction(db, () => followJournal(db, { actor: "ledger", at: new Date().toISOString(), reason: "migration" }));
  // K3c-3.1, K3d-R: what the start writes from the data and needs the running services (the closed years' inputs, the filed
  // quarters, the provisional lists, the closing snapshots) — asked of the plugin running on this profile, before the
  // restore answers.
  await Promise.all((restoredActions.get(db) ?? []).map(action => action()));
}

const restoredActions = new WeakMap<object, (() => void | Promise<void>)[]>();
/** The running plugin's own step after a restore of its profile, as at its start (reads wait for it; its failure is the restore's). */
export function afterRestore(db: ImportDatabase, action: () => void | Promise<void>) {
  restoredActions.set(db, [...restoredActions.get(db) ?? [], action]);
}

export function initializeBackupProfile(source: ImportDatabase, target: ImportDatabase) {
  return registryTransaction(target, () => {
    const layout = schema(source);
    if (!target.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' LIMIT 1").get()) {
      target.exec("CREATE TABLE ledger_registry_schema (version INTEGER PRIMARY KEY); INSERT INTO ledger_registry_schema VALUES (1)");
      for (const object of layout.objects) target.exec(String(object.sql));
    }
    if (layout.columns[tables.indexOf(timeAssignmentsTable)].includes("contract_id")) migrateTimeAssignments(target);
    const hasTable = (table: string) => Boolean(
      target.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table),
    );
    const present = tables.filter(table => hasTable(table));
    const expected = schema(source, present);
    if (expected.integerDigest !== expected.digest && usesLegacyPaymentNumbers(target) &&
        expected.integerDigest === schema(target, present).digest) {
      migratePaymentNumbers(target);
    }
    if (schema(target, present).digest === expected.digest) {
      for (const object of layout.objects.filter(row =>
        (row.tbl_name === nonInvoiceTable || row.tbl_name === documentsTable || row.tbl_name === marksTable ||
          row.tbl_name === payrollMarksTable || accountTables.some(table => table === row.tbl_name) ||
          personalTables.some(table => table === row.tbl_name) || zenmoneyTables.some(table => table === row.tbl_name) ||
          subscriptionTables.some(table => table === row.tbl_name) || spainTaxTables.some(table => table === row.tbl_name) ||
          irpfTables.some(table => table === row.tbl_name) || cashTables.some(table => table === row.tbl_name) ||
          budgetTables.some(table => table === row.tbl_name) || exchangeTables.some(table => table === row.tbl_name) ||
          goalTables.some(table => table === row.tbl_name) || familyTables.some(table => table === row.tbl_name) ||
          radarTables.some(table => table === row.tbl_name) || closedYearsTables.some(table => table === row.tbl_name) ||
          filedPeriodsTables.some(table => table === row.tbl_name) || journalFieldsTables.some(table => table === row.tbl_name) ||
          taxLinksTables.some(table => table === row.tbl_name) || invoiceTables.some(table => table === row.tbl_name) ||
          invoiceNumberingTables.some(table => table === row.tbl_name) || invoicePartiesTables.some(table => table === row.tbl_name) ||
          settlementTables.some(table => table === row.tbl_name) || contractReviewTables.some(table => table === row.tbl_name) ||
          booksTables.some(table => table === row.tbl_name) || contractActionTables.some(table => table === row.tbl_name) ||
          saleRateTables.some(table => table === row.tbl_name) || cbrEurTables.some(table => table === row.tbl_name) ||
          ecbRateTables.some(table => table === row.tbl_name) || ecbRunTables.some(table => table === row.tbl_name) ||
          cbrHistoryTables.some(table => table === row.tbl_name) || periodJournalTables.some(table => table === row.tbl_name) ||
          periodDryTables.some(table => table === row.tbl_name) || closeSnapshotsTables.some(table => table === row.tbl_name) ||
          exchangeDealTables.some(table => table === row.tbl_name) || clientTerritoryTables.some(table => table === row.tbl_name)
          || zenmoneyOutsideTables.some(table => table === row.tbl_name)
          || meetingTables.some(table => table === row.tbl_name)) && !present.some(table => table === row.tbl_name),
      )) target.exec(String(object.sql));
    }
    const restoredLayout = schema(target);
    if (restoredLayout.digest !== layout.digest) throw new Error("Схема отдельного профиля несовместима.");
    return tables.some(table => target.prepare(`SELECT 1 FROM main.${table} LIMIT 1`).get());
  });
}
