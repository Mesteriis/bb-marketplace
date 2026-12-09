// The closed year and filed quarter of an owner who closed and filed with an earlier version (b38d3f11), read after the
// update: the same RPC calls on both revisions, then the closed year's record dropped and the plugin restarted, as the
// update's start-up fixes what was closed before it; the filed quarter keeps the record b38d3f11 wrote. Only inputs the earlier version accepts.
type Call = <T = any>(method: string, input?: object) => Promise<T>;
type Side = { call: Call; db: { exec(sql: string): void; prepare(sql: string): { get(): unknown } }; harness: unknown };
type Helpers = { setup(t: unknown): Promise<any>; connect(harness: any, bb: any): Promise<Side>; restart(harness: any): Promise<Side> };

const sepa = { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" };
const vat = (base: string) => ({ baseMinor: base, rate: "21", vatMinor: String(BigInt(base) * 21n / 100n) });

export async function closedScenario(t: unknown, { setup, connect, restart }: Helpers) {
  const host = await setup(t);
  let side = await connect(host.harness, host.bb);
  const { call } = side;
  await call("registry.add", { kind: "business", id: "business", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "client-k", businessId: "business", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "project", id: "project-p", clientId: "client-k", name: "Проект П" });
  // The activity's loss (−100 € plus a reimbursed one): the joint base of the earlier rule.
  await call("expenses.create", { clientId: "client-k", expense: { projectId: "project-p", id: "tool", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-09-10", minor: "12100", currency: "EUR", basis: "Licencia (sintética)", vat: vat("10000") } });
  await call("expenses.create", { clientId: "client-k", expense: { projectId: "project-p", id: "trip", supplier: "SYNTHRAIL SA", category: "other",
    date: "2026-10-05", minor: "6050", currency: "EUR", basis: "Billete (sintético)", vat: vat("5000") } });
  // Reimbursed by the client next year, outside an invoice.
  await call("expenses.settleCompensation", { projectId: "project-p", expenseId: "trip", way: "separate", on: "2027-01-05" });
  // A supplier of the EU classified, no invoice in Ledger: the reverse charge of the III quarter.
  const { id } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: sepa });
  const content = "id,date,amount,currency,description\nm1,2026-08-10,-100.00,EUR,SYNTHMIND IRELAND LTD\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  await call("personal.label", { operations: [{ account: id, id: "m1" }], sphere: "business" });
  await call("spainTax.classify", { key: "synthmind", place: "eu", country: "IE", vatNumber: "IE9999999X" });
  // The III quarter's 303 filed (AEAT archive) with its result.
  await call("taxArchive.add", { kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-303", periodId: "per-3t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await call("taxArchive.add", { kind: "declaration", id: "dec-303", periodId: "per-3t", documentId: "doc-303", model: "303", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("spainTax.recordFiled", { declarationId: "dec-303", resultMinor: "-2100", pendingMinor: "0" });
  // The family, the joint filing, the year closed.
  await call("irpf.saveFamily", { marriedOn: "2020-05-01", spouseResident: true, spouseIncomeMinor: "3000000", children: [{ birthYear: 2022 }] });
  await call("irpf.saveFiling", { year: 2026, filing: "joint" });
  await call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", filing: "joint", closed: true });
  // Closed before the update: the year's record dropped and fixed again by the start-up. The filed quarter keeps the record
  // the earlier version wrote when the declaration entered the archive (as on the owner's BB).
  side.db.exec("DELETE FROM ledger_irpf_closed_years;");
  side = await restart(side.harness);
  for (let i = 0; i < 100 && !side.db.prepare("SELECT 1 FROM ledger_filed_periods").get(); i++) await new Promise(resolve => setImmediate(resolve));
  return side;
}

/** What a closed year and a filed quarter show, without the texts (new notes may be added; figures may not change). */
export async function closedFigures(call: Call) {
  const views = { annual: await call("irpf.annual", { year: 2026 }), deductions: await call("irpf.deductions", { year: 2026 }),
    quarter3: await call("spainTax.quarter", { year: 2026, quarter: 3 }) };
  // `unconfirmed` — K1's status of a 303 whose filing the owner has not recorded yet (the declaration is in the archive): no figure.
  return JSON.parse(JSON.stringify(views, (key, value) => ["note", "notes", "issues", "assumptions", "label", "text", "title", "reason", "source", "sourceReason", "calculationRows", "calculationParts", "unconfirmed"].includes(key)
    ? undefined : value).replace(/acct-[0-9a-f]{8}/gu, "acct"));
}
