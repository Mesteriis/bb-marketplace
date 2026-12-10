import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerTaxArchiveRoutes } from "../../src/adapters/bb/tax-archive/routes.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";
import type { z } from "zod";
import { registerTaxPlanningRoutes, taxPlanningRpcContract } from "../../src/adapters/bb/tax-planning/routes.ts";

const profile = {
  id: "general", taxpayerId: "autoname", startsOn: "2026-01-01", endsBefore: null,
  regime: { territory: "common", rule: "vat-general", cadence: "quarterly" },
  verification: { checkedOn: "2026-01-05", gestor: "Gestoría de prueba", reference: "036 de prueba" },
};
const selection = { taxpayerId: "autoname", profileId: "general", on: "2026-09-30" };
const entries = [
  { side: "output", recognizedOn: "2026-07-14", vatMinor: "21000" },
  { side: "deductible", recognizedOn: "2026-09-28", vatMinor: "4200" },
] as const;

type Contract = typeof taxPlanningRpcContract;
type Method = keyof Contract extends `taxPlanning.${infer Name}` ? Name : never;
type Output<M extends Method> = z.output<Contract[`taxPlanning.${M}`]["output"]>;

function setup(t: TestContext, complete = true, today = "2026-10-12") {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  const register = (host: typeof bb) => {
    registerTaxArchiveRoutes(host, ({ experimental_caller }) =>
      experimental_caller.kind === "client" ? { id: "owner", role: "owner" } : null);
    const storage = host.storage.database();
    const bank = createReconciliation({
      exec: sql => storage.exec(sql),
      prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
    });
    registerTaxPlanningRoutes(host, {
      resolveActor: ({ experimental_caller }) => experimental_caller.kind === "client"
        ? { id: "owner", role: "owner" } : null,
      financials: { read: () => ({
        source: "Книги Autoname по сценарию теста",
        data: complete ? {
          entries, incomeMinor: "100000", expensesMinor: "20000",
          withholdingYtdMinor: "0", previousNetIncomeMinor: "1300000", priorAdvanceBeforeReductionMinor: "0",
          previousTurnoverMinor: "8500000", reference: { kind: "previous-filings", balanceMinor: "40000" },
        } : {},
        gaps: complete ? [] : ["Покупки ещё не классифицированы"],
      }) },
      bank,
      today: () => today,
    });
    return bank;
  };
  const bank = register(bb);
  let current = harness;
  t.after(() => current.lifecycle.dispose());
  return {
    bank,
    archive: (input: unknown) => current.behavior.callRpc("taxArchive.add", input),
    async call<M extends Method>(method: M, input: unknown, asPlugin = false): Promise<Output<M>> {
      const key = `taxPlanning.${method}` as const;
      const response = await current.behavior.callRpc(key, input,
        asPlugin ? { experimental_caller: { kind: "plugin", pluginId: "other" } } : undefined);
      return taxPlanningRpcContract[key].output.parse(response) as Output<M>;
    },
    reload: async () => { current = (await harness.lifecycle.reload(host => { register(host); })).harness; },
  };
}

test("Gestoría подтверждает профиль, прогноз сохраняет 16800 центов и сроки AEAT после перезапуска", async t => {
  const { call, reload } = setup(t);
  await assert.rejects(call("saveProfile", profile, true), { code: "forbidden" });
  await call("saveProfile", { ...profile, verification: null });
  assert.equal((await call("preview", selection)).result.estimate, null);
  await call("saveProfile", profile);
  await assert.rejects(call("saveProfile", { ...profile, id: "overlap" }), { code: "conflict" });
  const saved = await call("saveForecast", { ...selection, id: "q3" });
  assert.equal(saved.reserveMinor, "16800");
  assert.equal(saved.result.rule.reviewSha, "655c84e35708b393b53fb8809a0d97e61c45312c");
  assert.equal(saved.checkedOn, "2026-12-01");
  assert.deepEqual(saved.result.deadline, {
    status: "published", filingYear: 2026, event: "filing",
    opensOn: "2026-10-01", dueOn: "2026-10-20", debitBy: "2026-10-15",
  });
  await reload();
  assert.deepEqual(await call("getForecast", { id: "q3" }), saved);
  const notices = await call("notifications", { taxpayerId: "autoname" });
  assert.deepEqual(notices.map(({ dueOn }: { dueOn: string }) => dueOn), ["2026-10-15", "2026-10-20"]);
  await call("acknowledge", { taxpayerId: "autoname", id: notices[0].id });
  assert.deepEqual((await call("notifications", { taxpayerId: "autoname" })).map((notice: { dueOn: string }) => notice.dueOn),
    ["2026-10-20"]);
});

test("сценарий добавляет расход, корректировка хранится отдельно от расчёта, срок 2027 предварительный", async t => {
  const { call } = setup(t);
  await call("saveProfile", profile);
  await call("saveScenario", {
    id: "equipment", taxpayerId: "autoname", reason: "Покупка оборудования",
    vatEntries: [{ side: "deductible", recognizedOn: "2026-09-30", vatMinor: "2100" }],
  });
  const scenario = await call("saveForecast", {
    ...selection, id: "scenario", scenarioId: "equipment", correction: { amountMinor: "14000", reason: "Решение gestoría" },
  });
  assert.equal(scenario.result.estimate?.amountMinor, "14700");
  assert.equal(scenario.reserveMinor, "14000");
  assert.equal(scenario.correction?.reason, "Решение gestoría");
  assert.deepEqual(await call("calendar", { taxpayerId: "autoname" }), []);
  const q4 = await call("saveForecast", { ...selection, on: "2026-12-31", id: "q4" });
  assert.equal(q4.result.deadline?.status, "statutory");
  assert.equal(q4.result.deadline?.dueOn, "2027-02-01");
});

test("пробелы в данных и неподдержанные группы не дают нулевой прогноз", async t => {
  const { call } = setup(t, false);
  await call("saveProfile", profile);
  const absent = await call("saveForecast", { ...selection, id: "missing" });
  assert.equal(absent.reserveMinor, null);
  assert.deepEqual(absent.dataGaps, ["Покупки ещё не классифицированы"]);
  await call("saveProfile", {
    ...profile, taxpayerId: "group", id: "group", regime: { territory: "common", rule: "vat-group", groupRole: "parent" },
  });
  const group = await call("saveForecast", { taxpayerId: "group", profileId: "group", on: "2026-10-01", id: "oct" });
  assert.deepEqual(group.result.forms, ["322", "353"]);
  assert.equal(group.result.applicability, "unsupported");
  assert.equal(group.reserveMinor, null);
});

test("годовые авансы IVA имеют отдельные даты списания и общий налоговый период", async t => {
  // The clock on the day of the April payment (it ran on the real clock; tails of K3, move 1).
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-04-20T10:00:00Z") });
  const { call, archive } = setup(t);
  await call("saveProfile", {
    ...profile, startsOn: "2027-01-01", regime: { territory: "common", rule: "vat-annual" },
  });
  for (const [id, on, dueOn] of [
    ["april", "2027-04-03", "2027-04-20"], ["july", "2027-07-04", "2027-07-20"],
  ]) {
    const advance = await call("saveForecast", { ...selection, id, on, component: "advance" });
    assert.equal(advance.result.estimate?.amountMinor, "10000");
    assert.deepEqual(advance.result.period, { year: 2027, from: "2027-01-01", through: "2027-12-31" });
    assert.equal(advance.result.deadline?.dueOn, dueOn);
  }
  assert.equal((await call("calendar", { taxpayerId: "autoname" })).length, 2);
  assert.equal((await call("compare", { id: "april" })).paidMinor, null);
  await archive({ kind: "period", id: "annual", taxpayerId: "autoname", year: 2027, code: "0A" });
  await archive({
    kind: "document", id: "receipt", periodId: "annual", name: "test.pdf", contentType: "application/pdf",
    contentBase64: "YWJj", issuedOn: "2027-04-20",
  });
  // Fictional form number exercises the archive contract without asserting a future AEAT form.
  await archive({
    kind: "declaration", id: "annual-form", periodId: "annual", model: "999", formVersion: "fixture",
    documentId: "receipt", filingYear: 2027, filingDueOn: null, directDebitDueOn: null, deadlineSource: null,
  });
  await archive({
    kind: "payment", id: "annual-payment", periodId: "annual", declarationId: "annual-form",
    documentId: "receipt", paidOn: "2027-04-20", minor: "9000", reference: "prueba",
  });
  const link = { id: "april", paymentId: "annual-payment", reason: "Квитанция относится к апрельскому авансу" };
  assert.equal(await call("linkAnnualPayment", link), true);
  assert.equal(await call("linkAnnualPayment", link), true);
  await assert.rejects(call("linkAnnualPayment", { ...link, id: "july" }), { code: "conflict" });
  assert.equal((await call("compare", { id: "april" })).differenceMinor, "-1000");
  assert.equal((await call("compare", { id: "july" })).paidMinor, null);
});

test("сверка считает только документы соответствующей формы и подтверждает банковское списание", async t => {
  const { call, archive, bank } = setup(t);
  await call("saveProfile", profile);
  await call("saveForecast", { ...selection, id: "q3" });
  assert.equal((await call("compare", { id: "q3", model: "303" })).paidMinor, null);
  const period = { kind: "period", id: "p", taxpayerId: "autoname", year: 2026, code: "3T" };
  const document = {
    kind: "document", id: "file", periodId: "p", name: "test.pdf", contentType: "application/pdf",
    contentBase64: "YWJj", issuedOn: "2026-10-15",
  };
  await archive(period);
  await archive(document);
  await archive({
    kind: "declaration", id: "declaration", periodId: "p", model: "303", formVersion: "2026",
    documentId: "file", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null,
  });
  await archive({
    kind: "payment", id: "payment", periodId: "p", declarationId: "declaration", documentId: "file",
    paidOn: "2026-10-15", minor: "15000", reference: "Recibo",
  });
  const csv = "id,date,amount,currency,description\nb1,2026-10-15,-150.00,EUR,AEAT\nb2,2026-10-15,-151.00,EUR,AEAT";
  bank.applyImport("bank", csv, bank.previewImport("bank", csv).token);
  const link = { paymentId: "payment", account: "bank", operationId: "b1", reason: "Оплата AEAT по выписке" };
  await assert.rejects(call("matchPayment", { ...link, operationId: "b2" }), { code: "invalid" });
  await call("matchPayment", link);
  const actual = await call("compare", { id: "q3", model: "303" });
  assert.equal(actual.paidMinor, "15000");
  assert.equal(actual.differenceMinor, "-1800");
  assert.equal(actual.payments[0]?.bank?.operationId, "b1");
  const corrected = await call("saveForecast", {
    ...selection, id: "q3-corrected", correction: { amountMinor: "14000", reason: "Решение gestoría" },
  });
  assert.equal(corrected.reserveMinor, "14000");
  const compared = await call("compare", { id: "q3-corrected", model: "303" });
  assert.equal(compared.estimateMinor, "16800");
  assert.equal(compared.paidMinor, "15000");
  assert.equal(compared.differenceMinor, "-1800");
});

test("смена профиля убирает устаревшие сроки, сохраняя исходные версии", async t => {
  const { call } = setup(t);
  await call("saveProfile", profile);
  const old = await call("saveForecast", { ...selection, id: "old" });
  await call("closeProfile", { taxpayerId: "autoname", id: "general", endsBefore: "2026-07-01", reason: "Смена режима" });
  await call("saveProfile", {
    ...profile, id: "monthly", startsOn: "2026-07-01",
    regime: { territory: "common", rule: "vat-general", cadence: "monthly" },
  });
  await assert.rejects(call("preview", selection), { code: "invalid" });
  assert.deepEqual(await call("calendar", { taxpayerId: "autoname" }), []);
  assert.deepEqual(await call("getForecast", { id: "old" }), old);
  assert.deepEqual((await call("forecasts", { taxpayerId: "autoname" })).items, [old]);
});

test("IRPF сопоставляет базовый результат с отдельным сценарием доходов и расходов", async t => {
  const { call } = setup(t);
  await call("saveProfile", {
    ...profile, id: "direct", regime: { territory: "common", rule: "irpf-direct", method: "normal", activity: "business" },
  });
  const irpf = { ...selection, profileId: "direct", on: "2026-03-31" };
  assert.equal((await call("preview", irpf)).reserveMinor, "16000");
  await call("saveScenario", {
    id: "orders", taxpayerId: "autoname", reason: "Новые заказы и подряд", incomeDeltaMinor: "25000", expenseDeltaMinor: "10000",
  });
  assert.equal((await call("preview", { ...irpf, scenarioId: "orders" })).reserveMinor, "19000");
  assert.deepEqual((await call("scenarios", { taxpayerId: "autoname" })).map((item: { id: string }) => item.id), ["orders"]);
});
