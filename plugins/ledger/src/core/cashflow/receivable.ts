// «Ожидаемые поступления по счетам» beside «К возмещению»: what clients owe by the settlements register (K1), in EUR.
// Shown only while there is a debt; like «К возмещению» it is never added to the free money.
import type { Envelope } from "./contract.ts";

const amountText = (minor: string) => {
  const digits = minor.padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)}`;
};

/** One client's rest by currency (contracts together); a negative rest is the client's advance. */
export type Receivable = { clientId: string; client: string; currency: string; minor: string };

/** `warning` — the register disagrees with its documents: the figure is the posted one, the envelope leads to the fix. */
export function receivableEnvelope(rows: readonly Receivable[], warning: string | null = null): Envelope | null {
  const owed = rows.filter(row => row.currency === "EUR" && BigInt(row.minor) > 0n)
    .sort((a, b) => a.client.localeCompare(b.client, "ru"));
  // A debt in another currency (review 3 of the K1 audit, 7): its own line in its own currency, never added to the euros.
  const foreign = rows.filter(row => row.currency !== "EUR" && BigInt(row.minor) > 0n)
    .sort((a, b) => a.client.localeCompare(b.client, "ru") || a.currency.localeCompare(b.currency));
  if (!owed.length && !foreign.length && !warning) return null;
  return {
    id: "receivable", title: "Ожидаемые поступления по счетам", currency: "EUR",
    minor: owed.reduce((sum, row) => sum + BigInt(row.minor), 0n).toString(),
    note: ["Неоплаченные счета клиентов; к «Свободно» не прибавляется.",
      warning ?? ""].filter(Boolean).join(" "),
    lines: [...owed.map(row => ({ label: row.client, minor: row.minor as string | null })),
      ...foreign.map(row => ({ label: `${row.client} · ${amountText(row.minor)} ${row.currency} (в своей валюте, к евро не прибавляется)`, minor: null }))], target: warning ? "invoices" : null,
    review: warning ? "needs_review" : null, incoming: true,
  };
}
