// «Перейти» (docs/specs/2026-12-13-ui-goto-design.md): what the owner types finds a section, an action, a client or a
// contract; the keys that open the list.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gotoItems, gotoKey, matchGoto, type GotoItem } from "../../src/ui/goto/model.ts";

const items: GotoItem[] = gotoItems({
  sections: [
    { id: "overview", title: "Обзор", area: "Обзор" }, { id: "triage", title: "Разбор", area: "Inbox" },
    { id: "accounts", title: "Банковские счета", area: "Финансы" }, { id: "close", title: "Закрытие месяца", area: "Работа и счета" },
    { id: "personal", title: "Личные финансы", area: "Финансы" }, { id: "spainTax", title: "Налоги Испании", area: "Налоги" },
  ],
  actions: [{ id: "invoice", title: "Новый счёт" }],
  clients: [{ id: "c1", title: "Synthetic Client" }, { id: "c2", title: "Учебный Клиент" }],
  contracts: [{ id: "k1", title: "SC-2026-01", clientId: "c1", client: "Synthetic Client" }],
});
const titles = (query: string) => matchGoto(items, query).map(item => item.title);

test("the list without a query: the actions, then the sections in the navigation's order", () => {
  assert.deepEqual(titles(""), ["Новый счёт", "Обзор", "Разбор", "Банковские счета", "Закрытие месяца", "Личные финансы", "Налоги Испании"]);
  assert.deepEqual(matchGoto(items, "").map(item => item.hint), ["Действие", "Обзор", "Inbox", "Финансы", "Работа и счета", "Финансы", "Налоги"]);
});

test("a title that starts with the query comes first, then a word that does, then the rest that holds it", () => {
  assert.deepEqual(titles("сч"), ["Новый счёт", "Банковские счета"]);
  assert.deepEqual(titles("фин"), ["Личные финансы"]);
  assert.deepEqual(titles("ес"), ["Закрытие месяца"]);
  assert.deepEqual(titles("НАЛ"), ["Налоги Испании"]);
});

test("ё and е are one letter; a query typed in the Latin layout is read as the Russian one", () => {
  assert.deepEqual(titles("новый счет"), ["Новый счёт"]);
  assert.deepEqual(titles("j,pjh"), ["Обзор"]);
  assert.deepEqual(titles("hfp,jh"), ["Разбор"]);
  // «\`» is «ё» in the Russian layout, which is «е» when compared.
  assert.deepEqual(titles("cx`n"), ["Новый счёт", "Банковские счета"]);
});

test("clients and contracts are found by name; a contract says whose it is", () => {
  assert.deepEqual(matchGoto(items, "synth").map(item => [item.kind, item.title, item.hint]), [
    ["client", "Synthetic Client", "Клиент"],
    ["contract", "SC-2026-01", "Договор · Synthetic Client"],
  ]);
  assert.deepEqual(titles("уче"), ["Учебный Клиент"]);
  assert.deepEqual(titles("zzz"), []);
});

test("at most twelve rows", () => {
  const many = gotoItems({ sections: [], actions: [], contracts: [], clients: Array.from({ length: 20 }, (_, index) => ({ id: `c${String(index)}`, title: `Клиент ${String(index)}` })) });
  assert.equal(matchGoto(many, "кли").length, 12);
});

test("the keys: ⌘K anywhere in Ledger, Ctrl+K outside a field; «/» unless the owner types", () => {
  const press = (key: string, change: Partial<Parameters<typeof gotoKey>[0]> = {}) => gotoKey({ key, meta: false, ctrl: false, alt: false, typing: false, ...change });
  assert.deepEqual([press("k", { meta: true }), press("K", { ctrl: true }), press("л", { meta: true }), press("k", { meta: true, typing: true })], [true, true, true, true]);
  // In a field Ctrl+K is the system's «delete to the end of the line».
  assert.equal(press("k", { ctrl: true, typing: true }), false);
  assert.deepEqual([press("/"), press("/", { typing: true }), press("k"), press("k", { meta: true, alt: true }), press("/", { ctrl: true })], [true, false, false, false, false]);
});
