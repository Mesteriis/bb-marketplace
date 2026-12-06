// The filed periods' lists and the placement of every 303/349 document by them (review 3 of the K1 audit): 303, 349,
// the quarter's package and its check read the period of each document from here, never from dates of the archive.
import { clientTreatment } from "../../../core/spain-tax/clients.ts";
import type { VatQuarterView, VatRow } from "../../../core/spain-tax/contract.ts";
import { place, quarterOf, type Compositions } from "../../../core/spain-tax/placement.ts";
import type { VatSale } from "../../../core/spain-tax/quarter.ts";
import { archiveDeclarations } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import { openFiledPeriods, type FiledPeriod } from "./filed-periods.ts";

export type Model = "303" | "349";
export const rowKey = (row: Pick<VatRow, "kind" | "id">) => `${row.kind}:${row.id}`;
/** 349 counts intra-EU services sold (S) and bought (I). */
export const in349 = (row: VatRow) => (row.treatment === "eu_b2b" || row.treatment === "eu_services") && row.form !== "303";

/** One filed period of one model: its list, what it holds as filed and how it was recorded. */
export type Filing = { model: Model; year: number; quarter: number; documents: ReadonlySet<string>; record: FiledPeriod;
  /** Listed from the view fixed before filings were recorded (the update): not the owner's list. */
  derived: boolean;
  /** 303: the quarter as filed; 349: its form. */
  view: VatQuarterView | VatQuarterView["form349"] };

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
    result.push({ model: "303", year: record.year, quarter: record.quarter, record, derived, view,
      documents: new Set(record.documents ?? view.rows.filter(row => row.form !== "349").map(rowKey)) });
    if (derived && declared349.has(`${record.year}:${record.quarter}`) && !periods.get("349", record.year, record.quarter)) {
      result.push({ model: "349", year: record.year, quarter: record.quarter, record, derived, view: view.form349,
        documents: new Set(view.rows.filter(in349).map(rowKey)) });
    }
  }
  for (const record of periods.all("349")) {
    result.push({ model: "349", year: record.year, quarter: record.quarter, record, derived: false, view: record.value as VatQuarterView["form349"],
      documents: new Set(record.documents ?? []) });
  }
  return [...result.filter(row => !extra.some(other => other.model === row.model && other.year === row.year && other.quarter === row.quarter)), ...extra];
}

export function listsOf(all: readonly Filing[]): Record<Model, Compositions> {
  const lists = (model: Model) => new Map(all.filter(row => row.model === model).map(row => [`${row.year}:${row.quarter}`, row.documents]));
  return { "303": lists("303"), "349": lists("349") };
}

/**
 * The sales as 303 and 349 count them: each in the period the rule gives it for each model. One row when both agree;
 * otherwise a 303 row and a 349 row (`<id>:349`). A row of 349 out of its own period is a rectification of that period.
 */
export function placeSales(rows: readonly { sale: VatSale; origin?: { date: string } }[], lists: Record<Model, Compositions>): VatSale[] {
  return rows.flatMap(({ sale, origin }) => {
    const row = { key: `sale:${sale.id}`, date: sale.date, ...origin ? { origin } : {} };
    const home = quarterOf(origin?.date ?? sale.date);
    const for303 = place(row, lists["303"]);
    // 349 lists only intra-EU sales in euros: any other sale follows 303.
    const eu = sale.currency === "EUR" && (sale.treatment ?? (sale.client ? clientTreatment(sale.client).kind : null)) === "eu_b2b";
    const for349 = eu ? place(row, lists["349"]) : for303;
    const rectifies = { rectifies: { ...home, declaredMinor: "0" } };
    if (for303.year === for349.year && for303.quarter === for349.quarter && for303.date === for349.date) {
      return [{ ...sale, date: for303.date, ...eu && for349.moved ? rectifies : {} }];
    }
    return [{ ...sale, date: for303.date, form: "303" as const },
      { ...sale, id: `${sale.id}:349`, date: for349.date, form: "349" as const, ...for349.moved ? rectifies : {} }];
  });
}

/** A purchase's date as 303 counts it (349's key I follows it). */
export function placePurchase(id: string, date: string, lists: Record<Model, Compositions>) {
  return place({ key: `purchase:${id}`, date }, lists["303"]).date;
}
