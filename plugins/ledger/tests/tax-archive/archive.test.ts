import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerTaxArchiveRoutes } from "../../src/adapters/bb/tax-archive/routes.ts";

const period = { kind: "period", id: "oct", taxpayerId: "taxpayer", year: 2026, code: "10" };
const document = {
  kind: "document", id: "declaration-file", periodId: "oct", name: "original.pdf",
  contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-11-02",
};
const declaration = {
  kind: "declaration", id: "individual", periodId: "oct", model: "322", formVersion: "2026.1",
  documentId: "declaration-file", filingYear: 2026, filingDueOn: "2026-11-30", directDebitDueOn: "2026-11-25",
  deadlineSource: "Календарь AEAT для примера",
};
const exported = {
  kind: "package", id: "first", periodId: "oct", declarationId: "individual", exportedAt: "2026-11-03T10:00:00Z",
  name: "322.txt", contentType: "text/plain", contentBase64: "YWJj",
};
const receipt = {
  kind: "submission", id: "filed", periodId: "oct", declarationId: "individual", packageId: "first",
  submittedAt: "2026-11-05T10:00:00Z", channel: "AEAT Sede", reference: "receipt-01", documentId: "receipt-file",
};

function setup(t: TestContext) {
  // The clock is fixed after every period these tests load (the latest — 2026 and its fourth quarter; tails of K3, move 1):
  // a declaration for a period not ended is refused (K3d-6b), and the tests used to run on the real clock.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-01T10:00:00Z") });
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  const register = (host: typeof bb) => registerTaxArchiveRoutes(host, ({ experimental_caller: caller }) =>
    caller.kind === "client" ? { id: "owner", role: "owner" } : null);
  register(bb);
  let host = harness;
  t.after(() => host.lifecycle.dispose());
  return {
    add: (input: unknown) => host.behavior.callRpc("taxArchive.add", input),
    call: (method: string, input: unknown, asPlugin = false) => host.behavior.callRpc(`taxArchive.${method}`, input,
      asPlugin ? { experimental_caller: { kind: "plugin", pluginId: "other" } } : undefined),
    reload: async () => { host = (await harness.lifecycle.reload(register)).harness; },
    database: bb.storage.database(),
  };
}

test("подтверждение сохраняет связь с точной версией пакета после повторного экспорта", async t => {
  const { add, call, reload } = setup(t);
  await add(period);
  await add(document);
  await add(declaration);
  const { contentBase64, ...metadata } = exported;
  const first = {
    ...metadata, version: 1, bytes: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  };
  assert.deepEqual(await add(exported), first);
  assert.deepEqual(await add(exported), first);
  await assert.rejects(add({ ...exported, contentBase64: "ZGVm" }), { code: "conflict" });
  await add({ ...document, id: "receipt-file" });
  await assert.rejects(add({ ...receipt, submittedAt: "2026-11-02T10:00:00Z" }), { code: "invalid" });
  await add(receipt);
  assert.deepEqual(await add(receipt), receipt);
  const second = await add({ ...exported, id: "second", exportedAt: "2026-11-06T10:00:00Z", contentBase64: "ZGVm" });
  assert.equal((second as { version: number }).version, 2);
  await reload();
  assert.deepEqual(await call("get", { id: "filed" }), receipt);
  assert.deepEqual(await call("file", { id: "first" }), { contentBase64: "YWJj" });
  assert.deepEqual(await call("packagePayload", { id: "first" }), {
    schemaVersion: 1, period, declaration, package: first, contentBase64,
  });
  assert.deepEqual(await call("file", { id: "second" }), { contentBase64: "ZGVm" });
  const page = await call("list", { periodId: "oct", kind: "package", limit: 1 }) as { items: unknown[]; next: number };
  assert.deepEqual(page.items, [first]);
  assert.deepEqual(await call("list", { periodId: "oct", kind: "package", after: page.next }), { items: [second], next: null });
});

test("формы 322 и 353 хранятся за календарный месяц, с раздельными сроками и версиями форм", async t => {
  const { add, call } = setup(t);
  await add(period);
  await add({ ...period, id: "q4", code: "4T" });
  await add(document);
  await add({ ...document, id: "q4-file", periodId: "q4" });
  for (const model of ["322", "353"]) {
    await assert.rejects(add({ ...declaration, model, periodId: "q4", documentId: "q4-file" }), { code: "invalid" });
  }
  await assert.rejects(add({ ...declaration, directDebitDueOn: "2026-12-01" }), { code: "invalid_input" });
  await add(declaration);
  const summary = { ...declaration, id: "group", model: "353", formVersion: "2026.2" };
  assert.deepEqual(await add(summary), summary);
  await add(exported);
  await add({ ...document, id: "receipt-file" });
  await assert.rejects(add({ ...receipt, declarationId: "group" }), { code: "invalid" });
  await assert.rejects(add({ ...receipt, periodId: "q4" }), { code: "invalid" });
  assert.equal(await call("get", { id: "filed" }), null);
});

test("архив связывает оплату, требование и ответ с периодом и хранит оригиналы приватно", async t => {
  const { add, call } = setup(t);
  await add(period);
  await add(document);
  await add(declaration);
  const payment = {
    kind: "payment", id: "paid", periodId: "oct", declarationId: "individual", documentId: "declaration-file",
    paidOn: "2026-11-15", minor: "9007199254740993", reference: "NRC-01",
  };
  // 0 is a negativa (negative or zero result): accepted; below zero and leading zeros are not.
  await assert.rejects(add({ ...payment, minor: "00" }), { code: "invalid_input" });
  await assert.rejects(add({ ...payment, minor: "-1" }), { code: "invalid_input" });
  assert.deepEqual(await add(payment), payment);
  const request = {
    kind: "request", id: "notice", periodId: "oct", documentId: "declaration-file",
    receivedOn: "2026-12-01", dueOn: "2026-12-15", reference: "REQ-01",
  };
  assert.deepEqual(await add(request), request);
  const answer = {
    kind: "answer", id: "answer", periodId: "oct", requestId: "notice", documentId: "declaration-file",
    sentOn: "2026-12-17", reference: "RESP-01",
  };
  await assert.rejects(add({ ...answer, sentOn: "2026-11-30" }), { code: "invalid" });
  assert.deepEqual(await add(answer), answer);
  assert.deepEqual(await call("list", { periodId: "oct", kind: "request" }), { items: [request], next: null });
  await assert.rejects(call("get", { id: "notice" }, true), { code: "forbidden" });
  await assert.rejects(call("file", { id: "declaration-file" }, true), { code: "forbidden" });
  await assert.rejects(call("add", period, true), { code: "forbidden" });
  await assert.rejects(add({ ...period, id: "duplicate" }), { code: "conflict" });
  await assert.rejects(add({ ...document, id: "bad", contentBase64: "YR==" }), { code: "invalid_input" });
  assert.equal(await call("get", { id: "bad" }), null);
});

test("историческая подача сохраняется без пакета с отдельным годом кампании", async t => {
  const { add, call } = setup(t);
  await add({ ...period, code: "12" });
  await add({ ...document, id: "receipt-file", issuedOn: "2027-01-30" });
  await add({ ...document, issuedOn: "2027-01-26" });
  const historical = { ...declaration, filingYear: 2027, filingDueOn: "2027-01-30", directDebitDueOn: null };
  assert.deepEqual(await add(historical), historical);
  const external = { ...receipt, packageId: null, submittedAt: "2027-01-30T10:00:00Z" };
  assert.deepEqual(await add(external), external);
  assert.deepEqual(await call("list", { periodId: "oct", kind: "package" }), { items: [], next: null });
});

test("повреждённые байты пакета нельзя получить или подтвердить повтором записи", async t => {
  const { add, call, database } = setup(t);
  await add(period);
  await add(document);
  await add(declaration);
  await add(exported);
  database.prepare("UPDATE ledger_tax_archive SET content=X'646566' WHERE id='first'").run();
  await assert.rejects(call("file", { id: "first" }));
  await assert.rejects(call("packagePayload", { id: "first" }));
  await assert.rejects(add(exported));
});

test("Modelo 390 отклоняет октябрь и квартал, а годовую декларацию сохраняет", async t => {
  const { add, call, reload } = setup(t);
  for (const [id, code] of [["oct", "10"], ["q4", "4T"], ["annual", "0A"]]) {
    await add({ ...period, id, code });
    await add({ ...document, id: `file-${id}`, periodId: id });
  }

  const summary = {
    ...declaration, id: "summary-390", model: "390", periodId: "annual", documentId: "file-annual",
    filingYear: 2027, filingDueOn: "2027-01-30", directDebitDueOn: null,
  };
  for (const periodId of ["oct", "q4"]) {
    await assert.rejects(add({ ...summary, periodId, documentId: `file-${periodId}` }), { code: "invalid" });
    assert.equal(await call("get", { id: summary.id }), null);
    assert.deepEqual(await call("list", { periodId, kind: "declaration" }), { items: [], next: null });
  }
  assert.deepEqual(await add(summary), summary);
  await reload();
  assert.deepEqual(await call("get", { id: summary.id }), summary);
});

test("допустимые периоды форм включают переход 349, исторический 349 и специальные коды 309", async t => {
  const { add } = setup(t);
  const cases = [
    { model: "100", accepted: ["0A"], rejected: ["10", "4T"] },
    { model: "130", accepted: ["4T"], rejected: ["10", "0A"] },
    { model: "131", accepted: ["4T"], rejected: ["10", "0A"] },
    { model: "303", accepted: ["10", "4T"], rejected: ["0A", "10-11"] },
    { model: "309", accepted: ["4T", "0A"], rejected: ["10", "10-11"] },
    { model: "322", accepted: ["10"], rejected: ["4T", "0A", "10-11"] },
    { model: "349", accepted: ["10", "4T", "10-11"], rejected: ["0A"] },
    { model: "349", year: 2019, accepted: ["0A"], rejected: [] },
    { model: "349", year: 2020, accepted: ["4T"], rejected: ["0A"] },
    { model: "353", accepted: ["10"], rejected: ["4T", "0A", "10-11"] },
    { model: "369", accepted: ["10", "4T"], rejected: ["0A", "10-11"] },
    { model: "036", accepted: ["10"], rejected: [] },
    { model: "999", accepted: ["0A"], rejected: [] },
  ];

  for (const { model, year = 2026, accepted, rejected } of cases) {
    for (const code of [...accepted, ...rejected]) {
      const periodId = `p-${year}-${code}`;
      const documentId = `file-${periodId}`;
      await add({ ...period, id: periodId, year, code });
      await add({ ...document, id: documentId, periodId, issuedOn: null });
      const entry = {
        ...declaration, id: `d-${model}-${periodId}`, periodId, documentId, model,
        filingYear: year, filingDueOn: null, directDebitDueOn: null, deadlineSource: null,
      };
      if (accepted.includes(code)) assert.deepEqual(await add(entry), entry);
      else await assert.rejects(add(entry), { code: "invalid" }, `Modelo ${model} / ${year} / ${code}`);
    }
  }
});

test("ранее сохранённая месячная 390 остаётся читаемой с оригиналом и пакетом", async t => {
  const { add, call, reload, database } = setup(t);
  await add(period);
  await add(document);
  await add(declaration);
  await add(exported);
  // Simulate an existing row written before period validation covered Modelo 390.
  database.prepare("UPDATE ledger_tax_archive SET body=json_set(body, '$.model', '390') WHERE id=?")
    .run(declaration.id);
  const existing = { ...declaration, model: "390" };
  await reload();
  assert.deepEqual(await call("get", { id: declaration.id }), existing);
  assert.deepEqual(await call("list", { periodId: "oct", kind: "declaration" }), { items: [existing], next: null });
  assert.deepEqual(await call("file", { id: declaration.documentId }), { contentBase64: "YWJj" });
  assert.deepEqual(await call("file", { id: exported.id }), { contentBase64: "YWJj" });
  assert.deepEqual(await add(existing), existing);
});
