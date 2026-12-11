import assert from "node:assert/strict";
import { test } from "node:test";
import { effectiveLabel, type OwnerLabel, type RuleLabel } from "../../src/core/personal/label.ts";

// Review 3, Н-1: a reconciliation protects only the sphere from a rule; the rule's category and a ZenMoney hint still
// label the operation, as before F1.
test("сверка защищает только сферу: категория правила и подсказка ZenMoney у связанных операций — как до F1", () => {
  const base = { minor: "-1000", purpose: "personal" as const, transfer: false, clientPayment: false, salary: false, owner: null };
  assert.deepEqual(effectiveLabel({ ...base, expense: true, rule: { sphere: null, category: "groceries", ruleId: "r" } }),
    { sphere: "personal", category: "groceries", reason: null, source: "rule" });
  assert.deepEqual(effectiveLabel({ ...base, expense: true, rule: null, hint: "cafe" }),
    { sphere: "personal", category: "cafe", reason: null, source: "zenmoney" });
  const paid = { ...base, minor: "200000", clientPayment: true };
  assert.deepEqual(effectiveLabel({ ...paid, rule: { sphere: "exchange", category: null, ruleId: "r" } }),
    { sphere: "business", category: "income-clients", reason: null, source: "default" });
  assert.deepEqual(effectiveLabel({ ...paid, rule: { sphere: null, category: "income-other", ruleId: "r" } }),
    { sphere: "business", category: "income-other", reason: null, source: "rule" });
  assert.deepEqual(effectiveLabel({ ...base, expense: true, rule: { sphere: "excluded", category: null, ruleId: "r", reason: "Синтетика" } }),
    { sphere: "personal", category: null, reason: null, source: "default" });
});

// The label of e41d610a, kept here word for word as the reference of «до F1» (it knew no `expense` and no `exchange`).
function legacy(input: { minor: string; purpose: "personal" | "business" | "employment"; transfer: boolean; clientPayment: boolean; salary: boolean;
  owner: OwnerLabel | null; rule: RuleLabel | null; hint?: string | null; taxPayment?: boolean }) {
  if (input.transfer) return { sphere: "transfer", category: null, reason: null, source: "transfer" };
  const incoming = !input.minor.startsWith("-") && input.minor !== "0";
  const fallback = incoming && input.clientPayment ? { sphere: "business", category: "income-clients" }
    : incoming && input.salary ? { sphere: "employment", category: "income-salary" }
      : !incoming && input.taxPayment ? { sphere: "business", category: "taxes" }
      : { sphere: input.purpose === "business" ? "business" : "personal", category: null };
  const { owner, rule } = input;
  const sphere = owner?.sphere ?? rule?.sphere ?? fallback.sphere;
  const category = owner && owner.category !== undefined ? owner.category : rule?.category ?? (rule?.sphere ? null : input.hint ?? fallback.category);
  const source = owner && (owner.sphere !== undefined || owner.category !== undefined) ? "owner" : rule ? "rule" : input.hint ? "zenmoney" : "default";
  const reason = sphere !== "excluded" ? null : owner?.sphere === "excluded" ? owner.reason ?? null : rule?.reason ?? null;
  return { sphere, category, reason, source };
}

test("разметка до/после F1 на наборе: совпадает везде, кроме сферы правила у оплаты клиента, зарплаты и расхода Ledger", () => {
  const rules: (RuleLabel | null)[] = [null, { sphere: null, category: "groceries", ruleId: "r" }, { sphere: "personal", category: null, ruleId: "r" },
    { sphere: "business", category: "cafe", ruleId: "r" }, { sphere: "excluded", category: null, ruleId: "r", reason: "Синтетика" }];
  const owners: (OwnerLabel | null)[] = [null, { category: "health" }, { sphere: "business" }];
  let same = 0;
  const differing: string[] = [];
  for (const minor of ["-1000", "1000"]) for (const purpose of ["personal", "business"] as const)
    for (const flags of [{}, { clientPayment: true }, { salary: true }, { transfer: true }, { taxPayment: true }])
      for (const rule of rules) for (const owner of owners) for (const hint of [null, "cafe"]) {
        const input = { minor, purpose, transfer: false, clientPayment: false, salary: false, ...flags, rule, owner, hint };
        const now = effectiveLabel(input);
        const before = legacy(input);
        if (JSON.stringify(now) === JSON.stringify(before)) same++;
        else differing.push(`${minor} ${JSON.stringify(flags)} ${rule?.sphere ?? "-"}/${rule?.category ?? "-"} ${owner ? "owner" : "-"} ${hint ?? "-"}`);
      }
  // Only incoming client payments and salaries under a rule that sets a sphere differ (2 purposes × 3 owners × 2 hints
  // each): a client's payment under «Личное» and «Не учитывать» — 24; a salary under «Личное», «Не учитывать», «Бизнес/Кафе»
  // — 36, less the 4 where the owner's «Бизнес» and the rule's «Кафе» decide both fields anyway. Expenses are new in F1.
  assert.equal(differing.length, 56);
  assert.ok(differing.every(row => row.startsWith("1000 ") && /clientPayment|salary/u.test(row) && !row.includes(" -/")));
  // 2 signs × 2 purposes × 5 kinds × 5 rules × 3 owners × 2 hints = 600 cases.
  assert.equal(same, 600 - 56);
});

test("хвост 16.2: правило разметило сторону «обменом», затем владелец подтвердил пару USD → EUR — обе стороны «перевод», правило до подтверждённой владельцем пары не доходит", () => {
  // A credit-card repayment USD → EUR (two currencies): the rule «обмен» on EUR credits reaches a pair the sync confirmed…
  const side = { minor: "11000", purpose: "personal" as const, transfer: true, clientPayment: false, salary: false, owner: null,
    rule: { sphere: "exchange" as const, category: null, ruleId: "rule-exchange" }, transferMixed: true };
  assert.deepEqual(effectiveLabel({ ...side, transferByOwner: false }), { sphere: "exchange", category: null, reason: null, source: "rule" });
  // …but never one the owner confirmed or linked himself: it stays a transfer.
  assert.deepEqual(effectiveLabel({ ...side, transferByOwner: true }), { sphere: "transfer", category: null, reason: null, source: "transfer" });
  // The owner's own «обмен» still reaches it.
  assert.deepEqual(effectiveLabel({ ...side, transferByOwner: true, owner: { sphere: "exchange" } }).sphere, "exchange");
});
