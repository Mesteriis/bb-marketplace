// Slice A guard (review 4 of the second queue) through RPC: the same seeded steps — sales and their payments, invoices of
// every regime, filings of 303 by the owner with everything in — run on this version, which also gets dates of receipt
// before and after the filings, and on the reference: LEDGER_BASE=<2e388b8d plugins/ledger> (the installed version, which
// has no date of receipt) or, without it, this version with no dates of receipt. Compared at the end: every box of 303 in
// six quarters and what changed after filing, the IRPF expenses, model 130 by quarter and model 100. On this version alone:
// a filing with everything in and no edit in between changes no box of any quarter, and a filed quarter keeps its
// numbers whatever is edited later. SETS (default 40) sets from FROM (default 1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup as setupHere } from "../server/fixture.ts";

const base = process.env.LEDGER_BASE;
const setupReference = base ? (await import(`${base}/tests/server/fixture.ts`)).setup as typeof setupHere : setupHere;
const sets = Number(process.env.SETS ?? 40);
const from = Number(process.env.FROM ?? 1);
const quarters = [[2026, 1], [2026, 2], [2026, 3], [2026, 4], [2027, 1], [2027, 2]] as const;
const regimes = ["es_vat", "es_vat", "es_vat", "eu_reverse", "foreign_reverse", "no_invoice"] as const;
const sepa = { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" };
const pad = (n: number) => String(n).padStart(2, "0");

type Step = { kind: "sale" | "expense" | "receipt" | "filing"; data: any };

/** The set's steps, from its seed alone. */
function plan(seed: number): Step[] {
  let state = seed * 48271 % 2147483647 || 1;
  const rnd = () => (state = state * 16807 % 2147483647) / 2147483647;
  const int = (n: number) => Math.floor(rnd() * n);
  const dayIn = (year: number, quarter: number) => `${year}-${pad((quarter - 1) * 3 + 1 + int(3))}-${pad(1 + int(28))}`;
  const steps: Step[] = [];
  const expenses: { id: string; projectId: string; date: string }[] = [];
  let n = 0;
  for (const [year, quarter] of quarters) {
    for (let i = int(2); i > 0; i--) steps.push({ kind: "sale", data: { number: ++n, date: dayIn(year, quarter), minor: String((1 + int(30)) * 10000) } });
    for (let i = int(4); i > 0; i--) {
      const id = `e${++n}`;
      const vat = (1 + int(300)) * 21;
      const expense = { projectId: ["_general", "pa"][int(2)], id, supplier: `Synth ${n} SL`, category: int(6) ? "other" : "equipment", date: dayIn(year, quarter),
        minor: String(vat * 100 / 21 + vat), currency: "EUR", basis: "Factura", vat: { baseMinor: String(vat * 100 / 21), rate: "21", vatMinor: String(vat) } };
      steps.push({ kind: "expense", data: { expense, regime: regimes[int(regimes.length)] } });
      expenses.push(expense);
    }
    const receipts = () => {
      for (const row of expenses) if (int(3) === 0) {
        const [y, q] = quarters[int(quarters.length)];
        const day = dayIn(y, q);
        steps.push({ kind: "receipt", data: { ...row, receivedOn: day < row.date ? row.date : day } });
      }
    };
    receipts();
    if (int(2)) steps.push({ kind: "filing", data: { year, quarter, filedOn: `${quarter === 4 ? year + 1 : year}-${pad(quarter === 4 ? 1 : quarter * 3 + 1)}-${pad(10 + int(10))}` } });
    receipts();
  }
  return steps;
}

const boxes = (view: any) => view.boxes.map((row: any) => `${row.box}=${row.minor}`).join(" ");

async function run(setup: typeof setupHere, t: any, steps: Step[], withReceipts: boolean, bad: string[], set: number) {
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  for (const row of [{ kind: "business", id: "biz", name: "Синтетическое дело" },
    { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" },
    { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" },
    { kind: "project", id: "pa", clientId: "cl", name: "Проект Синтез" }]) await call("registry.add", row);
  const account = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current", currencies: ["EUR"], requisites: sepa });
  const db = host.bb.storage.database();
  const sales = steps.filter(step => step.kind === "sale").map(step => step.data);
  if (sales.length) {
    const content = ["id,date,amount,currency,description", ...sales.map(row => `in${row.number},${row.date},${(Number(row.minor) * 1.21 / 100).toFixed(2)},EUR,Transferencia Cliente Síntesis`)].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id: account.id, format: "csv", content });
    await call("accounts.applyImport", { id: account.id, format: "csv", content, confirmation: preview.token });
    for (const row of sales) {
      db.prepare("INSERT INTO imported_invoices VALUES ('arch', ?, ?, ?, 'EUR', ?, x'00', 'h', x'00', 'p')").run(Number(row.date.slice(0, 4)), row.number, row.date.slice(0, 7), row.minor);
      db.prepare("INSERT INTO ledger_bank_payments VALUES (?, ?, 'arch', ?, ?, ?, '0', 'x', '{}')").run(account.id, `in${row.number}`, Number(row.date.slice(0, 4)), row.number, String(Number(row.minor) * 121 / 100));
    }
    // Rows written past the registry: a later registry write moves the data version on.
    await call("registry.add", { kind: "project", id: "pz", clientId: "cl", name: "Проект Z" });
  }
  const all = async () => Promise.all(quarters.map(async ([year, quarter]) => boxes(await call("spainTax.quarter", { year, quarter }))));
  const kept = new Map<string, string>();
  const live = new Map<string, any>();
  for (const step of steps) {
    if (step.kind === "expense") {
      const { expense, regime } = step.data;
      await call("expenses.create", { clientId: null, expense });
      await call("spainTax.classifyInvoice", { projectId: expense.projectId, expenseId: expense.id, regime, supplierName: expense.supplier,
        country: regime === "foreign_reverse" ? "US" : regime === "eu_reverse" ? "IE" : "ES", vatNumber: null, reference: `R-${expense.id}` });
      live.set(expense.id, expense);
    } else if (step.kind === "receipt" && withReceipts) {
      const expense = live.get(step.data.id);
      const next = { ...expense, vat: { ...expense.vat, receivedOn: step.data.receivedOn } };
      await call("expenses.update", { projectId: expense.projectId, expenseId: expense.id, expense: next });
      live.set(expense.id, next);
    } else if (step.kind === "filing") {
      const { year, quarter, filedOn } = step.data;
      const before = withReceipts ? await all() : null;
      const preview = await call("spainTax.previewFiling", { model: "303", year, quarter, filedOn });
      await call("spainTax.recordFiling", { model: "303", year, quarter, filedOn,
        choices: Object.fromEntries(preview.choose.map((row: any) => [row.key, "in"])), confirmation: preview.token });
      if (before) {
        const after = await all();
        after.forEach((value, i) => { if (value !== before[i]) bad.push(`набор ${set}: подача ${quarter} кв. ${year} («всё вошло», без правок) изменила ${quarters[i][1]} кв. ${quarters[i][0]}: ${before[i]} → ${value}`); });
      }
      kept.set(`${year}-${quarter}`, boxes(await call("spainTax.quarter", { year, quarter })));
    }
  }
  const result: string[] = [];
  for (const [year, quarter] of quarters) {
    const view = await call("spainTax.quarter", { year, quarter });
    result.push(`303 ${quarter}/${year}: ${boxes(view)}`);
    result.push(`после подачи ${quarter}/${year}: ${(view.afterFiling?.rows ?? []).map((row: any) => `${row.kind}:${row.id} ${row.baseMinor} ${row.vatMinor}`).join(", ")}`);
    const filed = kept.get(`${year}-${quarter}`);
    if (withReceipts && filed !== undefined && filed !== boxes(view)) bad.push(`набор ${set}: поданный ${quarter} кв. ${year} изменился: ${filed} → ${boxes(view)}`);
  }
  for (const year of [2026, 2027]) {
    const deductions = await call("irpf.deductions", { year });
    result.push(`IRPF ${year}: ${deductions.quarters.map((row: any) => `${row.quarter}:${row.expensesMinor}/${row.totalMinor}`).join(" ")}`);
    result.push(...deductions.rows.map((row: any) => `IRPF ${year} ${row.id} ${row.quarter} ${row.irpfMinor} ${row.vatDeductedMinor}`));
    const annual = await call("irpf.annual", { year });
    result.push(`130 ${year}: ${annual.advances.map((row: any) => `${row.quarter}:${row.estimateMinor}`).join(" ")}`);
    result.push(`100 ${year}: доход ${annual.incomeMinor} расход ${annual.expensesMinor} нетто ${annual.netMinor} итог ${annual.resultMinor}`);
  }
  return result;
}

test(`срез А, RPC: наборы ${from}..${from + sets - 1} — IRPF, 130 и 100 при датах получения как ${base ? `в эталоне ${base.split("/").slice(-3, -2)[0]}` : "без дат получения"}; поданный 303 не меняется, подача «всё вошло» ничего не меняет`, { timeout: 3_600_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-07-20T10:00:00Z") });
  const bad: string[] = [];
  let receipts = 0;
  let filings = 0;
  for (let set = from; set < from + sets; set++) {
    const steps = plan(set);
    receipts += steps.filter(step => step.kind === "receipt").length;
    filings += steps.filter(step => step.kind === "filing").length;
    const got = await run(setupHere, t, steps, true, bad, set);
    const want = await run(setupReference, t, steps, false, bad, set);
    if (process.env.DUMP) console.log(got.join("\n"));
    // Tax audit item 6 (art. 99.Cuatro LIVA): the day of receipt moves the IVA deduction of an open quarter by design; IRPF,
    // 130 and 100 stay as without it, filed quarters stay as filed (checked above).
    got.forEach((line, i) => { if (!/^(303 |после подачи )/u.test(line) && line !== want[i]) bad.push(`набор ${set}: ${line} ≠ ${want[i]}`); });
    if (got.length !== want.length) bad.push(`набор ${set}: строк ${got.length} ≠ ${want.length}`);
  }
  const count = (pattern: RegExp) => bad.filter(line => pattern.test(line)).length;
  console.log(`наборов ${sets}, дат получения ${receipts}, подач ${filings}, нарушений ${bad.length}: подача изменила графы — ${count(/: подача /u)}, `
    + `поданный квартал изменился — ${count(/: поданный /u)}, расхождений с эталоном — ${count(/ ≠ /u)}`);
  assert.ok(receipts > sets && filings > sets);
  assert.deepEqual(bad.slice(0, 5), []);
});
