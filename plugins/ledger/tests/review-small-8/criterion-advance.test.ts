// Small slice 8, item 3 (review of K2b stage 3, finding 2): art. 7.4 RIRPF at a change of the criterion — the client's
// advance. Invoice A 1 000,00 + 21 % of 01.12.2026 paid on 13.12.2026 with 1 500,00 (advance 290,00); invoice C of
// 15.01.2027, 239,67 + IVA = 290,00, set off by the advance. Cash → devengo: 290,00 is income of 2026 and C's 239,67 of 2027
// again; devengo → cash: neither year counts C. The note says it with the sums; the figures stay. Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Sintética 2, 46002 València" };

async function history(t: Parameters<typeof settlementStand>[0], first: "cash" | "accrual", second: "cash" | "accrual") {
  const stand = await settlementStand(t, [], "2026-12-01T10:00:00Z");
  const { call } = stand;
  await call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: first });
  await call("irpf.saveSettings", { ...defaultSettings(2027), incomeCriterion: second });
  await call("registry.update", spanish);
  const a = await stand.issue("2026-12-01", [{ description: "Работы A", minor: "100000", vat: "domestic" }]);
  await stand.travel("2026-12-13");
  const content = "id,date,amount,currency,description\nw1,2026-12-13,1500.00,EUR,Synthetic client payment\n";
  const preview = await call("accounts.previewImport", { id: stand.account, format: "csv", content });
  await call("accounts.applyImport", { id: stand.account, format: "csv", content, confirmation: preview.token });
  await stand.pay("w1", [{ invoiceId: a.id, minor: a.totalMinor }]);
  await stand.travel("2027-01-15");
  const c = await stand.issue("2027-01-15", [{ description: "Работы C", minor: "23967", vat: "domestic" }]);
  const input = { clientId: "client", contractId: "deal", invoiceId: c.id, minor: c.totalMinor, on: "2027-01-15" };
  await call("settlements.offset", { requestId: randomUUID(), ...input, confirmation: (await call("settlements.previewOffset", input)).token });
  await stand.travel("2027-02-10");
  const result: Record<number, [string, string[]]> = {};
  for (const year of [2026, 2027]) {
    const annual = await call("irpf.annual", { year });
    result[year] = [annual.incomeMinor, annual.notes.filter((note: string) => note.startsWith("При смене критерия"))];
  }
  return { result };
}

test("касса → начисление: аванс 290,00 (2026) и счёт C 239,67 (2027) — заметка «учтён в обоих годах» с суммами; числа прежние", async t => {
  const { result } = await history(t, "cash", "accrual");
  const note = `При смене критерия аванс клиента от 13.12.2026 (290,00 €), зачтённый 15.01.2027 в счёт № DEAL/2027/1 (доход 239,67 €), учтён в обоих годах: `
    + "в 2026 по кассе — при получении, в 2027 по начислению — по счёту — ст. 7.4 RIRPF, вопрос бухгалтеру.";
  // Was: no note in either year.
  assert.deepEqual(result, { 2026: ["129000", [note]], 2027: ["23967", [note]] });
});

test("начисление → касса: доход 239,67 счёта C не учтён ни в одном году — заметка с суммами; числа прежние", async t => {
  const { result } = await history(t, "accrual", "cash");
  const note = `При смене критерия аванс клиента от 13.12.2026 (290,00 €), зачтённый 15.01.2027 в счёт № DEAL/2027/1 (доход 239,67 €), не учтён ни в одном году: `
    + "в 2026 по начислению аванс — не доход, в 2027 по кассе зачёт — не поступление — ст. 7.4 RIRPF, вопрос бухгалтеру.";
  assert.deepEqual(result, { 2026: ["100000", [note]], 2027: ["0", [note]] });
});

test("один критерий в обоих годах — заметки об авансе нет", async t => {
  assert.deepEqual((await history(t, "cash", "cash")).result, { 2026: ["129000", []], 2027: ["0", []] });
});

// Review of small slice 8, finding 2: invoice C of the cash year (20.12.2026) set off by the advance on 15.01.2027, cash
// 2026 → devengo 2027. Devengo 2027 counts only the invoices of 2027, so the advance is counted once (2026): no note.
test("касса 2026 → начисление 2027, счёт C от 20.12.2026 зачтён 15.01.2027: аванс учтён один раз — заметки нет", async t => {
  const stand = await settlementStand(t, [], "2026-12-01T10:00:00Z");
  const { call } = stand;
  await call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "cash" });
  await call("irpf.saveSettings", { ...defaultSettings(2027), incomeCriterion: "accrual" });
  await call("registry.update", spanish);
  const a = await stand.issue("2026-12-01", [{ description: "Работы A", minor: "100000", vat: "domestic" }]);
  await stand.travel("2026-12-13");
  const content = "id,date,amount,currency,description\nw1,2026-12-13,1500.00,EUR,Synthetic client payment\n";
  const preview = await call("accounts.previewImport", { id: stand.account, format: "csv", content });
  await call("accounts.applyImport", { id: stand.account, format: "csv", content, confirmation: preview.token });
  await stand.pay("w1", [{ invoiceId: a.id, minor: a.totalMinor }]);
  await stand.travel("2026-12-20");
  const c = await stand.issue("2026-12-20", [{ description: "Работы C", minor: "23967", vat: "domestic" }]);
  await stand.travel("2027-01-15");
  const input = { clientId: "client", contractId: "deal", invoiceId: c.id, minor: c.totalMinor, on: "2027-01-15" };
  await call("settlements.offset", { requestId: randomUUID(), ...input, confirmation: (await call("settlements.previewOffset", input)).token });
  await stand.travel("2027-02-10");
  const result: Record<number, [string, string[]]> = {};
  for (const year of [2026, 2027]) {
    const annual = await call("irpf.annual", { year });
    result[year] = [annual.incomeMinor, annual.notes.filter((note: string) => note.startsWith("При смене критерия"))];
  }
  // Was: «…учтён в обоих годах: в 2026 по кассе — при получении, в 2027 по начислению — по счёту…» in both years.
  assert.deepEqual(result, { 2026: ["129000", []], 2027: ["0", []] });
});
