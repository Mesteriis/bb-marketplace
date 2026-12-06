import assert from "node:assert/strict";
import { test } from "node:test";
import { balancesOf } from "../../src/core/settlements/balance.ts";
import { checkRegister, correctionsOf, type StoredMove } from "../../src/core/settlements/corrections.ts";
import type { Move } from "../../src/core/settlements/posting.ts";

const invoice = (contractId: string, clientId = "client"): Move => ({ id: '["invoice","imported:a:2026:3"]', clientId, contractId, currency: "EUR",
  date: "2026-03-31", kind: "invoice", invoiceId: "imported:a:2026:3", document: "imported:a:2026:3", minor: "70000", reverses: null });
const stored = (move: Move): StoredMove => ({ ...move, base: move.id });

test("перенос счёта на договор другого клиента: страж видит расхождение; исправление — сторно на прежнем и движение на новом", () => {
  const before = [stored(invoice("deal"))];
  const now = [invoice("deal2", "client2")];
  assert.deepEqual(checkRegister(before, now), { ok: false, missing: [], extra: [], changed: ['["invoice","imported:a:2026:3"]'], negative: [] });
  const { steps, moves } = correctionsOf(before, now, "2026-12-05", "repair-1");
  assert.deepEqual(steps.map(step => [step.action, step.before?.contractId ?? null, step.after?.contractId ?? null]), [["replace", "deal", "deal2"]]);
  assert.deepEqual(moves.map(move => [move.id, move.clientId, move.contractId, move.date, move.minor, move.document, move.reverses]), [
    ['["fix","[\\"invoice\\",\\"imported:a:2026:3\\"]",1,"storno"]', "client", "deal", "2026-12-05", "-70000", "repair-1", '["invoice","imported:a:2026:3"]'],
    ['["fix","[\\"invoice\\",\\"imported:a:2026:3\\"]",1]', "client2", "deal2", "2026-03-31", "70000", "imported:a:2026:3", null],
  ]);
  const after = [...before, ...moves];
  assert.deepEqual(checkRegister(after, now), { ok: true, missing: [], extra: [], changed: [], negative: [] });
  assert.deepEqual(balancesOf(after), [
    { clientId: "client", contractId: "deal", currency: "EUR", minor: "0" },
    { clientId: "client2", contractId: "deal2", currency: "EUR", minor: "70000" },
  ]);
  // A second move back is a second generation; nothing written before changes.
  const back = correctionsOf(after, [invoice("deal")], "2026-12-06", "repair-2").moves;
  assert.deepEqual(back.map(move => [move.id.includes(",2"), move.contractId, move.minor]), [[true, "deal2", "-70000"], [true, "deal", "70000"]]);
  assert.equal(checkRegister([...after, ...back], [invoice("deal")]).ok, true);
});

test("снятое закрепление: движение больше не нужно — только сторно; недостающее — проводится", () => {
  const before = [stored(invoice("deal"))];
  const { steps, moves } = correctionsOf(before, [], "2026-12-05", "repair-1");
  assert.deepEqual([steps.map(step => step.action), moves.map(move => [move.minor, move.reverses])], [["storno"], [["-70000", '["invoice","imported:a:2026:3"]']]]);
  assert.deepEqual(checkRegister([...before, ...moves], []), { ok: true, missing: [], extra: [], changed: [], negative: [] });
  assert.deepEqual(correctionsOf([], [invoice("deal")], "2026-12-05", "r").moves.map(move => [move.id, move.base]),
    [['["invoice","imported:a:2026:3"]', '["invoice","imported:a:2026:3"]']]);
});

test("страж ловит отрицательный остаток счёта", () => {
  const paid = { ...invoice("deal"), id: "p1", kind: "payment" as const, document: "p1", minor: "-70000" };
  const twice = { ...paid, id: "p2", document: "p2" };
  const moves = [invoice("deal"), paid, twice];
  assert.deepEqual(checkRegister(moves.map(stored), moves), { ok: false, missing: [], extra: [], changed: [], negative: ["imported:a:2026:3"] });
});
