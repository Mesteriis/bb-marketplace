// «Из чего складывается сумма» (docs/specs/2026-12-13-ui-breakdown-design.md): the rows under a figure of «Обзор».
// Every row is a sum the server answered (an account's balance, an envelope, an envelope's line) and the total is the
// figure's own envelope: the screen lists, it adds nothing up.
import type { Envelope, RegionCash } from "../../core/cashflow/contract.ts";
import { amount } from "../kit/money.ts";
import type { SummaryFigure } from "./summary-model.ts";

/** `apart` — listed for the whole picture, not part of the total (an account in another currency). */
export interface BreakdownRow { label: string; value: string; sign: "" | "−"; depth: 0 | 1; apart?: true }
export interface Breakdown { rows: BreakdownRow[]; total: { label: string; value: string } | null }

const noData = "нет данных";
/** The envelopes «Свободно» subtracts, in the cashflow's order (`core/cashflow/envelopes.ts`, `freeEnvelope`). */
const reserveIds: readonly Envelope["id"][] = ["taxes", "social", "subscriptions"];
const sum = (minor: string | null, currency: string) => minor === null ? noData : amount(minor, currency);
const total = (envelope: Envelope | undefined) => envelope ? { label: envelope.title, value: sum(envelope.minor, envelope.currency) } : null;

/**
 * `equivalent` — «Все»: the envelopes are Spain's euros plus Russia's roubles at the Bank of Russia rate
 * (`combined-model.ts`), so roubles go into the total too; any other currency stays apart.
 */
export function figureBreakdown(region: RegionCash, figure: SummaryFigure["id"], { equivalent = false }: { equivalent?: boolean } = {}): Breakdown {
  const find = (id: Envelope["id"]) => region.envelopes.find(row => row.id === id);
  const reserves = reserveIds.flatMap(id => find(id) ?? []);
  if (figure === "accounts") {
    // «На счетах» counts the region's own currency (`envelopes.ts`, `accountsEnvelope`); «Все» — euros and roubles.
    const counted = new Set(equivalent ? ["EUR", "RUB"] : [region.currency]);
    const accounts = total(find("accounts"));
    return {
      rows: region.lines.map(line => counted.has(line.currency)
        ? { label: line.title, value: sum(line.minor, line.currency), sign: "" as const, depth: 0 as const }
        : { label: `${line.title} — не входит в итог, другая валюта`, value: sum(line.minor, line.currency), sign: "" as const, depth: 0 as const, apart: true as const }),
      total: accounts && equivalent ? { ...accounts, label: `${accounts.label}, в эквиваленте по курсу ЦБ РФ` } : accounts,
    };
  }
  if (figure === "free") {
    const accounts = find("accounts");
    return {
      rows: [
        ...accounts ? [{ label: accounts.title, value: sum(accounts.minor, accounts.currency), sign: "" as const, depth: 0 as const }] : [],
        // The cashflow subtracts nothing for a reserve without data: said so, not shown as zero.
        // «Все» without a rate counts nothing at all: there «нет данных» is all there is to say.
        ...reserves.map(row => ({ label: row.title, value: row.minor !== null ? amount(row.minor, row.currency) : equivalent ? noData : `${noData} — не вычтено`, sign: "−" as const, depth: 0 as const })),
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
