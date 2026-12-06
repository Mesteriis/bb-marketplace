// A random synthetic profile of review 4 of the K1 audit, 1: sales and purchases of III 2026, 303 III in the AEAT archive
// (document of 20.10.2026) and no filing recorded; then a late supplier's invoice dated in III. Uses only RPC and the
// shared tables, so the same profile is built on the installed version (b38d3f11) to capture its answers.
type Call = (method: string, input?: object) => Promise<any>;
type Db = { prepare(sql: string): { run(...values: unknown[]): unknown } };

export function generator(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % n;
  };
}

const pad = (value: number) => String(value).padStart(2, "0");
const expense = (id: string, date: string, base: number, supplier: string) => ({ projectId: "_general", id, supplier, category: "other", date,
  minor: String(base + Math.round(base * 0.21)), currency: "EUR", basis: "Licencia (sintética)",
  vat: { baseMinor: String(base), rate: "21", vatMinor: String(Math.round(base * 0.21)) } });

async function purchase(call: Call, id: string, date: string, base: number, reference: string) {
  await call("expenses.create", { clientId: null, expense: expense(id, date, base, "SYNTHTOOLS SL") });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference });
}

/** Sales and purchases of III (and some of IV), then 303 III into the archive; returns the late invoice to add. */
export async function buildProfile(call: Call, db: Db, seed: number) {
  const next = generator(seed);
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis", country: "ES", taxKind: "es_business", taxId: "B00000000" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const sales = 1 + next(3);
  for (let index = 0; index < sales; index++) {
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', ?, x'00', 'h', x'00', 'p')")
      .run(index + 1, `2026-${pad(7 + next(3))}`, String(100_000 + next(900_000)));
  }
  const purchases = 1 + next(3);
  for (let index = 0; index < purchases; index++) await purchase(call, `p${index}`, `2026-${pad(7 + next(3))}-${pad(1 + next(28))}`, 5_000 + next(60_000), `ST-${index}`);
  if (next(2)) await purchase(call, "q4", `2026-${pad(10 + next(2))}-${pad(1 + next(28))}`, 5_000 + next(40_000), "ST-Q4");
  await call("taxArchive.add", { kind: "period", id: "per", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc", periodId: "per", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id: "dec", periodId: "per", documentId: "doc", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  const late = { date: `2026-${pad(7 + next(3))}-${pad(1 + next(28))}`, base: 1_000 + next(80_000) };
  return () => purchase(call, "late", late.date, late.base, "ST-LATE");
}

/** Every `…Minor` field of a value by its path: the money of an answer without its words. */
export function minors(value: unknown, path = "", out: Record<string, string | null> = {}) {
  if (Array.isArray(value)) value.forEach((item, index) => minors(item, `${path}[${index}]`, out));
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key.endsWith("Minor") && (typeof item === "string" || item === null)) out[`${path}.${key}`] = item;
      else minors(item, `${path}.${key}`, out);
    }
  }
  return out;
}

/** The figures the late invoice must not move: 303 III and IV, the budget, the reserve and the forecast's taxes. */
export async function figures(call: Call) {
  const quarter = async (number: number) => {
    const view = await call("spainTax.quarter", { year: 2026, quarter: number });
    return { resultMinor: view.resultMinor, boxes: view.boxes };
  };
  const cash = await call("cashflow.view");
  const forecast = await call("forecast.view");
  return {
    q3: await quarter(3), q4: await quarter(4),
    budget12: minors(await call("budget.month", { month: "2026-12" })), budget01: minors(await call("budget.month", { month: "2027-01" })),
    setAside: minors(cash.setAside ?? null),
    taxes: forecast.ES.base.rows.map((row: any) => [row.taxesMinor, row.mandatoryMinor]),
  };
}
