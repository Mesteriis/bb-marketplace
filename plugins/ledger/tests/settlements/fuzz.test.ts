import assert from "node:assert/strict";
import { test } from "node:test";
import { balancesOf, invoiceRestOf } from "../../src/core/settlements/balance.ts";
import { checkRegister, correctionsOf, postingOf, type StoredMove } from "../../src/core/settlements/corrections.ts";
import { movesOf, retiredDocuments, type InvoiceDocument, type SettlementDocument, type SettlementScope } from "../../src/core/settlements/posting.ts";

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const scopes: SettlementScope[] = [
  { clientId: "c1", contractId: "d1", currency: "EUR" }, { clientId: "c2", contractId: "d2", currency: "EUR" },
  { clientId: "c1", contractId: "d3", currency: "EUR" },
];

/**
 * Seeded operations on documents — invoices, a newer version replacing an invoice, voids, an archive moved to another
 * client's contract or unbound, payments over invoices, unlinks, offsets — each followed by the automatic posting and,
 * now and then, the owner's correction. The guard: after the correction there is no discrepancy and no invoice is paid
 * beyond its amount; posting never rewrites a row.
 */
test("фаззинг: после любой операции и исправления — ни расхождений, ни отрицательных остатков; строки регистра не меняются", () => {
  let checked = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const next = random(seed);
    const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)];
    const amount = () => String((1 + Math.floor(next() * 40)) * 2500);
    const invoices = new Map<string, InvoiceDocument>();
    const others: SettlementDocument[] = [];
    let stored: StoredMove[] = [];
    let day = 1;
    const date = () => `2026-${String(1 + Math.floor(day / 28)).padStart(2, "0")}-${String(1 + day % 28).padStart(2, "0")}`;
    const docs = () => [...invoices.values(), ...others];
    for (let step = 0; step < 40; step++) {
      day++;
      const live = [...invoices.values()].filter(row => !row.voided && row.scope);
      const kind = pick(["invoice", "invoice", "payment", "payment", "payment", "replace", "move", "unbind", "void", "unlink", "offset"]);
      if (kind === "invoice" || !live.length) {
        const id = `i${invoices.size}`;
        invoices.set(id, { kind: "invoice", id, scope: pick(scopes), date: date(), totalMinor: amount() });
      } else if (kind === "payment") {
        const scope = pick(scopes);
        const targets = live.filter(row => row.scope!.contractId === scope.contractId).slice(0, 3);
        const allocations = targets.filter(() => next() < 0.7).map(row => ({ invoiceId: row.id, minor: amount() }));
        others.push({ kind: "payment", id: `p${step}`, ...scope, account: "a", operationId: `o${step}`, date: date(),
          feeMinor: next() < 0.2 ? "500" : "0", allocations, advanceMinor: next() < 0.3 ? amount() : "0" });
      } else if (kind === "replace") {
        const old = pick(live);
        const id = `i${invoices.size}`;
        invoices.set(id, { kind: "invoice", id, scope: old.scope, date: date(), totalMinor: amount() });
        invoices.set(old.id, { ...old, voided: { id, on: date() }, replacedBy: id });
      } else if (kind === "move" || kind === "unbind") {
        const target = pick([...invoices.values()].filter(row => !row.replacedBy));
        if (target) invoices.set(target.id, { ...target, scope: kind === "move" ? pick(scopes) : null });
      } else if (kind === "void") {
        const target = pick(live);
        invoices.set(target.id, { ...target, voided: { id: `v${step}`, on: date() } });
      } else if (kind === "unlink") {
        const index = others.findIndex(row => row.kind === "payment" && !row.unlinked);
        if (index >= 0) others[index] = { ...others[index], unlinked: { id: `u${step}`, on: date() } } as SettlementDocument;
      } else {
        const target = pick(live);
        others.push({ kind: "offset", id: `z${step}`, ...target.scope!, date: date(), invoiceId: target.id, minor: amount() });
      }
      const documents = docs();
      const expected = movesOf(documents).moves;
      const before = JSON.stringify(stored);
      stored = [...stored, ...postingOf(stored, expected, date(), retiredDocuments(documents)).moves];
      if (next() < 0.5 || step === 39) stored = [...stored, ...correctionsOf(stored, expected, date(), `r${step}`, retiredDocuments(documents)).moves];
      assert.equal(JSON.stringify(stored).startsWith(before.slice(0, -1)), true, `seed ${seed} step ${step}: rows rewritten`);
      // Expected moves never pay an invoice beyond its amount.
      for (const invoice of invoices.values()) assert.ok(invoiceRestOf(expected, invoice.id) >= 0n, `seed ${seed} step ${step}: ${invoice.id}`);
      const check = checkRegister(stored, expected);
      if (check.ok) {
        checked++;
        const nonzero = (moves: typeof expected) => balancesOf(moves).filter(row => row.minor !== "0");
        assert.deepEqual(nonzero(stored), nonzero(expected));
      } else {
        // Only a changed invoice (moved or unbound) may wait for the owner — never a negative rest.
        assert.deepEqual(check.negative, [], `seed ${seed} step ${step}: negative ${check.negative}`);
      }
      const fixed = [...stored, ...correctionsOf(stored, expected, date(), "probe", retiredDocuments(documents)).moves];
      assert.deepEqual(checkRegister(fixed, expected), { ok: true, missing: [], extra: [], changed: [], negative: [] }, `seed ${seed} step ${step}`);
    }
  }
  assert.ok(checked > 1000, `сверено состояний: ${checked}`);
});
