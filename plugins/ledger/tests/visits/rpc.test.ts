// «С прошлого визита» on the server: what «Обзор» saw is kept in the host's key-value rows (never in the plugin's base)
// and a later visit is told what moved. The clock is the test's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

const sepa = { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" };

test("a visit is compared with the one before; the same visit and a hidden one are told nothing new", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-12T18:00:00.000Z") });
  const { bb, rpc, unlock } = await setup(t);
  const call = async (method: string, input: object = {}) => rpc(method, { token: await unlock(), ...input });
  const db = bb.storage.database();
  const written = () => Number((db.prepare("SELECT total_changes() AS n").get() as { n: number }).n);
  const account = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"], requisites: sepa }) as { id: string };
  const statement = async (lines: string[]) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id: account.id, format: "csv", content }) as { token: string };
    await call("accounts.applyImport", { id: account.id, format: "csv", content, confirmation: preview.token });
  };
  await statement(["a1,2026-12-01,-10.00,EUR,Cafe"]);

  // The first opening: nothing to compare with. Nothing is written to the plugin's base.
  const first = { figures: [{ id: "free:ES", minor: "120000", currency: "EUR" }], counts: [{ id: "transfers", count: 3 }] };
  const before = written();
  assert.deepEqual(await call("visits.open", first), { since: null, changes: [] });
  assert.equal(written(), before);
  assert.deepEqual(await bb.storage.kv.list("visits:"), ["visits:ledger-owner"]);

  // Twenty minutes later it is the same visit, whatever moved meanwhile.
  t.mock.timers.setTime(Date.parse("2026-12-12T18:20:00.000Z"));
  const second = { figures: [{ id: "free:ES", minor: "125000", currency: "EUR" }], counts: [{ id: "transfers", count: 2 }] };
  assert.deepEqual(await call("visits.open", second), { since: null, changes: [] });

  // The next morning two operations came and the figures moved: the visit is told what changed since 18:20.
  await statement(["a1,2026-12-01,-10.00,EUR,Cafe", "a2,2026-12-12,-5.00,EUR,Kiosko", "a3,2026-12-12,300.00,EUR,Abono"]);
  t.mock.timers.setTime(Date.parse("2026-12-13T08:00:00.000Z"));
  const third = { figures: [{ id: "free:ES", minor: "154500", currency: "EUR" }], counts: [{ id: "transfers", count: 2 }, { id: "radar", count: 1 }] };
  const told = { since: "2026-12-12T18:20:00.000Z", changes: [
    { kind: "figure", id: "free:ES", currency: "EUR", beforeMinor: "125000", afterMinor: "154500", deltaMinor: "29500" },
    { kind: "count", id: "operations", before: 1, after: 3, delta: 2 },
  ] };
  assert.deepEqual(await call("visits.open", third), told);
  // Opened again in the same visit: the same answer — it is still compared with 18:20.
  t.mock.timers.setTime(Date.parse("2026-12-13T08:05:00.000Z"));
  assert.deepEqual(await call("visits.open", third), told);

  // «Скрыть»: nothing more in this visit; the next one is compared with what this one saw.
  assert.deepEqual(await call("visits.dismiss"), { dismissed: true });
  assert.deepEqual(await call("visits.open", third), { since: null, changes: [] });
  t.mock.timers.setTime(Date.parse("2026-12-13T12:00:00.000Z"));
  assert.deepEqual(await call("visits.open", { ...third, counts: [{ id: "radar", count: 0 }] }), { since: "2026-12-13T08:05:00.000Z", changes: [
    { kind: "count", id: "radar", before: 1, after: 0, delta: -1 },
  ] });
});

test("the visit's calls need a session and a well-formed answer of the screen; stored rows that are not a visit are forgotten", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-12T18:00:00.000Z") });
  const { bb, rpc, unlock } = await setup(t);
  await assert.rejects(rpc("visits.open", { figures: [], counts: [] }));
  await assert.rejects(rpc("visits.dismiss", {}));
  const token = await unlock();
  await assert.rejects(rpc("visits.open", { token, figures: [{ id: "free:ES", minor: "1.5", currency: "EUR" }], counts: [] }));
  await assert.rejects(rpc("visits.open", { token, figures: [{ id: "profit", minor: "1", currency: "EUR" }], counts: [] }));
  await assert.rejects(rpc("visits.open", { token, figures: [], counts: [{ id: "transfers", count: -1 }] }));
  // Hiding before anything was seen is not an error.
  assert.deepEqual(await rpc("visits.dismiss", { token }), { dismissed: true });
  await bb.storage.kv.set("visits:ledger-owner", { baseline: "yesterday" });
  assert.deepEqual(await rpc("visits.open", { token, figures: [], counts: [] }), { since: null, changes: [] });
});
