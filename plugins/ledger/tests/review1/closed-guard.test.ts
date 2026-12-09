// Review 1, finding 9 (strengthened guard): on a closed year a write either is refused, or is lawful bookkeeping that changes
// no figure of the year — model 100, the year's deductions. Both a year closed by this version and one closed before it.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setup } from "../server/fixture.ts";
import { connect, restart } from "./restart.ts";

const family = { marriedOn: "2020-05-01", spouseResident: true, spouseIncomeMinor: "3000000", children: [{ birthYear: 2022 }] };
const settings = { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review" };
const expense = (id: string, date: string) => ({ projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other", date, minor: "12100",
  currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } });
type Call = <T = any>(method: string, input?: object) => Promise<T>;

async function closedYear(t: TestContext, migrated: boolean) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  const host = await setup(t);
  let side = await connect(host.harness as never, host.bb);
  await side.call("registry.add", { kind: "business", id: "business", name: "Синтетическое дело" });
  await side.call("registry.add", { kind: "client", id: "client-k", businessId: "business", name: "Клиент К" });
  await side.call("registry.add", { kind: "project", id: "project-p", clientId: "client-k", name: "Проект П" });
  await side.call("expenses.create", { clientId: "client-k", expense: { ...expense("tool", "2026-09-10"), projectId: "project-p" } });
  await side.call("irpf.saveFamily", family);
  await side.call("irpf.saveFiling", { year: 2026, filing: "joint" });
  await side.call("irpf.saveSettings", { ...settings, filing: "joint", closed: true });
  if (migrated) {
    side.db.exec("DELETE FROM ledger_irpf_closed_years");
    side = await restart(side.harness as never);
  }
  return side;
}
const figures = async (call: Call) => JSON.stringify([{ ...await call("irpf.annual", { year: 2026 }), notes: undefined },
  { ...await call("irpf.deductions", { year: 2026 }), issues: undefined }]);

for (const migrated of [false, true]) {
  test(`закрытый 2026${migrated ? " (закрыт до обновления)" : ""}: записи года отклоняются, допустимые записи не меняют ни одной цифры`, async t => {
    const { call } = await closedYear(t, migrated);
    const before = await figures(call);
    // Closed before the update: counted by the rules it was closed with — 5 129,25 € as before; today's rule (the activity's
    // −100 € in the joint base, art. 48 LIRPF: 26 500 → 5 098,25 €) is only named. Closed with this version: what the open
    // year showed when it closed (review 1 of the second queue, finding 2).
    assert.match(before, migrated ? /"resultMinor":"512925"/u : /"resultMinor":"509825"/u);
    const notes = (await call("irpf.annual", { year: 2026 })).notes as string[];
    assert.equal(notes.some(note => /^По действующему правилу было бы 5\s098,25\s€ \(совместная база с убытком деятельности, ст\. 48 и 84\.5 LIRPF\): год закрыт прежней версией Ledger и не пересчитывается — ждёт бухгалтера\.$/u.test(note)), migrated);
    // Refused: they would change the closed year.
    await assert.rejects(call("irpf.saveSettings", { ...settings, withholdingMinor: "12345", closed: true }), { code: "invalid" });
    await assert.rejects(call("irpf.saveFiling", { year: 2026, filing: "individual" }), { code: "invalid" });
    await assert.rejects(call("irpf.saveResidence", { year: 2026, es: { status: "nonresident" }, ru: { status: "resident", daysInRussia: 200 },
      source: "Синтетика", review: "needs_review", includeForeign: false, foreignCredit: null }), { code: "invalid" });
    await assert.rejects(call("irpf.saveAsset", { id: null, title: "Ноутбук", group: "information", inServiceOn: "2026-07-01", costMinor: "150000",
      isNew: true, source: null }), { code: "invalid" });
    await assert.rejects(call("irpf.saveAsset", { id: null, title: "Ноутбук", group: "information", inServiceOn: "2026-07-01", isNew: true, costMinor: null,
      source: { projectId: "project-p", expenseId: "tool" } }), { code: "invalid" });
    // Lawful bookkeeping on the closed year: recorded, and no figure of the year moves.
    await call("irpf.saveFamily", { ...family, spouseIncomeMinor: "0" });
    await call("spainTax.classify", { key: "synthtools", place: "non_eu", country: "US", vatNumber: null });
    await call("spainTax.classifyInvoice", { projectId: "project-p", expenseId: "tool", regime: "eu_charged", supplierName: "Synthtools", country: "IE",
      vatNumber: null, reference: "ST-1" });
    await call("expenses.create", { clientId: null, expense: expense("late", "2026-11-20") });
    await call("expenses.settleCompensation", { projectId: "project-p", expenseId: "tool", way: "separate", on: "2027-01-05" });
    await call("taxArchive.add", { kind: "period", id: "per-0a", taxpayerId: "tp", year: 2026, code: "0A" });
    assert.equal(await figures(call), before);
  });
}

test("контроль: те же допустимые записи на открытом 2026 меняют вычеты года (иначе страж ничего не доказывает)", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  const host = await setup(t);
  const { call } = await connect(host.harness as never, host.bb);
  await call("registry.add", { kind: "business", id: "business", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "client-k", businessId: "business", name: "Клиент К" });
  await call("registry.add", { kind: "project", id: "project-p", clientId: "client-k", name: "Проект П" });
  await call("expenses.create", { clientId: "client-k", expense: { ...expense("tool", "2026-09-10"), projectId: "project-p" } });
  const deductions = async () => JSON.stringify(await call("irpf.deductions", { year: 2026 }));
  for (const [method, input] of [
    ["spainTax.classifyInvoice", { projectId: "project-p", expenseId: "tool", regime: "eu_charged", supplierName: "Synthtools", country: "IE", vatNumber: null, reference: "ST-1" }],
    ["expenses.create", { clientId: null, expense: expense("late", "2026-11-20") }],
    ["expenses.settleCompensation", { projectId: "project-p", expenseId: "tool", way: "separate", on: "2026-12-05" }],
  ] as const) {
    const before = await deductions();
    await call(method, input);
    assert.notEqual(await deductions(), before, method);
  }
});
