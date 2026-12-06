// Seeded random synthetic profiles without manual invoices, built only through what 3e82031c already had: the
// calculated RPC answers of such a profile must stay byte for byte (`calculation-equality.test.ts`). The same file
// captured the fixture with the code of the base (3e82031c first, b38d3f11 after the merge).
import type { TestContext } from "node:test";
import { setup } from "../server/fixture.ts";
import { legacyArchive, seedInvoices, type SeedInvoices } from "./legacy-seed.ts";

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const suppliers = ["SYNTHCLOUD INC", "SYNTHMIND IRELAND LTD", "Ferretería Síntesis", "Café Síntesis", "Cuota Autónomos RETA", "COMISION MANTENIMIENTO"];
const pad = (value: number) => String(value).padStart(2, "0");

/** The RPC answers compared byte for byte; account ids are random per profile and read as placeholders. */
export const calculatedCalls = [
  ["cashflow.view", {}], ["spainTax.quarter", { year: 2026, quarter: 1 }], ["spainTax.quarter", { year: 2026, quarter: 2 }],
  ["spainTax.quarter", { year: 2026, quarter: 3 }], ["spainTax.quarter", { year: 2026, quarter: 4 }], ["irpf.annual", { year: 2026 }],
  ["irpf.deductions", { year: 2026 }], ["budget.month", { month: "2026-12" }], ["forecast.view", {}],
] as const;

export async function randomProfile(t: TestContext, seed: number) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T10:00:00Z") });
  const next = random(seed);
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)];
  const between = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const { id: account } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетический предприниматель" });
  await call("registry.add", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: pick(["DE", "ES", "US"]),
    taxId: "DE999999999", taxKind: pick(["eu_business", "es_business", "non_eu_business"]) });
  await call("registry.add", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: account });

  const months = Array.from({ length: between(3, 8) }, (_, index) => index + 3);
  const data: SeedInvoices = {
    issued: months.map((month, index) => ({ month: `2026-${pad(month)}`, number: String(10 + index), issuedOn: `2026-${pad(month + 1)}-0${between(1, 5)}`,
      minor: String(between(50, 900) * 1000) })).filter(row => row.issuedOn < "2026-12-05"),
    imported: Array.from({ length: between(0, 3) }, (_, index) => ({ number: index + 1, period: `2026-0${index + 1}`, minor: String(between(20, 300) * 1000) })),
    payments: [],
  };
  data.issued.forEach((row, index) => {
    if (next() < 0.7) {
      const partial = next() < 0.3;
      const fee = next() < 0.3 ? "500" : "0";
      const net = (BigInt(row.minor) / (partial ? 2n : 1n) - BigInt(fee)).toString();
      data.payments.push({ id: `pay-${index}`, date: row.issuedOn.replace(/-0[1-5]$/u, `-${between(10, 28)}`), net, fee, invoice: index });
    }
  });
  data.imported.forEach((row, index) => {
    if (next() < 0.7) data.payments.push({ id: `old-${index}`, date: `${row.period}-${between(10, 28)}`, net: row.minor, fee: "0", invoice: `imported:${index}` });
  });
  const db = bb.storage.database();
  seedInvoices(db, "deal", account, "mactower", data);

  const debits = Array.from({ length: between(8, 25) }, (_, index) => {
    const month = between(1, 11);
    return `d${index},2026-${pad(month)}-${pad(between(1, 28))},-${between(1, 900)}.${pad(between(0, 99))},EUR,${pick(suppliers)}`;
  });
  const content = ["id,date,amount,currency,description", ...debits].join("\n") + "\n";
  const preview = await call("accounts.previewImport", { id: account, format: "csv", content });
  await call("accounts.applyImport", { id: account, format: "csv", content, confirmation: preview.token });
  const business = debits.filter(() => next() < 0.5).map(row => ({ account, id: row.split(",")[0] }));
  if (business.length) await call("personal.label", { operations: business, sphere: "business" });

  async function answers() {
    const result: Record<string, string> = {};
    for (const [method, input] of calculatedCalls) {
      result[`${method} ${JSON.stringify(input)}`] = JSON.stringify(await call(method, input)).replaceAll(account, "ACCOUNT");
    }
    return result;
  }
  return { call, account, data, answers, bb };
}
