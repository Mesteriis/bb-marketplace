// Small slice 15: the rate of an invoice in another currency put in by itself — at the issue, from the history at hand (no
// network), or after a successful load of the ECB rates for an invoice marked «ждёт официального курса». The mark and
// each rate put in are entries of the journal of «Налоги Испании» (in the backups; an earlier build ignores them); the rate
// is stored as the owner's is (its source says it was put in by Ledger), so a base of an earlier build reads it. A rate
// the owner saved is never touched: an invoice with a rate is not looked at. Reads write nothing.
import { autoSaleRate, waitingText, type AutoRate } from "../../../core/spain-tax/auto-rate.ts";
import { ecbWindowDays } from "../../../core/spain-tax/ecb-rate.ts";
import { periodGate } from "../../../core/periods/gate.ts";
import type { ImportDatabase } from "../import.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";
import { stateSources } from "../periods/state-sources.ts";
import { openEcbRates, openEcbRuns } from "./ecb-rates.ts";
import { readSaleRates, saveSaleRate } from "./sale-rates.ts";
import { spainJournalTable } from "./schema.ts";

/** The journal's author of what Ledger does here by itself. */
export const autoRateActor = "ledger:ecb";
const actions = { set: "autoSaleRate", wait: "saleRate.waiting", skip: "saleRate.autoSkipped" } as const;

const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const has = (db: ImportDatabase, table: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table));

/** What the rate of `invoiceId` would be now; `null` — not an invoice in another currency. */
function decide(db: ImportDatabase, invoiceId: string, today: string): AutoRate | null {
  const invoice = readInvoiceCatalog(db).invoices.find(row => row.id === invoiceId);
  if (!invoice || invoice.currency === "EUR" || invoice.state === "draft") return null;
  const devengo = invoice.operationOn ?? invoice.issuedOn;
  const contour = invoice.contractId && has(db, "ledger_registry_records")
    ? db.prepare(`SELECT json_extract(body, '$.contour') AS contour FROM ledger_registry_records WHERE kind='settlement'
      AND json_extract(body, '$.contractId')=?`).get(invoice.contractId)?.contour : null;
  const last = openEcbRuns(db).last();
  const verdict = periodGate(stateSources(db), devengo, "invoice.rate");
  return autoSaleRate({
    currency: invoice.currency, devengo, today,
    contour: contour === "employment" || contour === "autonomo" ? contour : null,
    coverage: last?.coverage[invoice.currency] ?? null,
    unpublished: last?.unpublished?.[invoice.currency] !== undefined,
    quotes: openEcbRates(db).quotes(invoice.currency, shift(devengo, -ecbWindowDays), devengo),
    frozen: verdict.kind === "allow" ? null : verdict.text, reopens: verdict.state === "closed",
  });
}

function record(db: ImportDatabase, action: string, detail: object) {
  db.prepare(`INSERT INTO ${spainJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
    .run(autoRateActor, new Date().toISOString(), action, JSON.stringify(detail));
}

/** Writes what was decided; the caller's transaction. */
function apply(db: ImportDatabase, invoiceId: string, decided: AutoRate) {
  if (decided.kind === "set") {
    const rate = { invoiceId, ...decided.rate };
    if (saveSaleRate(db, rate)) record(db, actions.set, rate);
  } else if (decided.kind === "wait") record(db, actions.wait, { invoiceId });
  // `frozen` — skipped for its period: looked at again after each load (review of small slice 15, B).
  else record(db, actions.skip, { invoiceId, reason: decided.reason, ...decided.frozen ? { frozen: true } : {} });
}

/** At the issue of an invoice in another currency, inside the issue's transaction: the rate, the mark or the reason. */
export function rateOnIssue(db: ImportDatabase, invoiceId: string, today: string) {
  if (readSaleRates(db).has(invoiceId)) return;
  const decided = decide(db, invoiceId, today);
  if (decided) apply(db, invoiceId, decided);
}

/** The last word of the journal on each invoice's rate by itself: waiting, put in, or why not. */
export function autoRateStates(db: ImportDatabase): Map<string, { action: string; reason?: string; frozen?: true }> {
  const states = new Map<string, { action: string; reason?: string; frozen?: true }>();
  if (!has(db, spainJournalTable)) return states;
  for (const row of db.prepare(`SELECT action, detail FROM ${spainJournalTable} WHERE action IN (?, ?, ?) ORDER BY sequence`)
    .all(actions.set, actions.wait, actions.skip)) {
    const detail = JSON.parse(String(row.detail)) as { invoiceId?: string; reason?: string; frozen?: unknown };
    if (typeof detail.invoiceId === "string") states.set(detail.invoiceId, { action: String(row.action), ...detail.reason ? { reason: detail.reason } : {},
      ...detail.frozen === true ? { frozen: true as const } : {} });
  }
  return states;
}

/**
 * After a load of the ECB rates, in its own transaction: the invoices marked as waiting, and those skipped for their
 * period (a reopened quarter lets the rate in; still frozen — nothing written again). Each takes its rate when the history
 * covers its currency and day, whatever happened to another currency (review of small slice 15, A). The count put in.
 */
export function fillWaitingRates(db: ImportDatabase, today: string): number {
  const rates = readSaleRates(db);
  let count = 0;
  for (const [invoiceId, state] of autoRateStates(db)) {
    if (rates.has(invoiceId)) continue;
    if (state.action !== actions.wait && !(state.action === actions.skip && state.frozen)) continue;
    const decided = decide(db, invoiceId, today);
    if (!decided || decided.kind === "wait" && state.action === actions.wait || decided.kind === "skip" && state.action === actions.skip && decided.reason === state.reason) continue;
    apply(db, invoiceId, decided);
    if (decided.kind === "set") count += 1;
  }
  return count;
}

/** The note an invoice without a rate carries on the quarter's row: waiting, or why Ledger put none in. */
export function autoRateNotes(db: ImportDatabase): Map<string, string> {
  const rates = readSaleRates(db);
  const notes = new Map<string, string>();
  for (const [id, state] of autoRateStates(db)) {
    if (rates.has(id)) continue;
    if (state.action === actions.wait) notes.set(id, waitingText);
    else if (state.action === actions.skip && state.reason) notes.set(id, `Курс сам не подставлен: ${state.reason}`);
  }
  return notes;
}
