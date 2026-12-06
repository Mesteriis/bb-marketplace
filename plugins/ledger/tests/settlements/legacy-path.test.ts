import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "./fixture.ts";

const invoice = { archive: "test-archive", year: 2026, number: 3 };
const invoiceId = "imported:test-archive:2026:3";

/** MacTower № 3 of 10.2026, 700,00 €, on the contract; two receipts of 700,00 €. */
async function stand(t: TestContext, receipts = [{ id: "r1", date: "2026-11-10", amount: "700.00" }, { id: "r2", date: "2026-11-20", amount: "700.00" }]) {
  const s = await settlementStand(t, receipts, "2026-12-05T10:00:00Z");
  await s.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: "test-archive" });
  (s.bb.storage.database() as unknown as ImportDatabase).exec(`INSERT INTO imported_invoices VALUES
    ('test-archive', 2026, 3, '2026-10', 'EUR', '70000', X'7B7D', '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a', X'25504446', 'x')`);
  // A write of K1 posts what is there: the carried-over invoice.
  await s.startSeries();
  await s.issue("2026-12-01", [{ description: "Отдельная работа", minor: "100" }]);
  const scope = { clientId: "client", contractId: "deal" };
  const legacy = async (id: string, feeMinor = "0") => {
    const proposal = { ...scope, operation: { account: s.account, id }, invoice, feeMinor };
    const { token } = await s.call("bank.propose", proposal);
    return s.call("bank.confirm", { ...proposal, confirmation: token, reason: null });
  };
  const balance = async () => (await s.call("bank.balance", { ...scope, ...invoice })).remainingMinor;
  const rest = async () => (await s.call("invoices.get", { id: invoiceId })).restMinor;
  return { ...s, legacy, balance, rest, scope };
}

test("новый платёж закрыл счёт → прежняя сверка видит остаток 0 и второе поступление как оплату этого счёта не берёт", async t => {
  const { call, pay, legacy, balance, rest, account } = await stand(t);
  await pay("r1", [{ invoiceId, minor: "70000" }]);
  assert.deepEqual([await balance(), await rest()], ["0", "0"]);
  await assert.rejects(legacy("r2"), { message: "Счёт уже оплачен: свяжите поступление через распределение — оно станет авансом клиента." });
  // Through the distribution the second receipt becomes the client's advance.
  await (async () => {
    const input = { operation: { account, id: "r2" }, clientId: "client", contractId: "deal", feeMinor: "0", allocations: [] };
    const { token } = await call("settlements.previewPayment", input);
    await call("settlements.applyPayment", { requestId: randomUUID(), ...input, confirmation: token });
  })();
  assert.deepEqual((await call("settlements.balances")).map((row: any) => [row.minor, row.advanceMinor]), [["-69900", "70000"]]);
  assert.deepEqual((await call("settlements.check")).negative, []);
});

test("обратный порядок: прежняя сверка закрыла счёт → новый путь его не предлагает, поступление — аванс", async t => {
  const { call, legacy, balance, rest, account } = await stand(t);
  const receipt = await legacy("r1");
  assert.deepEqual([receipt.balance.remainingMinor, await balance(), await rest()], ["0", "0", "0"]);
  assert.deepEqual((await call("settlements.openInvoices", { clientId: "client", contractId: "deal" })).map((row: any) => row.invoiceId),
    ["manual:" + (await call("invoices.list", { contractId: "deal" })).find((row: any) => row.source === "manual").id.slice(7)]);
  await assert.rejects(call("settlements.previewPayment", { operation: { account, id: "r2" }, clientId: "client", contractId: "deal",
    feeMinor: "0", allocations: [{ invoiceId, minor: "100" }] }), { code: "invalid" });
  assert.equal((await call("settlements.check")).ok, true);
});

test("оба пути вперемешку: 300,00 новым, 700,00 прежним → счёт берёт 400,00, 300,00 — аванс; отвязка прежней связи — сторно", async t => {
  const { call, pay, legacy, balance, rest, account } = await stand(t, [{ id: "r1", date: "2026-11-10", amount: "300.00" },
    { id: "r2", date: "2026-11-20", amount: "700.00" }]);
  await pay("r1", [{ invoiceId, minor: "30000" }]);
  assert.equal(await balance(), "40000");
  const receipt = await legacy("r2");
  assert.deepEqual([receipt.balance.remainingMinor, receipt.balance.paidMinor, receipt.reason], ["0", "70000", null]);
  assert.deepEqual([await balance(), await rest()], ["0", "0"]);
  assert.deepEqual((await call("settlements.balances")).map((row: any) => [row.minor, row.advanceMinor]), [["-29900", "30000"]]);
  const { moves } = await call("settlements.moves", { clientId: "client" });
  assert.deepEqual(moves.filter((row: any) => row.date === "2026-11-20").map((row: any) => [row.kind, row.invoiceId, row.minor]),
    [["payment", invoiceId, "-40000"], ["advance", null, "-30000"]]);
  assert.equal((await call("settlements.check")).ok, true);

  const unlink = { account, operationId: "r2", on: "2026-12-05", reason: "Платёж по другому счёту" };
  const preview = await call("settlements.previewBankUnlink", unlink);
  assert.deepEqual(preview.moves.map((row: any) => [row.kind, row.minor]), [["payment", "-40000"], ["advance", "-30000"]]);
  const requestId = randomUUID();
  await call("settlements.unlinkBank", { requestId, ...unlink, confirmation: preview.token });
  await call("settlements.unlinkBank", { requestId, ...unlink, confirmation: preview.token });
  assert.deepEqual([await balance(), await rest()], ["40000", "40000"]);
  assert.deepEqual((await call("settlements.balances")).map((row: any) => [row.minor, row.advanceMinor]), [["40100", "0"]]);
  const after = (await call("settlements.moves", { clientId: "client" })).moves;
  assert.deepEqual(after.filter((row: any) => row.date === "2026-12-05").map((row: any) => [row.kind, row.minor, row.reverses !== null]),
    [["payment", "40000", true], ["advance", "30000", true]]);
  // The unlinked receipt is free again: in the unmatched list and for a new distribution.
  assert.ok((await call("bank.unmatched", { account, clientId: "client", contractId: "deal" })).some((row: any) => row.id === "r2"));
  await assert.rejects(legacy("r2"), { message: "Поступление отвязано: свяжите его со счетами через распределение." });
  assert.equal((await call("settlements.check")).ok, true);
});

test("сверка поступлений прежним путём с серией: квитанция DEAL/2026/3/1 при перенесённом № 3", async t => {
  const { call, legacy, scope } = await stand(t);
  await legacy("r1");
  assert.deepEqual((await call("invoices.documents", { invoiceId })).map((row: any) => [row.number, row.kind, row.on, row.content.minor]),
    [["DEAL/2026/3/1", "receipt", "2026-11-10", "70000"]]);
  assert.equal((await call("settlements.check")).ok, true);
});

test("сверка поступлений прежним путём без серии: связь та же, квитанции нет", async t => {
  const scope = { clientId: "client", contractId: "deal" };
  const plain = await settlementStand(t, [{ id: "r1", date: "2026-11-10", amount: "700.00" }], "2026-12-05T10:00:00Z");
  const db = plain.bb.storage.database() as unknown as ImportDatabase;
  db.exec("DELETE FROM ledger_invoice_series");
  await plain.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: "test-archive" });
  db.exec(`INSERT INTO imported_invoices VALUES
    ('test-archive', 2026, 3, '2026-10', 'EUR', '70000', X'7B7D', '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a', X'25504446', 'x')`);
  const proposal = { ...scope, operation: { account: plain.account, id: "r1" }, invoice, feeMinor: "0" };
  const receipt = await plain.call("bank.confirm", { ...proposal, confirmation: (await plain.call("bank.propose", proposal)).token, reason: null });
  assert.equal(receipt.balance.remainingMinor, "0");
  assert.equal(Number(db.prepare("SELECT count(*) AS n FROM ledger_invoice_documents").get()?.n ?? 0), 0);
  await assert.rejects(plain.call("invoices.documents", { invoiceId }), /номер/u);
});

test("аудит тех-11: квитанция прежней сверки — сумма, отнесённая на счёт (400,00 из 700,00), и отметка об отвязке связи", async t => {
  const { call, pay, legacy, account } = await stand(t, [{ id: "r1", date: "2026-11-10", amount: "300.00" }, { id: "r2", date: "2026-11-20", amount: "700.00" }]);
  await pay("r1", [{ invoiceId, minor: "30000" }]);
  await legacy("r2");
  const receipt = async () => (await call("invoices.documents", { invoiceId })).filter((row: any) => row.content.legacy)
    .map((row: any) => [row.number, row.content.minor, row.content.restAfterMinor, row.unlinked ? "отвязана" : null]);
  assert.deepEqual(await receipt(), [["DEAL/2026/3/2", "40000", "0", null]]);
  const unlink = { account, operationId: "r2", on: "2026-12-05", reason: "Платёж по другому счёту" };
  await call("settlements.unlinkBank", { requestId: randomUUID(), ...unlink, confirmation: (await call("settlements.previewBankUnlink", unlink)).token });
  assert.deepEqual(await receipt(), [["DEAL/2026/3/2", "40000", "0", "отвязана"]]);
});

test("аудит тех-16: одно поступление связано и новым путём, и прежней сверкой (откат с записью) — сверка показывает двойную связь, записи по клиенту ждут", async t => {
  const { call, pay, bb, account } = await stand(t);
  await pay("r1", [{ invoiceId, minor: "70000" }]);
  // What an earlier version writes after a rollback: its own link of the same bank operation.
  (bb.storage.database() as unknown as ImportDatabase).exec(`INSERT INTO ledger_bank_payments (account, id, archive, year, number, net_minor, fee_minor, token, receipt)
    VALUES ('${account}', 'r1', 'test-archive', 2026, 3, '70000', '0', 'old', '{}')`);
  const check = await call("settlements.check");
  assert.deepEqual([check.ok, check.doubleLinked], [false, [`${account}:r1`]]);
  await assert.rejects(call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", issuedOn: "2026-12-05",
    period: null, currency: "EUR", note: "", lines: [{ description: "Х", minor: "100", vat: "client" }] } }).then(async draft => {
    const id = draft.id.slice(7);
    return call("invoices.issue", { id, confirmation: (await call("invoices.previewIssue", { id })).token });
  }), { code: "conflict" });
});
