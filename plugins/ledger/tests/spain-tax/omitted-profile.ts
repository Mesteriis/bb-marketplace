// A random synthetic profile of review 6 of the K1 audit, 1: sales and purchases of III 2026, the filing of 303 III recorded
// (day on the form 20.10.2026), then a MacTower invoice of August imported — a sale the filed 303 did not hold. Uses only
// RPC and the shared tables, so the same profile is built on main 2e388b8d to capture its answers.
import { generator, minors } from "./archive-profile.ts";

type Call = (method: string, input?: object) => Promise<any>;
type Db = { prepare(sql: string): { run(...values: unknown[]): unknown } };
const pad = (value: number) => String(value).padStart(2, "0");

export async function buildOmitted(call: Call, db: Db, seed: number) {
  const next = generator(seed);
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis", country: "ES", taxKind: "es_business", taxId: "B00000000" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const sale = (number: number, period: string, minor: string) =>
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', ?, x'00', 'h', x'00', 'p')").run(number, period, minor);
  const sales = 1 + next(3);
  for (let index = 0; index < sales; index++) sale(index + 1, `2026-${pad(7 + next(3))}`, String(100_000 + next(900_000)));
  if (next(2)) sale(50, `2026-${pad(10 + next(2))}`, String(50_000 + next(400_000)));
  const purchases = next(3);
  for (let index = 0; index < purchases; index++) {
    const base = 5_000 + next(60_000);
    await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: `p${index}`, supplier: "SYNTHTOOLS SL", category: "other",
      date: `2026-${pad(7 + next(3))}-${pad(1 + next(28))}`, minor: String(base + Math.round(base * 0.21)), currency: "EUR", basis: "Licencia (sintética)",
      vat: { baseMinor: String(base), rate: "21", vatMinor: String(Math.round(base * 0.21)) } } });
    await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: `p${index}`, regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
      vatNumber: null, reference: `ST-${index}` });
  }
  const filing = { model: "303", year: 2026, quarter: 3, filedOn: "2026-10-20" };
  const preview = await call("spainTax.previewFiling", filing);
  await call("spainTax.recordFiling", { ...filing, choices: {}, confirmation: preview.token });
  const late = String(10_000 + next(90_000));
  return () => sale(99, "2026-08", late);
}

/** The money the omitted sale must keep reserved: the budget of December and January, the reserve, the forecast's taxes. */
export async function moneyFigures(call: Call) {
  const cash = await call("cashflow.view");
  const forecast = await call("forecast.view");
  const budget = async (month: string) => {
    const view = await call("budget.month", { month });
    return { mandatory: view.ES.mandatory.totalMinor, left: view.ES.mandatory.leftMinor, free: view.ES.freeMinor };
  };
  return { budget12: await budget("2026-12"), budget01: await budget("2027-01"), setAside: minors(cash.setAside ?? null),
    taxes: forecast.ES.base.rows.map((row: any) => row.taxesMinor) };
}
