// FX income, slice 3: the advance a receipt in EUR left in USD (an overpayment) is income of its day by cash in the bank's
// euros — the note beside 130 / 100 says it is counted, no more «не в EUR в расчёт не входят». Literals; synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { fxStand } from "./fixture.ts";

test("Переплата 100,00 USD платежом в EUR: заметка у 130/100 — учтена в EUR по поступлению", async t => {
  const stand = await fxStand(t, [{ id: "r1", date: "2026-11-20", amount: "3407.33" }], "2026-11-25T10:00:00Z");
  await stand.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "cash" });
  const invoice = await stand.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }], "2026-10");
  const input = { operation: { account: stand.account, id: "r1" }, ...stand.scope, feeMinor: "0", coveredMinor: "370000",
    allocations: [{ invoiceId: invoice.id, minor: "360000" }] };
  const { token } = await stand.call("settlements.previewPayment", input);
  await stand.call("settlements.applyPayment", { requestId: randomUUID(), ...input, confirmation: token });
  const notes: string[] = (await stand.call("irpf.annual", { year: 2026 })).notes;
  assert.deepEqual(notes.filter(note => note.includes("не распределёнными")), [
    "На сегодня по договору devco остаются не распределёнными по счетам 100,00 USD клиента: в доходе 130/100 она учтена в EUR по поступлению. Аванс это или возврат клиенту — вопрос бухгалтеру."]);
  assert.equal((await stand.call("irpf.annual", { year: 2026 })).incomeMinor, "340733");
});
