// Small slice 4 (review of small slice 3, findings 1–2): the notes of an overpayment a correction made.
// - A correction that frees a payment whole (605 + 605, then -500) is an overpayment, not an advance to invoice.
// - An overpayment set off against a new invoice is no longer one: its IVA is in that invoice, nothing is said after;
//   a part set off leaves the rest said.
// The figures stay as they are. Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { checkText } from "../../src/ui/settlements/model.ts";
import { settlementStand } from "../settlements/fixture.ts";

const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Real 1, València" };
type Stand = Awaited<ReturnType<typeof settlementStand>>;
async function rectify(stand: Stand, id: string, minor: string) {
  const input = { id: id.slice("manual:".length), on: "2026-12-21", reason: "Descuento", lines: [{ index: 0, minor }] };
  await stand.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewRectify", input)).token });
}
async function offset(stand: Stand, invoiceId: string, minor: string) {
  const input = { clientId: "client", contractId: "deal", invoiceId, minor, on: "2026-12-21" };
  await stand.call("settlements.offset", { requestId: randomUUID(), ...input, confirmation: (await stand.call("settlements.previewOffset", input)).token });
}
const box = (quarter: { boxes: { box: string; minor: string }[] }, id: string) => quarter.boxes.find(row => row.box === id)?.minor;
async function notes(stand: Stand) {
  const { call } = stand;
  const target = (await call("cashflow.view")).taxTarget;
  const annual = await call("irpf.annual", { year: 2026 });
  const q4 = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  const check = await call("settlements.check");
  return {
    incomeMinor: target.incomeMinor, annualIncomeMinor: annual.incomeMinor, boxes: ["07", "09", "27"].map(id => box(q4, id)),
    target: target.notes.filter((note: string) => note.startsWith("Переплата")),
    annual: annual.notes.filter((note: string) => note.startsWith("Переплата")),
    vat: q4.issues.filter((note: string) => note.startsWith("С переплаты") || note.startsWith("Не учтено: авансы")),
    advanceWithVat: check.advanceWithVat, overpaid: (check.overpaidIncome ?? []).map((row: { minor: string }) => row.minor),
    checkText: [checkText(check).advance, checkText(check).overpaid],
  };
}

test("исправление освобождает вторую оплату целиком (605 + 605, −500): это переплата, а не аванс «нужен счёт»", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-11-20", amount: "605.00" }, { id: "r2", date: "2026-11-25", amount: "605.00" }],
    "2026-12-21T10:00:00Z");
  await stand.call("registry.update", spanish);
  const invoice = await stand.issue("2026-11-10", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "60500" }]);
  await stand.pay("r2", [{ invoiceId: invoice.id, minor: "60500" }]);
  await rectify(stand, invoice.id, "-50000");
  assert.deepEqual(await notes(stand), {
    // Income: 500,00 of the corrected base plus the whole second receipt 605,00 — as before.
    incomeMinor: "110500", annualIncomeMinor: "110500", boxes: ["50000", "10500", "10500"],
    target: ["Переплата клиента 605,00 € учтена как доход: аванс или возврат — вопрос бухгалтеру."],
    annual: ["Переплата клиента 605,00 € учтена как доход: аванс или возврат — вопрос бухгалтеру."],
    vat: ["С переплаты клиента 605,00 € (договор deal) IVA не начислен: она учтена как доход — аванс или возврат, вопрос бухгалтеру."],
    advanceWithVat: [], overpaid: ["60500"],
    checkText: [undefined, "Переплата клиента 605,00 € (договор deal) учтена как доход: аванс или возврат — вопрос бухгалтеру."],
  });
});

test("переплата зачтена в новый счёт целиком: заметок о переплате нет, IVA нового счёта в 303; зачтена частично — остаток сказан", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-11-20", amount: "1210.00" }], "2026-12-21T10:00:00Z");
  await stand.call("registry.update", spanish);
  const invoice = await stand.issue("2026-11-10", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await rectify(stand, invoice.id, "-20000");
  const next = await stand.issue("2026-12-21", [{ description: "Consultas", minor: "50000", vat: "domestic", rate: "21" }]);
  // A part set off: 100,00 of 242,00 — the rest 142,00 is said.
  await offset(stand, next.id, "10000");
  assert.deepEqual(await notes(stand), {
    incomeMinor: "104200", annualIncomeMinor: "104200", boxes: ["130000", "27300", "27300"],
    target: ["Переплата клиента 142,00 € учтена как доход: аванс или возврат — вопрос бухгалтеру."],
    annual: ["Переплата клиента 142,00 € учтена как доход: аванс или возврат — вопрос бухгалтеру."],
    vat: ["С переплаты клиента 142,00 € (договор deal) IVA не начислен: она учтена как доход — аванс или возврат, вопрос бухгалтеру."],
    advanceWithVat: [], overpaid: ["14200"],
    checkText: [undefined, "Переплата клиента 142,00 € (договор deal) учтена как доход: аванс или возврат — вопрос бухгалтеру."],
  });
  // The rest set off: the advance is 0, the sum paid the new invoice, whose IVA 105,00 is in 303 (27 = 273,00).
  await offset(stand, next.id, "14200");
  assert.deepEqual(await notes(stand), {
    incomeMinor: "104200", annualIncomeMinor: "104200", boxes: ["130000", "27300", "27300"],
    target: [], annual: [], vat: [], advanceWithVat: [], overpaid: [], checkText: [undefined, undefined],
  });
});

test("одно поступление на два счёта, исправлен один: переплата называет только исправленный счёт", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-11-20", amount: "2420.00" }], "2026-12-21T10:00:00Z");
  await stand.call("registry.update", spanish);
  const first = await stand.issue("2026-11-10", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" }]);
  const second = await stand.issue("2026-11-11", [{ description: "Consultas", minor: "100000", vat: "domestic", rate: "21" }]);
  await stand.pay("r1", [{ invoiceId: first.id, minor: "121000" }, { invoiceId: second.id, minor: "121000" }]);
  await rectify(stand, second.id, "-30000");
  assert.deepEqual((await stand.call("settlements.check")).overpaidIncome,
    [{ contractId: "deal", invoiceIds: [second.id], date: "2026-11-20", currency: "EUR", minor: "36300" }]);
});

test("переплата III квартала, зачтённая в IV: 303 III называет её переплатой до зачёта и авансом после, 303 IV — только новый счёт", async t => {
  // The parent's decision after small slice 4: the notes follow the register as it is now — this behaviour is kept, written down.
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-08-20", amount: "1210.00" }], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await call("registry.update", spanish);
  const invoice = await stand.issue("2026-08-10", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await rectify(stand, invoice.id, "-20000");
  const quarters = async () => Promise.all([3, 4].map(async quarter => {
    const view = await call("spainTax.quarter", { year: 2026, quarter });
    return { boxes: ["07", "09", "27"].map(id => box(view, id)),
      notes: view.issues.filter((note: string) => note.startsWith("С переплаты") || note.startsWith("Не учтено: авансы")) };
  }));
  assert.deepEqual(await quarters(), [
    { boxes: ["80000", "16800", "16800"],
      notes: ["С переплаты клиента 242,00 € (договор deal) IVA не начислен: она учтена как доход — аванс или возврат, вопрос бухгалтеру."] },
    { boxes: ["0", "0", "0"], notes: [] },
  ]);
  const next = await stand.issue("2026-12-21", [{ description: "Consultas", minor: "50000", vat: "domestic", rate: "21" }]);
  await offset(stand, next.id, "24200");
  // Set off, the overpayment is an advance spent on the new invoice: 303 III names the advance of its receipt, as any
  // advance; 303 IV holds the new invoice with its IVA and no note. The boxes of III do not move.
  assert.deepEqual(await quarters(), [
    { boxes: ["80000", "16800", "16800"],
      notes: ["Не учтено: авансы — договор deal: аванс 242,00 EUR получен в квартале; IVA начисляется при получении (LIVA ст. 75.Dos) — нужен счёт на аванс."] },
    { boxes: ["50000", "10500", "10500"], notes: [] },
  ]);
  const target = (await call("cashflow.view")).taxTarget;
  assert.deepEqual([target.incomeMinor, target.notes.filter((note: string) => note.startsWith("Переплата"))], ["104200", []]);
});
