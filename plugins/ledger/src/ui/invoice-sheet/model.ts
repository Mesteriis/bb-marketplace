// «Новый счёт» in a side sheet: the contracts it offers and a saved draft read as a document before its issue. The sums
// are the server's (the preview's invoice): the sheet formats them and counts nothing but the lines' IVA total.
import type { InvoiceView } from "../../core/invoices/model.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export interface SheetContract { clientId: string; clientName: string; contractId: string; reference: string; label: string; currency: string }

/** The contracts an invoice may be issued under: the autónomo contour with a settlement currency, by client then contract. */
export function contractOptions(clients: readonly { id: string; name: string }[], contracts: readonly { id: string; clientId: string; reference: string }[],
  bindings: ReadonlyMap<string, { contour: string; currency: string } | null>): SheetContract[] {
  const names = new Map(clients.map(row => [row.id, row.name]));
  return contracts.flatMap(contract => {
    const binding = bindings.get(contract.id);
    const client = names.get(contract.clientId);
    return binding?.contour === "autonomo" && client
      ? [{ clientId: contract.clientId, clientName: client, contractId: contract.id, reference: contract.reference, label: `${client} · ${contract.reference} · ${binding.currency}`, currency: binding.currency }] : [];
  }).sort((a, b) => a.label.localeCompare(b.label, "ru"));
}

export interface PreviewDocument {
  number: string; day: string;
  rows: { description: string; quantity: string; price: string; sum: string }[];
  /** Between the lines and the total, when the total holds Spanish IVA or a retention. */
  totals: [string, string][];
  total: string;
}

const signs: Record<string, string> = { EUR: "€", USD: "$", RUB: "₽" };
/** A unit price as typed, with two decimals at least and four at most: «65» → «65,00 €». */
function priceText(price: string, currency: string) {
  const [whole, fraction = ""] = price.split(".");
  return `${whole},${fraction.padEnd(2, "0")} ${signs[currency] ?? currency}`;
}

export function previewDocument(invoice: InvoiceView, nextReference: string | null): PreviewDocument {
  const money = (minor: string) => amount(minor, invoice.currency);
  const vat = invoice.lines.reduce((sum, line) => sum + BigInt(line.vatMinor ?? "0"), 0n);
  return {
    number: nextReference ? `Номер при выпуске: ${nextReference}` : "Номер будет присвоен при выпуске",
    day: formatDay(invoice.issuedOn),
    rows: invoice.lines.map(line => ({
      description: line.description,
      quantity: line.quantity ? `${line.quantity.value.replace(".", ",")}${line.quantity.unit ? ` ${line.quantity.unit}` : ""}` : "",
      price: line.unitPrice === undefined ? "" : priceText(line.unitPrice, invoice.currency),
      sum: money(line.minor),
    })),
    totals: invoice.baseMinor === undefined ? [] : [
      ["База", money(invoice.baseMinor)],
      ...vat > 0n ? [["IVA", money(vat.toString())] as [string, string]] : [],
      ...invoice.retention ? [[`Удержание IRPF ${invoice.retention.rate} %`, money(`-${invoice.retention.minor}`)] as [string, string]] : [],
    ],
    total: money(invoice.totalMinor),
  };
}

/**
 * The contract chosen at opening: the one named; else the only one of the context's client (never another client's, and
 * never one of several — an invoice on the wrong contract is undone only by a void); else, with no client, the only one there is.
 */
export function pickContract(options: readonly SheetContract[], chosen: string, client?: string): SheetContract | undefined {
  const named = options.find(row => row.contractId === chosen);
  if (named) return named;
  if (client) {
    const own = options.filter(row => row.clientId === client);
    return own.length === 1 ? own[0] : undefined;
  }
  return options.length === 1 ? options[0] : undefined;
}

/** The sheet drafts and issues invoices: the session reads the registry (the contracts) and writes the archive. */
export function sheetAllowed(scopes: readonly string[]) {
  return scopes.includes("registry") && scopes.includes("archive");
}
