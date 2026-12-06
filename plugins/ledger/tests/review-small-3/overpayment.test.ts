// Small slice 3, item 2: a client's overpayment of an invoice with Spanish IVA. The invoice 6 400,00 + IVA 1 344,00 is
// paid 7 744,00, then corrected by -45,32 (IVA -9,52): the register keeps 54,84 as the client's advance and income 130 /
// 100 counts the whole receipt less the corrected IVA — 6 409,52. Whether that is right (return it, or an advance with its
// IVA in 303) is the accountant's question: the figures stay as they are, the overpayment is said next to them.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { checkText } from "../../src/ui/settlements/model.ts";
import { settlementStand } from "../settlements/fixture.ts";

const incomeNote = "Переплата клиента 54,84 € учтена как доход: аванс или возврат — вопрос бухгалтеру.";
const vatNote = "С переплаты клиента 54,84 € (договор deal) IVA не начислен: она учтена как доход — аванс или возврат, вопрос бухгалтеру.";

async function overpaid(t: Parameters<typeof settlementStand>[0]) {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-11-20", amount: "7744.00" }], "2026-12-21T10:00:00Z");
  await stand.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999",
    taxKind: "es_business", address: "Calle Real 1, València" });
  const invoice = await stand.issue("2026-11-10", [{ description: "Honorarios", minor: "640000", vat: "domestic", rate: "21" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  return { stand, invoice };
}
async function rectify(stand: Awaited<ReturnType<typeof overpaid>>["stand"], id: string) {
  const input = { id: id.slice("manual:".length), on: "2026-12-21", reason: "Descuento", lines: [{ index: 0, minor: "-4532" }] };
  await stand.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewRectify", input)).token });
}
const box = (quarter: { boxes: { box: string; minor: string }[] }, id: string) => quarter.boxes.find(row => row.box === id)?.minor;

test("переплата после исправления: доход 130/100 и 303 прежние, рядом сказано о переплате", async t => {
  const { stand, invoice } = await overpaid(t);
  await rectify(stand, invoice.id);
  const { call } = stand;
  const target = (await call("cashflow.view")).taxTarget;
  assert.equal(target.incomeMinor, "640952");
  assert.equal(target.notes.filter((note: string) => note.startsWith("Переплата")).join("|"), incomeNote);
  const annual = await call("irpf.annual", { year: 2026 });
  assert.equal(annual.incomeMinor, "640952");
  assert.equal(annual.notes.filter((note: string) => note.startsWith("Переплата")).join("|"), incomeNote);
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual([box(q4, "07"), box(q4, "09")], ["635468", "133448"]);
  assert.equal(q4.issues.filter((note: string) => note.startsWith("С переплаты")).join("|"), vatNote);
  const check = await call("settlements.check");
  assert.deepEqual(check.overpaidIncome, [{ contractId: "deal", invoiceIds: [invoice.id], date: "2026-11-20", currency: "EUR", minor: "5484" }]);
  assert.equal(checkText(check).overpaid, "Переплата клиента 54,84 € (договор deal) учтена как доход: аванс или возврат — вопрос бухгалтеру.");
  // The parent's decision after small slice 3: an overpayment a correction made is not an advance to invoice — the notes
  // of an advance are not shown for it, the one question to the accountant stays.
  assert.deepEqual(q4.issues.filter((note: string) => note.startsWith("Не учтено: авансы")), []);
  assert.deepEqual(check.advanceWithVat, []);
  assert.equal(checkText(check).advance, undefined);
});

test("настоящий аванс рядом с переплатой по исправлению: прежние заметки об авансе — только на аванс, новая — только на переплату", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-11-20", amount: "7744.00" }, { id: "r2", date: "2026-11-25", amount: "1500.00" }],
    "2026-12-21T10:00:00Z");
  const { call } = stand;
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999",
    taxKind: "es_business", address: "Calle Real 1, València" });
  const first = await stand.issue("2026-11-10", [{ description: "Honorarios", minor: "640000", vat: "domestic", rate: "21" }]);
  const second = await stand.issue("2026-11-12", [{ description: "Consultas", minor: "100000", vat: "domestic", rate: "21" }]);
  await stand.pay("r1", [{ invoiceId: first.id, minor: "774400" }]);
  // Paid beyond the invoice at the payment: 290,00 is the client's advance, as before.
  await stand.pay("r2", [{ invoiceId: second.id, minor: "121000" }]);
  const before = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(before.issues.filter((note: string) => note.startsWith("Не учтено: авансы") || note.startsWith("С переплаты")),
    ["Не учтено: авансы — договор deal: аванс 290,00 EUR получен в квартале; IVA начисляется при получении (LIVA ст. 75.Dos) — нужен счёт на аванс."]);
  assert.deepEqual((await call("settlements.check")).advanceWithVat, ["deal"]);
  assert.equal("overpaidIncome" in await call("settlements.check"), false);
  assert.equal((await call("cashflow.view")).taxTarget.notes.some((note: string) => note.startsWith("Переплата")), false);
  await rectify(stand, first.id);
  const target = (await call("cashflow.view")).taxTarget;
  // 6 409,52 + (1 000,00 + 290,00): the figures as before.
  assert.equal(target.incomeMinor, "769952");
  assert.equal(target.notes.filter((note: string) => note.startsWith("Переплата")).join("|"), incomeNote);
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual([box(q4, "07"), box(q4, "09")], ["735468", "154448"]);
  assert.deepEqual(q4.issues.filter((note: string) => note.startsWith("Не учтено: авансы") || note.startsWith("С переплаты")), [
    "Не учтено: авансы — договор deal: аванс 290,00 EUR получен в квартале; IVA начисляется при получении (LIVA ст. 75.Dos) — нужен счёт на аванс.",
    vatNote]);
  const check = await call("settlements.check");
  assert.deepEqual([check.advanceWithVat, check.overpaidIncome.map((row: { minor: string }) => row.minor)], [["deal"], ["5484"]]);
});

test("без переплаты заметок нет", async t => {
  const { stand } = await overpaid(t);
  const { call } = stand;
  assert.equal((await call("cashflow.view")).taxTarget.notes.some((note: string) => note.startsWith("Переплата")), false);
  assert.equal((await call("spainTax.quarter", { year: 2026, quarter: 4 })).issues.some((note: string) => note.startsWith("С переплаты")), false);
  const check = await call("settlements.check");
  assert.equal("overpaidIncome" in check, false);
  assert.equal(checkText(check).overpaid, undefined);
});
