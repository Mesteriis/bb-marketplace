// The filed periods' lists and the placement of every 303/349 document by them (review 3 of the K1 audit): 303, 349,
// the quarter's package and its check read the period of each document from here, never from dates of the archive.
import { clientTreatment } from "../../../core/spain-tax/clients.ts";
import type { VatQuarterView, VatRow } from "../../../core/spain-tax/contract.ts";
import { deductionDay, place, quarterOf, type Compositions, type Provisional } from "../../../core/spain-tax/placement.ts";
import type { VatSale } from "../../../core/spain-tax/quarter.ts";
import { archiveDeclarations } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import { openFiledPeriods, type FiledAmendment, type FiledPeriod } from "./filed-periods.ts";

export type Model = "303" | "349";
export const rowKey = (row: Pick<VatRow, "kind" | "id">) => `${row.kind}:${row.id}`;
/** 349 counts intra-EU services sold (S) and bought (I). */
export const in349 = (row: VatRow) => (row.treatment === "eu_b2b" || row.treatment === "eu_services") && row.form !== "303";

/** One filed period of one model: its list, what it holds as filed and how it was recorded. */
export type Filing = { model: Model; year: number; quarter: number; documents: ReadonlySet<string>; record: FiledPeriod;
  /** Listed from the view fixed before filings were recorded (the update): not the owner's list. */
  derived: boolean;
  /** Written when the declaration entered the archive, the filing not recorded (review 4): what it lacks is held. */
  provisional: boolean;
  /** 303: the quarter as filed; 349: its form. */
  view: VatQuarterView | VatQuarterView["form349"];
  /** Rectificativas (complementarias) recorded filed for the period (review 6): their documents are in `documents` too. */
  amendments?: readonly FiledAmendment[] };

/**
 * Every filed period of 303 and 349. A filing the owner recorded carries its list. A 303 fixed before (when its
 * declaration entered the archive, or at the update) lists the rows of its fixed view; its 349, when the archive holds a
 * 349 of that quarter, the intra-EU rows of that view and its form 349 — nothing is recounted (review 3, migration).
 */
export function filings(db: ImportDatabase, extra: readonly Filing[] = []): Filing[] {
  const periods = openFiledPeriods(db);
  const declared349 = new Set(archiveDeclarations(db).filter(row => row.model === "349" && row.quarter !== null).map(row => `${row.year}:${row.quarter}`));
  const result: Filing[] = [];
  for (const record of periods.all("303")) {
    const view = record.value as VatQuarterView;
    const derived = !record.documents;
    result.push({ model: "303", year: record.year, quarter: record.quarter, record, derived, provisional: Boolean(record.provisional), view,
      documents: new Set(record.documents ?? view.rows.filter(row => row.form !== "349").map(rowKey)) });
    if (derived && declared349.has(`${record.year}:${record.quarter}`) && !periods.get("349", record.year, record.quarter)) {
      result.push({ model: "349", year: record.year, quarter: record.quarter, record, derived, provisional: false, view: view.form349,
        documents: new Set(view.rows.filter(in349).map(rowKey)) });
    }
  }
  for (const record of periods.all("349")) {
    result.push({ model: "349", year: record.year, quarter: record.quarter, record, derived: false, provisional: Boolean(record.provisional),
      view: record.value as VatQuarterView["form349"],
      documents: new Set(record.documents ?? []) });
  }
  // The composition after a rectificativa: the filing's list and the documents of every rectificativa recorded for it.
  const amendments = periods.amendments();
  const withAmendments = result.map(row => {
    const own = amendments.filter(item => item.model === row.model && item.year === row.year && item.quarter === row.quarter);
    return own.length ? { ...row, amendments: own, documents: new Set([...row.documents, ...own.flatMap(item => item.documents)]) } : row;
  });
  return [...withAmendments.filter(row => !extra.some(other => other.model === row.model && other.year === row.year && other.quarter === row.quarter)), ...extra];
}

/** The lists of each model, and which periods' lists are provisional. */
export type Lists = Record<Model, Compositions> & { provisional: Record<Model, Provisional> };

export function listsOf(all: readonly Filing[]): Lists {
  const lists = (model: Model) => new Map(all.filter(row => row.model === model).map(row => [`${row.year}:${row.quarter}`, row.documents]));
  const provisional = (model: Model) => new Map(all.filter(row => row.model === model && row.provisional)
    .map(row => [`${row.year}:${row.quarter}`, row.record.filedOn ?? null]));
  return { "303": lists("303"), "349": lists("349"), provisional: { "303": provisional("303"), "349": provisional("349") } };
}

/**
 * The sales as 303 and 349 count them: each in the period the rule gives it for each model. One row when both agree;
 * otherwise a 303 row and a 349 row (`<id>:349`), or the one of them a provisional list does not hold (the other is held).
 * A correction of 349 out of its own period is a rectification of that period; an operation its filed 349 did not hold at
 * all is a complementaria of that period (review 4), no line of the later one.
 */
export function placeSales(rows: readonly { sale: VatSale; origin?: { date: string } }[], lists: Lists, held?: Held): VatSale[] {
  return rows.flatMap(({ sale, origin }) => {
    const row = { key: `sale:${sale.id}`, date: sale.date, ...origin ? { origin } : {} };
    const home = quarterOf(origin?.date ?? sale.date);
    const for303 = place(row, lists["303"], lists.provisional["303"]);
    if (!for303) hold(held, row, lists);
    // 349 lists only intra-EU sales in euros: any other sale follows 303.
    const eu = sale.currency === "EUR" && (sale.treatment ?? (sale.client ? clientTreatment(sale.client).kind : null)) === "eu_b2b";
    const for349 = eu ? place(row, lists["349"], lists.provisional["349"]) : for303;
    const moved349 = eu && for349?.moved ? origin ? { rectifies: { ...home, declaredMinor: "0" } } : { late: home } : {};
    // A sale its filed 303 did not hold at all — not a correction — is an autoliquidación of its own period (review 5).
    const moved303 = for303?.moved && !origin ? { late303: { ...home, date: sale.date } } : {};
    // A correction of an invoice whose quarter's 303 is filed carries that invoice's devengo: in a later quarter it modifies
    // the base (303 boxes 14/15; tax audit of 10.12.2026, item 9). A correction of a quarter not filed yet stays as it was.
    const corrects = origin && lists["303"].has(`${home.year}:${home.quarter}`) ? { correctionOf: origin.date } : {};
    if (for303 && for349 && for303.year === for349.year && for303.quarter === for349.quarter && for303.date === for349.date) {
      return [{ ...sale, date: for303.date, ...moved349, ...moved303, ...corrects }];
    }
    return [...for303 ? [{ ...sale, date: for303.date, form: "303" as const, ...moved303, ...corrects }] : [],
      ...for349 ? [{ ...sale, id: `${sale.id}:349`, date: for349.date, form: "349" as const, ...moved349 }] : []];
  });
}

/**
 * A purchase's own day for IVA: the day its IVA is borne (`deductionDay`, art. 99.Cuatro LIVA; tax audit item 6) — unless a
 * filed 303 lists it: a filed composition is never recounted, the purchase stays in the earliest filed quarter that lists
 * it, whatever its invoice day or day of receipt became afterwards (old tails of the tax audit, item 1: deducted once,
 * art. 99.Tres LIVA). There it keeps its day of receipt or invoice day when either falls in that quarter, else the
 * quarter's first day.
 */
export function purchaseDay(id: string, row: Parameters<typeof deductionDay>[0], lists: Lists) {
  const day = deductionDay(row);
  const listed = [...lists["303"]].filter(([, documents]) => documents.has(`purchase:${id}`))
    .map(([period]) => period.split(":").map(Number) as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (!listed.length) return day;
  const [year, quarter] = listed[0];
  const within = (date: string) => { const at = quarterOf(date); return at.year === year && at.quarter === quarter; };
  return within(day) ? day : within(row.date) ? row.date : `${year}-${String(quarter * 3 - 2).padStart(2, "0")}-01`;
}

export function placePurchase(id: string, date: string, lists: Lists, held?: Held) {
  const row = { key: `purchase:${id}`, date };
  const at = place(row, lists["303"], lists.provisional["303"]);
  if (!at) hold(held, row, lists);
  return at?.date ?? null;
}

/**
 * The 303 documents a provisional list holds (review 5): each with the period holding it (its own) and the period it goes
 * to if the owner's record says the filed form did not have it — the quarters that say so meanwhile.
 */
export type Held = Map<string, { home: { year: number; quarter: number }; target: { year: number; quarter: number } }>;
function hold(held: Held | undefined, row: { key: string; date: string; origin?: { date: string } }, lists: Lists) {
  const target = place(row, lists["303"]);
  if (held && target) held.set(row.key, { home: quarterOf(row.origin?.date ?? row.date), target: { year: target.year, quarter: target.quarter } });
}

/** A purchase's period as 349 counts it (key I): `null` — held; `late` — outside its period's filed 349. */
export function placePurchase349(id: string, date: string, lists: Lists) {
  const at = place({ key: `purchase:${id}`, date }, lists["349"], lists.provisional["349"]);
  return at && { date: at.date, ...at.moved ? { late: quarterOf(date) } : {} };
}
