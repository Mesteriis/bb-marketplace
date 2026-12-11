// Small slice 14, item 4: why the coordinator's Russian income forecast fell after a ZenMoney account was linked. A transfer
// from an account ZenMoney knows but Ledger has no mapping for (the owner's savings «Инвесткопилка») reaches Ledger as one
// side only, `<id>:in` on the mapped account. It is not a transfer between own accounts in Ledger (those come from confirmed
// pairs only); its label is the statement row's own, with the ZenMoney tag as a category hint. A tag whose name is an
// expense category («Прочее») turns the incoming money from income (no category, plus) into a refund of that category —
// it leaves the income. No tag, or a tag no category is named like, changes nothing. Behaviour as is; synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { flowOf } from "../../src/core/budget/flows.ts";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

type Row = { id: string; minor: string; sphere: string; category: string | null; source: string };

for (const [tag, expected] of [
  [null, [["k2", "-50000", "personal", null, "default"], ["k1", "3000000", "personal", null, "default"]]],
  ["tag-fun", [["k2", "-50000", "personal", null, "default"], ["k1", "3000000", "personal", null, "default"]]],
  ["tag-other", [["k2", "-50000", "personal", "other", "zenmoney"], ["k1", "3000000", "personal", "other", "zenmoney"]]],
] as const) {
  test(`перевод с непривязанного счёта ZenMoney: категория строки — из тега (${tag ?? "без тега"})`, async t => {
    const env = await zenmoneyServer(t);
    env.zm.account({ id: "zm-kop", title: "Инвесткопилка", type: "checking", instrument: 2, syncID: null, balance: 0 });
    env.zm.tag({ id: "tag-other", title: "Прочее" });
    await env.connect();
    await env.call("zenmoney.sync");
    // Fix 1 of the current-balance task: the first sync made a Ledger account for «Инвесткопилка»; the owner unbound it —
    // the case of this test (a side on an account Ledger does not bind) stays.
    await env.call("zenmoney.map", { zmAccount: "zm-kop", account: null });
    await env.call("zenmoney.map", { zmAccount: "zm-tb", account: env.accounts.tbank });
    const content = ["id,date,amount,currency,description", "k1,2026-11-10,30000.00,RUB,Пополнение с накопительного счёта",
      "k2,2026-11-12,-500.00,RUB,Перевод на накопительный счёт"].join("\n");
    const plan = await env.call<{ token: string }>("accounts.previewImport", { id: env.accounts.tbank, format: "csv", content });
    await env.call("accounts.applyImport", { id: env.accounts.tbank, format: "csv", content, confirmation: plan.token });
    const rows = async () => (await env.call<{ rows: Row[] }>("personal.operations", { account: env.accounts.tbank })).rows
      .map(row => [row.id, row.minor, row.sphere, row.category, row.source]);
    assert.deepEqual(await rows(), [["k2", "-50000", "personal", null, "default"], ["k1", "3000000", "personal", null, "default"]]);
    const tags = tag ? { tag: [tag] } : {};
    env.zm.transaction({ id: tx("1"), date: "2026-11-10", income: 30000, outcome: 30000, incomeAccount: "zm-tb", outcomeAccount: "zm-kop",
      incomeInstrument: 2, outcomeInstrument: 2, ...tags });
    env.zm.transaction({ id: tx("2"), date: "2026-11-12", income: 500, outcome: 500, incomeAccount: "zm-kop", outcomeAccount: "zm-tb",
      incomeInstrument: 2, outcomeInstrument: 2, ...tags });
    const counts = await env.call<{ linked: number; created: number; decisions: number }>("zenmoney.sync");
    // Small slice 20: «Инвесткопилка» is not mapped — one question «чей это счёт».
    assert.deepEqual([counts.linked, counts.created, counts.decisions], [2, 0, 1]);
    assert.deepEqual(await rows(), expected);
  });
}

test("в бюджете и прогнозе: плюс без категории — доход; плюс в расходной категории — возврат, не доход", () => {
  const types = new Map([["other", "expense" as const]]);
  const row = (category: string | null) => ({ account: "a", id: "k1", date: "2026-11-10", minor: "3000000", currency: "RUB", region: "RU" as const,
    sphere: "personal", category });
  assert.deepEqual(flowOf(row(null), types, new Set()), { side: "income", minor: 3000000n });
  assert.deepEqual(flowOf(row("other"), types, new Set()), { side: "spend", category: "other", minor: -3000000n });
});
