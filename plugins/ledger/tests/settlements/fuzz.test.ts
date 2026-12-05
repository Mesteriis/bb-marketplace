import assert from "node:assert/strict";
import { test } from "node:test";
import { balancesOf, invoiceRestOf } from "../../src/core/settlements/balance.ts";
import { checkRegister, correctionsOf, postingOf, type StoredMove } from "../../src/core/settlements/corrections.ts";
import {
  decisionFilter, numberChoices, numberIdentity, numberKey, waitingBesidePair, type NumberChoice,
} from "../../src/core/settlements/numbers.ts";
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

type Numbered = InvoiceDocument & { number: string; source: "manual" | "imported" };

/**
 * Seeded operations on documents — invoices, a newer version replacing an invoice, voids, an archive moved to another
 * client's contract or unbound, carried-over invoices with the number of one issued in Ledger (the same total or a
 * different one) and the owner's word on such conflicts, payments over invoices, unlinks, offsets — each followed by the
 * automatic posting and, now and then, the owner's correction. The guard: after the correction there is no discrepancy
 * and no invoice is paid beyond its amount; posting never rewrites a row.
 */
test("фаззинг: 300 последовательностей по 40 операций, с импортом, конфликтами номеров и исправлениями на часть — отрицательных остатков нет ни в одном состоянии, после исправления нет расхождений", () => {
  let checked = 0;
  let conflicts = 0;
  let decided = 0;
  let refused = 0;
  let guardedRefusals = 0;
  let rectified = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const next = random(seed);
    const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)];
    const amount = () => String((1 + Math.floor(next() * 40)) * 2500);
    const invoices = new Map<string, Numbered>();
    const others: SettlementDocument[] = [];
    const decisions = new Map<string, NumberChoice>();
    let undecided: { contractId: string }[] = [];
    let stored: StoredMove[] = [];
    let day = 1;
    const date = () => `2026-${String(1 + Math.floor(day / 28)).padStart(2, "0")}-${String(1 + day % 28).padStart(2, "0")}`;
    // The documents as the adapter reads them: one number, two invoices — replaced, waiting or both (numbers.ts).
    const docs = (): SettlementDocument[] => {
      const positions = new Map<string, number>();
      stored.forEach((move, index) => { if (move.kind === "invoice" && !positions.has(move.base)) positions.set(move.base, index); });
      const numbers = numberIdentity([...invoices.values()].filter(row => !row.voided || row.replacedBy).map(row => ({ id: row.id, source: row.source,
        contractId: row.scope?.contractId ?? null, year: 2026, number: row.number, currency: "EUR", totalMinor: row.totalMinor, issuedOn: row.date })),
      decisions, id => positions.get(JSON.stringify(["invoice", id])) ?? null);
      conflicts += numbers.conflicts.filter(row => row.choice === null).length;
      undecided = numbers.conflicts.filter(row => row.choice === null);
      const invoiceDocs = [...invoices.values()].map(({ number: _number, source: _source, ...row }): InvoiceDocument => {
        const replaced = numbers.replaced.get(row.id);
        const held = numbers.held.get(row.id);
        return { ...row, ...replaced ? { voided: { id: replaced.by, on: replaced.on }, replacedBy: replaced.by } : {},
          ...held ? { replacedBy: held, held: true as const } : {} };
      });
      return [...invoiceDocs, ...others];
    };
    let serial = 0;
    // The one guard of the register (K1c): an owner's write for a client waits while a discrepancy of it waits.
    const clientOf = (contractId: string) => scopes.find(row => row.contractId === contractId)?.clientId;
    const waits = (scope: { clientId: string; contractId: string }) => {
      const distribution = movesOf(docs());
      const inScope = (id: string) => { const row = invoices.get(id)?.scope; return !!row && (row.contractId === scope.contractId || row.clientId === scope.clientId); };
      return waitingBesidePair(stored, distribution.moves, new Set(), scope).length > 0 || distribution.overbooked.some(inScope)
        || undecided.some(row => row.contractId === scope.contractId || clientOf(row.contractId) === scope.clientId);
    };
    for (let step = 0; step < 40; step++) {
      day++;
      const live = [...invoices.values()].filter(row => !row.voided && row.scope);
      let kind = pick(["invoice", "invoice", "payment", "payment", "payment", "replace", "move", "unbind", "void", "unlink", "offset",
        "import", "import", "decide", "rectify", "rectify"]);
      const guarded = (scope: { clientId: string; contractId: string } | null | undefined) => {
        if (!scope || !waits(scope)) return false;
        guardedRefusals++;
        return true;
      };
      if (kind === "payment" || kind === "offset" || kind === "void" || kind === "rectify") {
        if (live.length && guarded(pick(live).scope)) kind = "skip";
      }
      if (kind === "skip") {
        // Refused by the guard: nothing written.
      } else if (kind === "rectify" && live.length) {
        // A rectifying invoice on a part of a Ledger invoice: never more than what is left of it.
        const target = pick(live.filter(row => row.source === "manual" && !row.held));
        const left = target ? BigInt(target.totalMinor) + (target.corrections ?? []).reduce((sum, row) => sum + BigInt(row.minor), 0n) : 0n;
        if (target && left > 0n && !waits(target.scope!)) {
          const asked = BigInt(amount());
          const cut = asked < left ? asked : left;
          invoices.set(target.id, { ...target, corrections: [...target.corrections ?? [], { id: `r${step}`, on: date(), minor: (-cut).toString() }] });
          rectified++;
        }
      } else if (kind === "invoice" || !live.length) {
        const id = `i${invoices.size}`;
        invoices.set(id, { kind: "invoice", id, scope: pick(scopes), date: date(), totalMinor: amount(), number: String(++serial), source: "manual" });
      } else if (kind === "import") {
        // A carried-over invoice: half the time with the number of a Ledger invoice of the contract, the same total or not.
        const own = pick(live.filter(row => row.source === "manual"));
        const id = `m${invoices.size}`;
        const twin = own && next() < 0.6;
        invoices.set(id, { kind: "invoice", id, scope: twin ? own.scope : pick(scopes), date: date(), source: "imported",
          totalMinor: twin && next() < 0.5 ? own.totalMinor : amount(), number: twin ? own.number : String(1000 + invoices.size) });
      } else if (kind === "decide") {
        // The owner's word on a pair, as `settlements.decideNumber`: refused while another discrepancy of the client or
        // contract waits; otherwise it posts the pair's moves only — and never leaves a negative rest.
        const target = pick([...invoices.values()].filter(row => row.source === "imported" && row.scope));
        const own = target && [...invoices.values()].find(row => row.source === "manual" && row.scope?.contractId === target.scope!.contractId
          && row.number === target.number && row.totalMinor !== target.totalMinor);
        if (target && own) {
          const pair = new Set([own.id, ...[...invoices.values()].filter(row => row.source === "imported"
            && row.scope?.contractId === target.scope!.contractId && row.number === target.number).map(row => row.id)]);
          const scope = { clientId: target.scope!.clientId, contractId: target.scope!.contractId };
          if (waitingBesidePair(stored, movesOf(docs()).moves, pair, scope).length) refused++;
          else {
            decisions.set(numberKey(scope.contractId, 2026, target.number), pick(numberChoices));
            const after = docs();
            const wanted = movesOf(after).moves;
            stored = [...stored, ...correctionsOf(stored, wanted, date(), `d${step}`, retiredDocuments(after), decisionFilter(stored, wanted, pair)).moves];
            const neg = checkRegister(stored, wanted).negative;
            assert.deepEqual(neg, [], `seed ${seed} step ${step}: the word left a negative rest`);
            decided++;
          }
        }
      } else if (kind === "payment") {
        const scope = pick(scopes);
        const targets = live.filter(row => row.scope!.contractId === scope.contractId).slice(0, 3);
        const allocations = targets.filter(() => next() < 0.7).map(row => ({ invoiceId: row.id, minor: amount() }));
        others.push({ kind: "payment", id: `p${step}`, ...scope, account: "a", operationId: `o${step}`, date: date(),
          feeMinor: next() < 0.2 ? "500" : "0", allocations, advanceMinor: next() < 0.3 ? amount() : "0" });
      } else if (kind === "replace") {
        const old = pick(live);
        const id = `i${invoices.size}`;
        invoices.set(id, { kind: "invoice", id, scope: old.scope, date: date(), totalMinor: amount(), number: String(++serial), source: "manual" });
        invoices.set(old.id, { ...old, voided: { id, on: date() }, replacedBy: id });
      } else if (kind === "move" || kind === "unbind") {
        const target = pick([...invoices.values()].filter(row => !row.replacedBy));
        if (target) invoices.set(target.id, { ...target, scope: kind === "move" ? pick(scopes) : null });
      } else if (kind === "void") {
        const target = pick(live);
        invoices.set(target.id, { ...target, voided: { id: `v${step}`, on: date() } });
      } else if (kind === "unlink") {
        const index = others.findIndex(row => row.kind === "payment" && !row.unlinked);
        if (index >= 0 && !guarded(others[index] as { clientId: string; contractId: string })) others[index] = { ...others[index], unlinked: { id: `u${step}`, on: date() } } as SettlementDocument;
      } else {
        const target = pick(live);
        others.push({ kind: "offset", id: `z${step}`, ...target.scope!, date: date(), invoiceId: target.id, minor: amount() });
      }
      const documents = docs();
      const distribution = movesOf(documents);
      const expected = distribution.moves;
      const before = JSON.stringify(stored);
      stored = [...stored, ...postingOf(stored, expected, date(), retiredDocuments(documents), new Set(distribution.overbooked)).moves];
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
        // What waits for the owner (a changed invoice, a conflict of explicit words) never leaves a negative rest.
        assert.deepEqual(check.negative, [], `seed ${seed} step ${step}: negative ${check.negative}`);
      }
      const fixed = [...stored, ...correctionsOf(stored, expected, date(), "probe", retiredDocuments(documents)).moves];
      assert.deepEqual(checkRegister(fixed, expected), { ok: true, missing: [], extra: [], changed: [], negative: [] }, `seed ${seed} step ${step}`);
    }
  }
  assert.ok(checked > 5000, `сверено состояний: ${checked}`);
  assert.ok(conflicts > 100 && decided > 50 && refused >= 5, `конфликтов номеров: ${conflicts}, решений: ${decided}, отказов: ${refused}`);
  assert.ok(rectified > 500 && guardedRefusals > 100, `исправлений: ${rectified}, отказов сторожа: ${guardedRefusals}`);
});
