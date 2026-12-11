// Small slice 2, item 1: the owner's decision of 06.12.2026 — income from Russia is not shown in the Spanish calculations.
// The switch stays and stays off by default; the texts say the decision instead of «ждёт юристов / уточняется с бухгалтером»; a year
// with the switch on is never turned off silently — it says it contradicts the decision.
import assert from "node:assert/strict";
import { test } from "node:test";
import { annualAssumptions } from "../../src/core/irpf/annual.ts";
import { setup } from "../server/fixture.ts";

const decision = "По решению владельца от 06.12.2026 доход из России в испанских расчётах не учитывается.";
const warning = "Включён учёт дохода из России за 2026 — противоречит решению от 06.12.2026. Решение за владельцем: выключить — во вкладке «Россия и резидентство».";

test("допущения модели 100: решение владельца вместо «ждёт юристов» и справочных итогов", () => {
  assert.ok(annualAssumptions.includes(decision));
  assert.equal(annualAssumptions.some(text => /юрист|ст\. 80|Указ № 585/u.test(text)), false);
});

async function stand(t: any, on: boolean) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-06T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  await call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", review: "needs_review",
    foreign: { incomeMinor: "3600000", taxMinor: "468000", source: "Учебные суммы" } });
  if (on) await call("irpf.saveResidence", { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: null },
    source: "Решение стенда", review: "needs_review", includeForeign: true, foreignCredit: "art80" });
  return call;
}

test("переключатель выключен (по умолчанию): цель 130 называет решение, предупреждения нет", async t => {
  const call = await stand(t, false);
  const notes: string[] = (await call("cashflow.view")).taxTarget.notes;
  assert.ok(notes.includes("Годовая декларация 2026: по решению владельца от 06.12.2026 доход из России в испанских расчётах не учитывается."));
  assert.equal(notes.some(note => note.includes("уточняется с бухгалтером")), false);
  const annual = await call("irpf.annual", { year: 2026 });
  assert.equal(annual.foreign.included, false);
  assert.equal(annual.notes.includes(warning), false);
});

test("переключатель включён у 2026: ничего не выключено, итог прежний, предупреждение о противоречии решению", async t => {
  const call = await stand(t, true);
  const annual = await call("irpf.annual", { year: 2026 });
  assert.equal(annual.foreign.included, true);
  assert.ok(annual.notes.includes(warning));
  assert.equal(annual.lines.some((line: any) => /юрист|Указ|договор/u.test(line.note ?? "")), false);
  assert.equal((await call("irpf.residence")).rows.find((row: any) => row.year === 2026).includeForeign, true);
});
