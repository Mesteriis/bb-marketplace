// The date of an invoice's issue, one check for both ways of issuing (the new issue and the earlier `billing.attach`,
// tech audit 15): not after today in Ledger's time zone; not in a quarter whose 303 or 349 is filed (a filed period is
// never recomputed); not before the last invoice the series numbered in that year (numbers and dates in one order).
import { ledgerDay } from "../../../core/settlements/ledger-day.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import { unmovedList } from "../../../core/periods/state.ts";
import { stateSources } from "../periods/state-sources.ts";
import type { ImportDatabase } from "../import.ts";
import { openInvoiceSeries } from "./series.ts";

const dayText = (day: string) => day.split("-").reverse().join(".");
const quarterEnd = (year: number, quarter: number) => new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * The models (303, 349) filed for a quarter: a declaration in the AEAT archive or a filing in Ledger — recorded by the owner
 * or provisional from the archive (review 6 of the K1 audit, 2: the quarter is protected the same way with or without a PDF).
 */
function filedModels(db: ImportDatabase, year: number, quarter: number) {
  // K3d-7: «подано» as «Периоды» read it (stateSources: the recorded filings and the provisional lists the archive writes).
  return [...new Set(stateSources(db).filings.filter(row => (row.model === "303" || row.model === "349") && row.year === year && row.quarter === quarter)
    .map(row => row.model))].sort();
}
/** K3d-7: a 303/349 in the archive without its list (a failed move) refuses a write of its quarter, naming the failure. */
function refuseUnmoved(db: ImportDatabase, day: string) {
  const text = unmovedList(stateSources(db), day);
  if (text) throw new SettlementError("invalid", text);
}

export function requireIssueDay(db: ImportDatabase, contractId: string, issuedOn: string, now: string) {
  const today = ledgerDay(now);
  if (issuedOn > today) throw new SettlementError("invalid", `Дата выпуска позже сегодняшней (${dayText(today)}).`);
  const year = Number(issuedOn.slice(0, 4));
  const quarter = Math.floor((Number(issuedOn.slice(5, 7)) - 1) / 3) + 1;
  refuseUnmoved(db, issuedOn);
  const filed = filedModels(db, year, quarter);
  if (filed.length) {
    // The first open day: after the run of filed quarters from this one (the period rule's day, K3c-3 review, gate.ts:100).
    let [lastYear, lastQuarter] = [year, quarter];
    for (;;) {
      const [nextYear, nextQuarter] = lastQuarter === 4 ? [lastYear + 1, 1] : [lastYear, lastQuarter + 1];
      if (!filedModels(db, nextYear, nextQuarter).length) break;
      [lastYear, lastQuarter] = [nextYear, nextQuarter];
    }
    throw new SettlementError("invalid", `${["I", "II", "III", "IV"][quarter - 1]} квартал ${year} подан (${filed.join(" и ")}): счёт выпускается датой `
      + `открытого периода — не раньше ${dayText(nextDay(quarterEnd(lastYear, lastQuarter)))}.`);
  }
  const last = openInvoiceSeries(db, () => now).lastIssuedOn(contractId, year);
  if (last && issuedOn < last) {
    throw new SettlementError("invalid", `Дата выпуска раньше последнего счёта серии за этот год (${dayText(last)}): номера и даты идут в одном порядке.`);
  }
}

/** The operation's date (tax audit 20) is never in a quarter whose 303 or 349 is filed: Ledger does not recompute a filed period. */
export function requireOperationDay(db: ImportDatabase, operationOn: string | null | undefined) {
  if (!operationOn) return;
  const year = Number(operationOn.slice(0, 4));
  const quarter = Math.floor((Number(operationOn.slice(5, 7)) - 1) / 3) + 1;
  refuseUnmoved(db, operationOn);
  const filed = filedModels(db, year, quarter);
  if (filed.length) {
    // The invoice must be issued (RD 1619/2012) — not by Ledger into a filed period; the refusal says how it gets counted
    // (review 7 of the K1 audit, 5): issued in MacTower and brought in, it goes to that period's rectificativa.
    const period = `${["I", "II", "III", "IV"][quarter - 1]} квартал ${year}`;
    throw new SettlementError("invalid", `${period} подан (${filed.join(" и ")}): дата операции ${dayText(operationOn)} в поданном периоде. `
      + "Счёт за неё выставить нужно (RD 1619/2012), но Ledger не выпускает его в поданный период: выставьте его в MacTower и внесите через «Перенос MacTower» — "
      + `он пойдёт в autoliquidación rectificativa за ${period} (обязательство в бюджете; «Налоги Испании» → «Исправление поданных деклараций», запись «подана»).`);
  }
}
