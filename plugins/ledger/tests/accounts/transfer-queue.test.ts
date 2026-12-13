// «Разбор»: the proposed transfers as a queue the owner goes through one by one — each pair with both operations'
// descriptions — and the way back for a decision made by mistake: it is taken back exactly.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setup } from "../server/fixture.ts";

const personal = {
  bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX", bankAddress: "Synthetic street 1" },
};

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input });
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель" },
    { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент" },
    { kind: "contract", id: "deal", clientId: "client", reference: "A-1", importedArchive: "arch" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "bbva-autonomo" });
  const { id } = await call("accounts.create", personal) as { id: string };
  bb.storage.database().exec(`INSERT INTO ledger_bank_operations VALUES
    ('bbva-autonomo','to-personal','2026-11-03','-50000','EUR','Перевод себе'),
    ('${id}','in','2026-11-04','50000','EUR','Перевод от себя'),
    ('${id}','out','2026-11-20','-30000','EUR','Возврат на счёт дела'),
    ('bbva-autonomo','from-personal','2026-11-20','30000','EUR','Пополнение')`);
  return { call, id, rpc };
}

type Queue = { pairs: { from: object; to: object; minor: string; currency: string; held?: string }[] };

test("the queue: every proposed pair with both operations' accounts, days and descriptions, in the order they are proposed", async t => {
  const { call, id } = await profile(t);
  assert.deepEqual(await call("accounts.transferQueue"), { pairs: [
    { from: { account: "bbva-autonomo", id: "to-personal", date: "2026-11-03", description: "Перевод себе" },
      to: { account: id, id: "in", date: "2026-11-04", description: "Перевод от себя" }, minor: "50000", currency: "EUR" },
    { from: { account: id, id: "out", date: "2026-11-20", description: "Возврат на счёт дела" },
      to: { account: "bbva-autonomo", id: "from-personal", date: "2026-11-20", description: "Пополнение" }, minor: "30000", currency: "EUR" },
  ] });
});

test("a decided pair leaves the queue; reading the queue decides and writes nothing", async t => {
  const { call } = await profile(t);
  const { pairs } = await call("accounts.transferQueue") as Queue;
  const before = JSON.stringify(await call("accounts.transfers"));
  await call("accounts.transferQueue");
  assert.equal(JSON.stringify(await call("accounts.transfers")), before);
  const key = (pair: Queue["pairs"][number]) => ({ from: { account: (pair.from as { account: string }).account, id: (pair.from as { id: string }).id },
    to: { account: (pair.to as { account: string }).account, id: (pair.to as { id: string }).id } });
  await call("accounts.confirmTransfer", key(pairs[1]));
  assert.deepEqual(((await call("accounts.transferQueue")) as Queue).pairs.map(pair => (pair.from as { id: string }).id), ["to-personal"]);
});

test("a decision is taken back exactly: a refusal or a confirmation of the owner goes and the pair is proposed as before", async t => {
  const { call, id } = await profile(t);
  const pair = { from: { account: "bbva-autonomo", id: "to-personal" }, to: { account: id, id: "in" } };
  const ids = async () => ((await call("accounts.transferQueue")) as Queue).pairs.map(row => (row.from as { id: string }).id);
  await call("accounts.rejectTransfer", pair);
  assert.deepEqual(await ids(), ["out"]);
  assert.deepEqual(await call("accounts.withdrawDecision", pair), { withdrawn: true });
  assert.deepEqual(await ids(), ["to-personal", "out"]);
  await call("accounts.confirmTransfer", pair);
  assert.deepEqual(await ids(), ["out"]);
  assert.deepEqual(await call("accounts.withdrawDecision", pair), { withdrawn: true });
  assert.deepEqual(await ids(), ["to-personal", "out"]);
  // Nothing is left of either decision: the pair is a plain proposal again, not one «returned to the proposals».
  assert.deepEqual((await call("accounts.transfers") as { decided: unknown[] }).decided, []);
  assert.deepEqual((await call("accounts.get", { id }) as { decided: unknown[] }).decided, []);
  await assert.rejects(call("accounts.withdrawDecision", pair), { code: "conflict", message: "Решения по этой паре нет: возвращать нечего." });
});

test("only a decision made on a proposal is taken back: a link by hand and a pair returned to the proposals stay as they are", async t => {
  const { call, id } = await profile(t);
  const pair = { from: { account: "bbva-autonomo", id: "to-personal" }, to: { account: id, id: "in" } };
  await call("accounts.linkTransfer", pair);
  await assert.rejects(call("accounts.withdrawDecision", pair), { code: "conflict" });
  assert.deepEqual((await call("accounts.transfers") as { decided: { state: string; manual: boolean }[] }).decided.map(row => [row.state, row.manual]), [["confirmed", true]]);
  await call("accounts.returnTransfer", pair);
  await assert.rejects(call("accounts.withdrawDecision", pair), { code: "conflict" });
  assert.deepEqual(((await call("accounts.transferQueue")) as Queue).pairs.map(row => (row.from as { id: string }).id), ["to-personal", "out"]);
});

test("the queue and the withdrawal need the owner's session", async t => {
  const { rpc } = await profile(t);
  await assert.rejects(rpc("accounts.transferQueue", { token: "no-such-token" }));
  await assert.rejects(rpc("accounts.withdrawDecision", { token: "no-such-token", from: { account: "a", id: "b" }, to: { account: "c", id: "d" } }));
});

test("a pair the owner returned to the proposals says so; a decision on it taken back keeps it returned", async t => {
  const { call, id } = await profile(t);
  const pair = { from: { account: "bbva-autonomo", id: "to-personal" }, to: { account: id, id: "in" } };
  await call("accounts.linkTransfer", pair);
  await call("accounts.returnTransfer", pair);
  const queuedOf = async () => ((await call("accounts.transferQueue")) as { pairs: { from: { id: string }; returned?: true; held?: string }[] }).pairs
    .map(row => [row.from.id, row.returned ?? false, row.held ?? null]);
  // Not a pair of one ZenMoney transfer: no reason of the sync, the mark alone says it was returned.
  const returnedRow = ["to-personal", true, null];
  assert.deepEqual(await queuedOf(), [returnedRow, ["out", false, null]]);
  for (const decide of ["accounts.confirmTransfer", "accounts.rejectTransfer"]) {
    await call(decide, pair);
    assert.deepEqual(await call("accounts.withdrawDecision", { ...pair, returned: true }), { withdrawn: true });
    // Returned again: proposed with its mark, so the ZenMoney sync does not confirm it by itself.
    assert.deepEqual(await queuedOf(), [returnedRow, ["out", false, null]]);
  }
  // A pair that was not returned is taken back without the flag: the decision goes, no mark comes.
  const other = { from: { account: id, id: "out" }, to: { account: "bbva-autonomo", id: "from-personal" } };
  await call("accounts.confirmTransfer", other);
  await call("accounts.withdrawDecision", other);
  assert.deepEqual(await queuedOf(), [returnedRow, ["out", false, null]]);
});
