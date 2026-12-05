// «Ожидаемые поступления по счетам» beside «К возмещению»: what clients owe by the settlements register (K1), in EUR.
// Shown only while there is a debt; like «К возмещению» it is never added to the free money.
import type { Envelope } from "./contract.ts";

/** One client's rest by currency (contracts together); a negative rest is the client's advance. */
export type Receivable = { clientId: string; client: string; currency: string; minor: string };

export function receivableEnvelope(rows: readonly Receivable[]): Envelope | null {
  const owed = rows.filter(row => row.currency === "EUR" && BigInt(row.minor) > 0n)
    .sort((a, b) => a.client.localeCompare(b.client, "ru"));
  if (!owed.length) return null;
  const foreign = [...new Set(rows.filter(row => row.currency !== "EUR" && BigInt(row.minor) > 0n).map(row => row.currency))];
  return {
    id: "receivable", title: "Ожидаемые поступления по счетам", currency: "EUR",
    minor: owed.reduce((sum, row) => sum + BigInt(row.minor), 0n).toString(),
    note: ["Неоплаченные счета клиентов; к «Свободно» не прибавляется.",
      foreign.length ? `Счета в ${foreign.join(", ")} — во «Взаиморасчётах».` : ""].filter(Boolean).join(" "),
    lines: owed.map(row => ({ label: row.client, minor: row.minor })), target: null, review: null, incoming: true,
  };
}
