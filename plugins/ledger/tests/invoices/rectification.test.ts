// A rectifying invoice on a part of the sum (K1c), through the plugin's own RPC: its R number, the debt lowered, an
// overpayment turned into the advance, never more than the lines have left; 303/349 by the rules of K1. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import { settlementStand } from "../settlements/fixture.ts";

async function stand(t: Parameters<typeof settlementStand>[0], receipts: { id: string; date: string; amount: string }[] = []) {
  const s = await settlementStand(t, receipts, "2026-12-21T10:00:00Z");
  const invoice = await s.issue("2026-12-01", [{ description: "Работы", minor: "785600", vat: "eu_b2b" }]);
  const rectify = async (minor: string) => {
    const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Скидка по согласованию", lines: [{ index: 0, minor }] };
    const preview = await s.call("invoices.previewRectify", input);
    const card = await s.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: preview.token });
    return { preview, card };
  };
  return { ...s, invoice, rectify };
}

test("счёт 7 856,00, исправление −1 000,00: DEAL/2026/R/1, долг 6 856,00; второе −7 000,00 — отказ (больше остатка); 349 — в том же квартале уменьшает", async t => {
  const { call, invoice, rectify } = await stand(t);
  const { preview, card } = await rectify("-100000");
  assert.deepEqual([preview.reference, preview.amountMinor, preview.totalAfterMinor], ["DEAL/2026/R/1", "-100000", "685600"]);
  assert.deepEqual([card.totalMinor, card.rectifications.map((row: any) => [row.reference, row.amountMinor])], ["785600", [["DEAL/2026/R/1", "-100000"]]]);
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "685600", advanceMinor: "0" }]);
  await assert.rejects(rectify("-700000"), { code: "invalid", message: "Исправление больше того, что осталось в строке счёта." });
  const quarter = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(quarter.rows.filter((row: any) => row.kind === "sale").map((row: any) => [row.date, row.baseMinor]),
    [["2026-12-01", "785600"], ["2026-12-21", "-100000"]]);
  assert.deepEqual(quarter.form349.rows.map((row: any) => row.baseMinor), ["685600"]);
  // The void after it takes back what is left, numbered next in the R series.
  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Выставлен по ошибке" };
  const { token } = await call("invoices.previewVoid", input);
  await call("invoices.void", { requestId: randomUUID(), ...input, confirmation: token });
  const voided = (await call("invoices.get", { id: invoice.id })).invoice.voided;
  assert.deepEqual([voided.reference, voided.amountMinor], ["DEAL/2026/R/2", "-685600"]);
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "0", advanceMinor: "0" }]);
});

test("оплаченный полностью до исправления: −1 000,00 становится авансом клиента", async t => {
  const { call, pay, invoice, rectify } = await stand(t, [{ id: "r1", date: "2026-12-10", amount: "7856.00" }]);
  await pay("r1", [{ invoiceId: invoice.id, minor: "785600" }]);
  await rectify("-100000");
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "-100000", advanceMinor: "100000" }]);
  assert.equal((await call("invoices.get", { id: invoice.id })).restMinor, "0");
  assert.equal((await call("settlements.check")).ok, true);
});

const cents = async (t: any, base: string, cuts: string[]) => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-01", [{ description: "Работы", minor: base, vat: "domestic" }]);
  const amounts: string[] = [];
  for (const cut of cuts) {
    const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Правка", lines: [{ index: 0, minor: cut }] };
    const card = await stand.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewRectify", input)).token });
    amounts.push(card.rectifications.at(-1).amountMinor);
  }
  const quarter = await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
  return { invoice, amounts, rest: (await stand.call("invoices.get", { id: invoice.id })).restMinor,
    vat: quarter.boxes.find((row: any) => row.box === "09").minor };
};

test("аудит K1-14: база 0,03 € и IVA 0,01 €, три исправления по −0,01 € — долг и IVA 0,00 €: квота исправления — разница накопленных квот", async t => {
  const { invoice, amounts, rest, vat } = await cents(t, "3", ["-1", "-1", "-1"]);
  assert.equal(invoice.totalMinor, "4");
  assert.deepEqual([amounts, rest, vat], [["-2", "-1", "-1"], "0", "0"]);
});

test("аудит тех-9: счёт 0,07 € (IVA 0,01 €), два исправления по −0,03 € — долг 0,01 €, не −0,01 €", async t => {
  const { invoice, amounts, rest, vat } = await cents(t, "7", ["-3", "-3"]);
  assert.equal(invoice.totalMinor, "8");
  assert.deepEqual([amounts, rest, vat], [["-3", "-4"], "1", "0"]);
});

test("налоговый аудит, R-серия: R/1 датой 31.12, затем R/2 датой 21.12 невозможны — исправление и аннулирование датируются только сегодняшним днём", async t => {
  const s = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const first = await s.issue("2026-12-01", [{ description: "Работы", minor: "100000", vat: "eu_b2b" }]);
  const second = await s.issue("2026-12-02", [{ description: "Работы", minor: "100000", vat: "eu_b2b" }]);
  const rectify = async (invoice: any, on: string) => {
    const input = { id: invoice.id.slice("manual:".length), on, reason: "Скидка", lines: [{ index: 0, minor: "-1000" }] };
    return s.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await s.call("invoices.previewRectify", input)).token });
  };
  await assert.rejects(rectify(first, "2026-12-31"), { code: "invalid" });
  const card = await rectify(first, "2026-12-21");
  assert.equal(card.rectifications[0].reference, "DEAL/2026/R/1");
  // R numbers and dates in one order: nothing is dated before today, so nothing goes before R/1.
  await assert.rejects(rectify(second, "2026-12-20"), { code: "invalid",
    message: "Дата исправления раньше сегодняшнего дня (21.12.2026): прошедший период задним числом не меняется." });
  await assert.rejects(s.call("invoices.previewVoid", { id: second.id.slice("manual:".length), on: "2026-12-20", reason: "Ошибка" }), { code: "invalid" });
});

test("налоговый аудит 21 и K2: счёт выпускается видом F1; исправление со скидкой — основание ст. 80.Dos, вид R1, способ «по разнице» в записи и в PDF", async t => {
  const s = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await s.issue("2026-12-01", [{ description: "Работы", minor: "10000", vat: "eu_b2b" }]);
  assert.equal(invoice.type, "F1");
  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Скидка после оказания", ground: "price_change",
    lines: [{ index: 0, minor: "-5000" }] };
  const card = await s.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await s.call("invoices.previewRectify", input)).token });
  assert.deepEqual([card.rectifications[0].type, card.rectifications[0].ground], ["R1", "price_change"]);
  const printed = await s.call("invoices.print", { id: card.rectifications[0].id });
  const { text: pages } = await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(printed.contentBase64, "base64"))), { mergePages: true });
  const lines = String(pages).split("\n").map(line => line.trim());
  // A client from the EU: an English document, the requisites in Spanish beside (small slice 2).
  {
    // The lines of the document, each once and in its order.
    const wanted = ["Type / Tipo R1 · by differences / rectificación por diferencias", "Legal ground / Motivo legal art. 80.Dos Ley 37/1992"];
    assert.deepEqual(lines.filter(line => wanted.includes(line)), wanted);
  }
  // Without a ground: the method only; the type waits for the owner's word.
  const second = await s.issue("2026-12-02", [{ description: "Работы", minor: "10000", vat: "eu_b2b" }]);
  const plain = { id: second.id.slice("manual:".length), on: "2026-12-21", reason: "Скидка", lines: [{ index: 0, minor: "-1000" }] };
  const other = await s.call("invoices.rectify", { requestId: randomUUID(), ...plain, confirmation: (await s.call("invoices.previewRectify", plain)).token });
  assert.equal(other.rectifications[0].type, undefined);
});
