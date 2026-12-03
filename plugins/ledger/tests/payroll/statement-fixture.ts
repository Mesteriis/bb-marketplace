// A synthetic T-Bank «Справка о движении средств»: every name, address, document and number is invented.
import { page, syntheticPdf } from "./pdf-fixture.ts";

export const personal = [
  "Testova Anna Sergeevna", "1 Synthetic street, Testgrad", "Series: 0000 Number: 000000",
  "40817810000000000000", "f000aa00",
];

const header = [
  "Date and time", "of the transaction", "Date of processing", "of the transaction",
  "Transaction amount", "and its currency", "Transaction amount", "in the card currency",
  "Transaction description Card", "number",
];
const footer = ["BIC 000000000 TIC 0000000000 CRR 000000000"];

export type TotalsLayout = "split" | "amountsFirst" | "inline";

function totalsLines([incoming, outgoing]: readonly string[], layout: TotalsLayout) {
  if (layout === "inline") return [`${incoming} Replenishment:`, `${outgoing} Expenses:`, "Best regards,"];
  if (layout === "amountsFirst") return [incoming, outgoing, "Replenishment:", "Expenses:"];
  return ["Replenishment:", "Expenses:", incoming, outgoing];
}

/**
 * Two pages; the third operation's description runs into the footer and its card is on the next page. The first and
 * the last operations carry the card at the end of the description, without a card line.
 */
export function statementPages(totals = ["144 500,00 ₽", "1 249,50 ₽"], layout: TotalsLayout = "split") {
  return [
    [
      "TBANK", "Synthetic bank address", "Bank Statement", "№ f000aa00", "Testova Anna Sergeevna", "03.12.2026",
      "Home address: 1 Synthetic street, Testgrad",
      "Series: 0000 Number: 000000 Date of issue: 01.01.2000 Code: 000-000",
      "Personal account number: 40817810000000000000",
      "Amount of available balance as 03.12.2026: 20 554.01 ₽",
      "Movement of funds for the period from 01.10.2026 to 03.12.2026",
      ...header,
      "29.11.2026", "22:37", "30.11.2026", "04:13", ["-49.00 ₽", "-49.00 ₽", "Transfer 9629"],
      "05.11.2026", "12:40", "05.11.2026", "12:40", ["+59 500.00 ₽", "+59 500.00 ₽", "External bank transfer PAO"],
      "\"Bank PSB\"", "1234",
      "21.10.2026", "10:00", "21.10.2026", "10:02", ["+42 500.00 ₽", "+42 500.00 ₽", "External bank transfer PAO"],
      ["\"Bank PSB\"", "«TBank» universal license No 0000"], ...footer, "1",
    ],
    [
      ...header,
      "1234",
      "06.10.2026", "09:15", "06.10.2026", "09:15", ["+42 500.00 ₽", "+42 500.00 ₽", "External bank transfer PAO"],
      "\"Bank PSB\"", "1234",
      "01.10.2026", "08:00", "01.10.2026", "08:01", ["-1 200.50 ₽", "-1 200.50 ₽", "Payment in Synthetic"], "shop 4321",
      ...totalsLines(totals, layout),
      "«TBank» universal license No 0000", ...footer, "2",
    ],
  ] as const;
}

/** The same pages as lines, the way the text adapter returns them (cells on one row joined by a space). */
export function statementLines(totals?: string[], layout?: TotalsLayout) {
  return statementPages(totals, layout).flat().map(line => typeof line === "string" ? line : line.join(" "));
}

export function statementPdf(totals?: string[], layout?: TotalsLayout) {
  return syntheticPdf(statementPages(totals, layout).map(lines => page(lines)));
}

export const expectedOperations = [
  { date: "2026-11-29", time: "22:37", processedOn: "2026-11-30", processedAt: "04:13", minor: "-4900",
    description: "Transfer", card: "9629" },
  { date: "2026-11-05", time: "12:40", processedOn: "2026-11-05", processedAt: "12:40", minor: "5950000",
    description: "External bank transfer PAO \"Bank PSB\"", card: "1234" },
  { date: "2026-10-21", time: "10:00", processedOn: "2026-10-21", processedAt: "10:02", minor: "4250000",
    description: "External bank transfer PAO \"Bank PSB\"", card: "1234" },
  { date: "2026-10-06", time: "09:15", processedOn: "2026-10-06", processedAt: "09:15", minor: "4250000",
    description: "External bank transfer PAO \"Bank PSB\"", card: "1234" },
  { date: "2026-10-01", time: "08:00", processedOn: "2026-10-01", processedAt: "08:01", minor: "-120050",
    description: "Payment in Synthetic shop", card: "4321" },
];

/** An overlapping statement: the second page alone, with its own totals. */
export function overlappingPdf() {
  const second = statementPages()[1].map(line => line === "144 500,00 ₽" ? "42 500,00 ₽" : line === "1 249,50 ₽" ? "1 200,50 ₽" : line);
  return syntheticPdf([page(second)]);
}
