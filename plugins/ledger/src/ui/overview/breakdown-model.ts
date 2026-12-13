// «Из чего складывается сумма» (docs/specs/2026-12-13-ui-breakdown-design.md): the rows under a figure of «Обзор».
// Every row is a sum the server answered (an account's balance, an envelope, an envelope's line) and the total is the
// figure's own envelope: the screen lists, it adds nothing up.
import type { Envelope, RegionCash } from "../../core/cashflow/contract.ts";
import { amount } from "../kit/money.ts";
import type { SummaryFigure } from "./summary-model.ts";

export interface BreakdownRow { label: string; value: string; sign: "" | "−"; depth: 0 | 1 }
export interface Breakdown { rows: BreakdownRow[]; total: { label: string; value: string } | null }

const noData = "нет данных";
/** The envelopes «Свободно» subtracts, in the cashflow's order (`core/cashflow/envelopes.ts`, `freeEnvelope`). */
const reserveIds: readonly Envelope["id"][] = ["taxes", "social", "subscriptions"];
const sum = (minor: string | null, currency: string) => minor === null ? noData : amount(minor, currency);
const total = (envelope: Envelope | undefined) => envelope ? { label: envelope.title, value: sum(envelope.minor, envelope.currency) } : null;

export function figureBreakdown(region: RegionCash, figure: SummaryFigure["id"]): Breakdown {
  const find = (id: Envelope["id"]) => region.envelopes.find(row => row.id === id);
  const reserves = reserveIds.flatMap(id => find(id) ?? []);
  if (figure === "accounts") {
    return { rows: region.lines.map(line => ({ label: line.title, value: sum(line.minor, line.currency), sign: "", depth: 0 })), total: total(find("accounts")) };
  }
  if (figure === "free") {
    const accounts = find("accounts");
    return {
      rows: [
        ...accounts ? [{ label: accounts.title, value: sum(accounts.minor, accounts.currency), sign: "" as const, depth: 0 as const }] : [],
        // The cashflow subtracts nothing for a reserve without data: said so, not shown as zero.
        ...reserves.map(row => ({ label: row.title, value: row.minor === null ? `${noData} — не вычтено` : amount(row.minor, row.currency), sign: "−" as const, depth: 0 as const })),
      ],
      total: total(find("free")),
    };
  }
  if (figure === "reserves") {
    return { total: null, rows: reserves.flatMap(row => [
      { label: row.title, value: sum(row.minor, row.currency), sign: "" as const, depth: 0 as const },
      ...row.lines.map(item => ({ label: item.label, value: sum(item.minor, row.currency), sign: "" as const, depth: 1 as const })),
    ]) };
  }
  const receivable = find("receivable");
  return { rows: (receivable?.lines ?? []).map(item => ({ label: item.label, value: sum(item.minor, receivable!.currency), sign: "", depth: 0 })), total: receivable?.lines.length ? total(receivable) : null };
}
