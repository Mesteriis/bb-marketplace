// Review 1, finding 3: a year closed before the update has its model 100 estimate fixed too, and says when it was fixed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";
import { connect, restart } from "./restart.ts";

const family = { marriedOn: "2020-05-01", spouseResident: true, spouseIncomeMinor: "3000000", children: [{ birthYear: 2022 }] };
const settings = { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review" };

test("p2: 2026 закрыт до обновления; после обновления запись 130 III квартала с платежом 1 500 € не меняет 5 129,25 €", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  const host = await setup(t);
  const first = await connect(host.harness as never, host.bb);
  await first.call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await first.call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await first.call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  first.db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 7, '2026-09', 'EUR', '1000000', x'00', 'h', x'00', 'p')").run();
  await first.call("irpf.saveFamily", family);
  await first.call("irpf.saveSettings", { ...settings, closed: true });
  assert.equal((await first.call("irpf.annual", { year: 2026 })).resultMinor, "512925");
  // As before the update: no record of what the closed year was counted from.
  first.db.exec("DELETE FROM ledger_irpf_closed_years");
  const second = await restart(first.harness as never);
  const fixed = await second.call("irpf.annual", { year: 2026 });
  assert.equal(fixed.resultMinor, "512925");
  assert.ok(fixed.notes.some((note: string) => /закрыт до обновления Ledger: оценка зафиксирована при обновлении 10\.01\.2027 по данным на ту дату/u.test(note)));
  const add = (input: object) => second.call("taxArchive.add", input);
  await add({ kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await add({ kind: "document", id: "doc-130", periodId: "per-3t", name: "130.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-130").toString("base64") });
  await add({ kind: "declaration", id: "dec-130", periodId: "per-3t", documentId: "doc-130", model: "130", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await add({ kind: "payment", id: "pay-130", periodId: "per-3t", documentId: "doc-130", declarationId: "dec-130", paidOn: "2026-10-20", minor: "150000",
    reference: "NRC-SYNTH" });
  assert.equal((await second.call("irpf.annual", { year: 2026 })).resultMinor, "512925");
  const rows = second.db.prepare("SELECT body FROM ledger_irpf_closed_years").all().map((row: { body: string }) => JSON.parse(row.body));
  assert.deepEqual(rows.map((row: { year: number; reason: string; view: unknown }) => [row.year, row.reason, row.view !== null]), [[2026, "migration", true]]);
});
