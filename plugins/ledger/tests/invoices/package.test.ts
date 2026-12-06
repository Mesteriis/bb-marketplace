// The quarter's package for the gestoría from the same documents as 303/349 (K1 audit 4): Ledger invoices, their
// rectifying invoices and voids by the document's date, each with its kept PDF; checked against the IVA register
// before it is issued. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { openBillingStore } from "../../src/adapters/bb/billing/store.ts";
import { issuedBilling } from "../../src/adapters/bb/composition/financials.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
function port(stand: Stand) {
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const contract = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } };
  const client = { kind: "client", id: "client", name: "Синтетический клиент" };
  const registry = { list: () => ({ items: [contract, client], next: null }) } as never;
  return issuedBilling(openBillingStore(db), registry, { id: "owner", role: "owner" } as never, { contractId: "deal", billingProjectId: "proj" } as never, db);
}
const rectify = async (stand: Stand, id: string, on: string, lines: { index: number; minor: string }[]) => {
  const input = { id: id.slice("manual:".length), on, reason: "Скидка", lines };
  return stand.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewRectify", input)).token });
};

test("аудит K1-4: 6 000 € и 400 €, исправительный −45,32 € — в пакете три документа с PDF, итог 6 354,68 €; сверка с 349 проходит", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const a = await stand.issue("2026-12-01", [{ description: "Работы", minor: "600000" }]);
  await stand.issue("2026-12-02", [{ description: "Работы", minor: "40000" }]);
  const card = await rectify(stand, a.id, "2026-12-21", [{ index: 0, minor: "-4532" }]);
  const billing = port(stand);
  const query = { projectId: "proj", from: "2026-10-01", until: "2027-01-01" };
  const rows = [...billing.readIssued(query)];
  assert.deepEqual(rows.map(row => [row.number, row.documentOn, row.minor, row.originals.length]), [
    ["DEAL/2026/1", "2026-12-01", "600000", 1], ["DEAL/2026/2", "2026-12-02", "40000", 1], ["DEAL/2026/R/1", "2026-12-21", "-4532", 1]]);
  assert.equal(rows.reduce((sum, row) => sum + BigInt(row.minor), 0n), 635468n);
  assert.equal(rows[2].id, card.rectifications[0].id);
  assert.equal((await stand.call("spainTax.quarter", { year: 2026, quarter: 4 })).form349.rows[0].baseMinor, "635468");
  assert.equal(billing.check!(query), null);
});

test("аудит K1-4 и проверка 1: исправление в IV квартале счёта неподанного III — и 303, и пакет относят его к III; пакет IV без него, сверки сходятся", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const a = await stand.issue("2026-09-10", [{ description: "Работы", minor: "10000" }]);
  const card = await rectify(stand, a.id, "2026-12-21", [{ index: 0, minor: "-3000" }]);
  const billing = port(stand);
  const third = { projectId: "proj", from: "2026-07-01", until: "2026-10-01" };
  const fourth = { projectId: "proj", from: "2026-10-01", until: "2027-01-01" };
  assert.deepEqual([...billing.readIssued(third)].map(row => [row.id, row.documentOn, row.operationOn, row.taxableBaseMinor]),
    [[a.id, "2026-09-10", "2026-09-10", "10000"], [card.rectifications[0].id, "2026-12-21", "2026-09-10", "-3000"]]);
  assert.deepEqual([...billing.readIssued(fourth)], []);
  assert.equal(billing.check!(third), null);
  assert.equal(billing.check!(fourth), null);
});

test("проверка 1: счёт 6 400 € от 05.12.2026 и 100 € от 05.01.2027 с датой операции 20.12.2026 — пакет IV 6 500 €, I пуст; исправление −45,32 € в январе — в IV", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const december = await stand.issue("2026-12-05", [{ description: "Работы", minor: "640000" }]);
  await stand.travel("2027-01-05");
  await stand.issue("2027-01-05", [{ description: "Работы декабря", minor: "10000" }], { operationOn: "2026-12-20" });
  const billing = port(stand);
  const fourth = { projectId: "proj", from: "2026-10-01", until: "2027-01-01" };
  const first = { projectId: "proj", from: "2027-01-01", until: "2027-04-01" };
  const base = (query: typeof fourth) => [...billing.readIssued(query)].reduce((sum, row) => sum + BigInt(row.taxableBaseMinor ?? row.minor), 0n);
  assert.deepEqual([base(fourth), base(first)], [650000n, 0n]);
  assert.deepEqual([billing.check!(fourth), billing.check!(first)], [null, null]);
  await rectify(stand, december.id, "2027-01-05", [{ index: 0, minor: "-4532" }]);
  assert.deepEqual([base(fourth), base(first)], [645468n, 0n]);
  assert.deepEqual([billing.check!(fourth), billing.check!(first)], [null, null]);
  const q4 = await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.equal(q4.form349.rows[0].baseMinor, "645468");
});

test("проверка 1, свойство: для любого набора счетов, дат операции и исправлений пакет каждого квартала сходится с 303/349", { timeout: 300_000 }, async t => {
  // mulberry32: a fixed seed, every bit usable (a plain LCG modulo 2^31 repeats its low bits: n % 4 stuck at 0).
  let seed = 20261206;
  const next = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % n;
  };
  for (let round = 0; round < 8; round++) await t.test(`раунд ${round}`, async t => {
    const stand = await settlementStand(t, [], "2026-07-01T10:00:00Z");
    const issued: { id: string }[] = [];
    let corrections = 0;
    let day = Date.parse("2026-07-01T00:00:00Z");
    for (let index = 0; index < 4; index++) {
      day += (5 + next(60)) * 86_400_000;
      const on = new Date(day).toISOString().slice(0, 10);
      await stand.travel(on);
      const back = next(3) === 0 ? new Date(day - next(40) * 86_400_000).toISOString().slice(0, 10) : null;
      const invoice = await stand.issue(on, [{ description: "Работы", minor: String(1000 + next(90000)) }],
        back && back >= "2026-07-01" ? { operationOn: back } : {}, index === 0 || on.slice(0, 4) !== new Date(day - 70 * 86_400_000).toISOString().slice(0, 4));
      issued.push(invoice);
      if (next(2) === 0) {
        const target = issued[next(issued.length)];
        await rectify(stand, target.id, on, [{ index: 0, minor: "-" + String(1 + next(500)) }]);
        corrections++;
      }
    }
    const billing = port(stand);
    const quarters = [["2026-07-01", "2026-10-01"], ["2026-10-01", "2027-01-01"], ["2027-01-01", "2027-04-01"], ["2027-04-01", "2027-07-01"]];
    // Every document lands in exactly one quarter's package.
    assert.equal(quarters.reduce((sum, [from, until]) => sum + [...billing.readIssued({ projectId: "proj", from, until })].length, 0), 4 + corrections);
    for (const [from, until] of quarters) {
      assert.equal(billing.check!({ projectId: "proj", from, until }), null, `раунд ${round}, ${from}`);
    }
  });
});
