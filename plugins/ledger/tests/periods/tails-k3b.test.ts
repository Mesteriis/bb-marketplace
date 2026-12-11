// K3 tails, the K3b small ones: the filed quarter's estimate in the forecast (the tenth reader, and the reviewer's case of
// IV), the note of a 130 in the archive without its sum at a zero estimate, the day of the move's mark in Ledger's time
// zone, no mark for an empty snapshot, the mark on «Периоды» too (a year closed and reopened gets its snapshot at the next
// start). Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../../server.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { moneyText } from "../../src/core/money.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const archive130 = async (s: Stand, code: string, issuedOn: string) => {
  for (const record of [
    { kind: "period", id: `p${code}`, taxpayerId: "biz", year: 2026, code },
    { kind: "document", id: `f${code}`, periodId: `p${code}`, name: `130-${code}.pdf`, contentType: "application/pdf", contentBase64: "YWJj", issuedOn },
    { kind: "declaration", id: `d${code}`, periodId: `p${code}`, model: "130", formVersion: "2026", documentId: `f${code}`, filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
  ]) await s.call("taxArchive.add", record);
};
const dropSnapshot = (s: Stand, id: string) => (s.bb.storage.database() as any).prepare("DELETE FROM ledger_filed_periods WHERE id=?").run(id);
const stripIncome = (s: Stand, id: string) => {
  const db = s.bb.storage.database() as any;
  const { income: _income, incomeReason: _reason, incomeAt: _at, ...before } = JSON.parse(String(db.prepare("SELECT body FROM ledger_filed_periods WHERE id=?").get(id).body));
  db.prepare("UPDATE ledger_filed_periods SET body=? WHERE id=?").run(JSON.stringify(before), id);
};
async function restart(t: Parameters<typeof settlementStand>[0], s: Stand) {
  const started = await s.harness.lifecycle.reload(next => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  await new Promise(resolve => setTimeout(resolve, 300));
  const token = (await (await started.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" })).json() as { token: string }).token;
  return (method: string, input: object = {}) => started.harness.behavior.callRpc(method, { token, ...input }) as Promise<any>;
}

test("прогноз, случай проверяющего: срок «Модель 130 · IV квартал 2026» в феврале 2027 — 1 152,00 из снимка, 1 170,00 без него", async t => {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-11-10", amount: "7744.00" }, { id: "r3", date: "2026-12-20", amount: "121.00" }], "2026-11-05T10:00:00Z");
  const fourth = await s.issue("2026-11-05", [{ description: "Работы", minor: "640000", vat: "domestic" }]);
  await s.pay("r1", [{ invoiceId: fourth.id, minor: "774400" }]);
  await s.travel("2026-12-01");
  const late = await s.issue("2026-12-01", [{ description: "Работы", minor: "10000", vat: "domestic" }]);
  await s.travel("2027-01-15");
  await archive130(s, "4T", "2027-01-15");
  await s.pay("r3", [{ invoiceId: late.id, minor: "12100" }]);
  await s.travel("2027-02-15");
  const due = async () => (await s.call("forecast.view", {})).ES.base.rows.find((row: any) => row.month === "2027-02").sources.taxes
    .filter((row: any) => row.label === "Модель 130 · IV квартал 2026").map((row: any) => row.minor);
  // 20 % × 90 % (10 % of difficult expenses in IV 2026) × 6 400,00 = 1 152,00; with the late 100,00 — × 6 500,00 = 1 170,00.
  assert.deepEqual(await due(), ["115200"]);
  dropSnapshot(s, "130:2026:4");
  assert.deepEqual(await due(), ["117000"]);
});

test("десятый читатель past.m130: оценка поданного III без суммы — база прогноза будущих 130: 1 216,00 из снимка, 1 235,00 без", async t => {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-08-10", amount: "7744.00" }, { id: "r3", date: "2026-09-25", amount: "121.00" }], "2026-08-05T10:00:00Z");
  const third = await s.issue("2026-08-05", [{ description: "Работы", minor: "640000", vat: "domestic" }]);
  await s.pay("r1", [{ invoiceId: third.id, minor: "774400" }]);
  await s.travel("2026-09-02");
  const late = await s.issue("2026-09-01", [{ description: "Работы", minor: "10000", vat: "domestic" }]);
  await s.travel("2026-10-15");
  await archive130(s, "3T", "2026-10-15");
  await s.pay("r3", [{ invoiceId: late.id, minor: "12100" }]);
  await s.travel("2026-11-15");
  const average = async () => (await s.call("forecast.view", {})).ES.base.rows.flatMap((row: any) => row.sources.taxes)
    .filter((row: any) => row.label === "Модель 130 · I квартал 2027 — оценка по прошлым кварталам, ждёт бухгалтера").map((row: any) => row.minor);
  // III is the only past quarter with a sum: 20 % × 95 % × 6 400,00 = 1 216,00; with the late 100,00 — 1 235,00.
  assert.deepEqual(await average(), ["121600"]);
  dropSnapshot(s, "130:2026:3");
  assert.deepEqual(await average(), ["123500"]);
});

test("130 в архиве без суммы при нулевой оценке: заметка аванса называет декларацию, не «Ещё не подан»", async t => {
  const s = await settlementStand(t, [], "2026-10-15T10:00:00Z");
  await archive130(s, "3T", "2026-10-15");
  await s.travel("2026-11-15");
  const annual = await s.call("irpf.annual", { year: 2026 });
  assert.deepEqual(annual.advances.find((row: any) => row.quarter === 3).note,
    "Декларация 130 в архиве AEAT, сумма подачи не внесена: оценка 0,00 € — вычитать нечего; внесите платёж или результат подачи.");
});

test("пометка о снимке при переносе: день — по поясу Ledger (08.12 23:30 UTC — уже 09.12); у пустого снимка пометки нет; «Периоды» говорят то же", async t => {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-08-10", amount: "7744.00" }], "2026-08-05T10:00:00Z");
  const third = await s.issue("2026-08-05", [{ description: "Работы", minor: "640000", vat: "domestic" }]);
  await s.pay("r1", [{ invoiceId: third.id, minor: "774400" }]);
  await s.travel("2026-10-15");
  await archive130(s, "3T", "2026-10-15");
  await s.travel("2026-11-20");
  await archive130(s, "2T", "2026-11-20");
  // Both filed before K3b: III with its income, II with none (an empty snapshot).
  stripIncome(s, "130:2026:3");
  stripIncome(s, "130:2026:2");
  t.mock.timers.setTime(Date.parse("2026-12-08T23:30:00Z"));
  const call = await restart(t, s);
  const text = "Доход 130 за III квартал зафиксирован при обновлении Ledger 09.12.2026 по данным на ту дату, а не на дату подачи — сверьте с поданной формой.";
  assert.deepEqual((await call("cashflow.view")).taxTarget.notes.filter((note: string) => note.includes("зафиксирован при обновлении")), [text]);
  const view = await call("periods.view");
  const marks = view.years.find((row: any) => row.year === 2026).quarters.flatMap((row: any) => row.changed.map((item: any) => [row.quarter, item.text]))
    .filter(([, item]: [number, string]) => item.includes("зафиксирован при обновлении"));
  assert.deepEqual(marks, [[3, "Доход 130 за III квартал 2026 зафиксирован при обновлении Ledger 09.12.2026 по данным на ту дату, а не на дату подачи — сверьте с поданной формой."]]);
});

test("общий формат денег: знаки по валюте, знак валюты; строки «Не проведено в книгах» им пишут", () => {
  assert.equal(moneyText("121000", "EUR"), "1 210,00 €");
  assert.equal(moneyText("-500", "EUR"), "−5,00 €");
  assert.equal(moneyText("123456", "RUB"), "1 234,56 ₽");
  assert.equal(moneyText("1999", "USD"), "19,99 $");
  assert.equal(moneyText("1234", "JPY"), "1 234 JPY");
  assert.equal(moneyText("100000", "CHF"), "1 000,00 CHF");
});
