// Small slice 15, the owner's decision of 09.12.2026: an invoice in another currency gets its rate by itself — the ECB's
// official reference rate, with the very value, day, direction and source `spainTax.proposeSaleRate` would offer. What
// changes is only that the owner need not confirm it. Pure: the caller reads the history, the period and the invoice.
import { ecbRateRequest, ecbRateSource, proposeEcbRate, type EcbQuote } from "./ecb-rate.ts";
import type { FxRate } from "./sale-rate.ts";

/** The source of a rate put in by Ledger: the official one, said apart from the same rate the owner saved. */
export const autoRateSource = `${ecbRateSource} — подставлен автоматически`;
/** The quarter row and the card say an invoice waits for the day's official rate. */
export const waitingText = "Ждёт официального курса ЕЦБ: курс подставится сам после загрузки курсов.";

export type AutoRateFacts = {
  currency: string; devengo: string; today: string;
  /** The contract's contour: the Russian one is no part of it (RUB and EUR are not mixed). */
  contour: "autonomo" | "employment" | null;
  /** The ECB history of the currency: the days asked (a day without a quote within is a holiday); none — not loaded. */
  coverage: { from: string; through: string } | null;
  /** The ECB answers the currency with no series. */
  unpublished: boolean;
  quotes: readonly EcbQuote[];
  /** What the period gate says of an invoice's rate on its devengo day: `null` — open. */
  frozen: string | null;
  /** The period is closed by the owner only: a reopen lets the rate in at the next load (review of small slice 15, B). */
  reopens?: boolean;
};
/** `frozen` — skipped for the invoice's period, looked at again after a load. */
export type AutoRate = { kind: "set"; rate: FxRate } | { kind: "wait" } | { kind: "skip"; reason: string; frozen?: true };

export function autoSaleRate(facts: AutoRateFacts): AutoRate {
  if (facts.contour === "employment") return { kind: "skip", reason: "Счёт российского контура: курс ЕЦБ сам не подставляется." };
  if (facts.unpublished) return { kind: "skip", reason: `ЕЦБ не публикует курс ${facts.currency}: курс вводится вручную.` };
  const request = ecbRateRequest(facts.currency, facts.devengo, facts.today);
  if ("error" in request) return { kind: "skip", reason: request.error };
  if (facts.frozen) return { kind: "skip", reason: `${facts.frozen} ${facts.reopens
    ? "После переоткрытия квартала курс подставится сам при следующей загрузке курсов."
    : "Курс можно сохранить вручную в карточке счёта."}`, frozen: true };
  // The day is known when the history asked it (a holiday has no quote and never will); otherwise the rate waits.
  const covered = facts.coverage && facts.coverage.from <= request.from && facts.coverage.through >= facts.devengo;
  if (!covered) return { kind: "wait" };
  const proposal = proposeEcbRate(facts.currency, facts.devengo, facts.today, facts.quotes);
  if ("error" in proposal) return { kind: "skip", reason: proposal.error };
  return { kind: "set", rate: { rate: proposal.rate, on: proposal.on, source: autoRateSource, direction: proposal.direction } };
}
