// Small slice 14, item 2: runs of one sum on an account ZenMoney syncs with the bank (account, sum and currency). When each day
// has as many ZenMoney operations as statement rows, they pair day by day in a stable order (operation key against row id);
// otherwise the order-keeping alignment pairs what every best alignment shares; otherwise a question. Within one day a
// question stays only when both the operations name different payees and the rows read differently (the coordinator's
// refinement): two payouts of one employer under different names in ZenMoney and one text in the statement have nothing to
// mix up. A hand-kept account keeps slice 13's behaviour. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pairStatements } from "../../src/core/zenmoney/match.ts";

const result = (value: ReturnType<typeof pairStatements>) => ({ pairs: Object.fromEntries(value.pairs), doubts: Object.fromEntries(value.doubts) });
const op = (key: string, date: string, text: string, synced = true) => ({ key, date, minor: "-30000", currency: "RUB", text, synced });
const row = (id: string, date: string, description: string) => ({ id, date, minor: "-30000", currency: "RUB", description });

test("серия переводов: 3 за 3 дня и 3 строки — 3 связи (в те же дни и со сдвигом +1); на ручном счёте — вопросы, как в срезе 13", () => {
  const ops = (synced = true) => [op("a:out", "2026-11-01", "Перевод ZenMoney", synced), op("b:out", "2026-11-02", "Перевод ZenMoney", synced),
    op("c:out", "2026-11-03", "Перевод ZenMoney", synced)];
  const same = [row("r1", "2026-11-01", "Transfer"), row("r2", "2026-11-02", "Transfer"), row("r3", "2026-11-03", "Transfer")];
  assert.deepEqual(result(pairStatements(ops(), same)), { pairs: { "a:out": "r1", "b:out": "r2", "c:out": "r3" }, doubts: {} });
  // The bank posts every top-up a day later: per-day counts differ, the one best alignment pairs them.
  const later = [row("r1", "2026-11-02", "Transfer"), row("r2", "2026-11-03", "Transfer"), row("r3", "2026-11-04", "Transfer")];
  assert.deepEqual(result(pairStatements(ops(), later)), { pairs: { "a:out": "r1", "b:out": "r2", "c:out": "r3" }, doubts: {} });
  assert.deepEqual(result(pairStatements(ops(false), same)), { pairs: {},
    // r1 (Nov 1) is two days before c:out (Nov 3): outside its window −1…+7.
    doubts: { "a:out": ["r1", "r2", "r3"], "b:out": ["r1", "r2", "r3"], "c:out": ["r2", "r3"] } });
});

test("один день: двум разным людям и строки выписки различны — 2 вопроса; два одинаковых — 2 связи", () => {
  assert.deepEqual(result(pairStatements([op("z1", "2026-11-10", "Евгений К."), op("z2", "2026-11-10", "Мария П.")],
    [row("r1", "2026-11-10", "Internal transfer to contract 1111111111"), row("r2", "2026-11-10", "Internal transfer to contract 2222222222")])),
  { pairs: {}, doubts: { z1: ["r1", "r2"], z2: ["r1", "r2"] } });
  assert.deepEqual(result(pairStatements([op("z1", "2026-11-10", "Мария П."), op("z2", "2026-11-10", "Мария П.")],
    [row("r1", "2026-11-10", "Transfer to Maria P"), row("r2", "2026-11-10", "Transfer to Maria P")])),
  { pairs: { z1: "r1", z2: "r2" }, doubts: {} });
  // Both nameless.
  assert.deepEqual(result(pairStatements([op("z1", "2026-11-10", ""), op("z2", "2026-11-10", "")],
    [row("r1", "2026-11-10", "Bizum"), row("r2", "2026-11-10", "Bizum")])),
  { pairs: { z1: "r1", z2: "r2" }, doubts: {} });
});

test("один день: две выплаты одного работодателя с разными названиями в ZenMoney и одной строкой выписки — связи по порядку", () => {
  const pay = (key: string, text: string) => ({ ...op(key, "2026-11-15", text), minor: "8000000" });
  const line = (id: string) => ({ ...row(id, "2026-11-15", "External bank transfer PAO Bank"), minor: "8000000" });
  assert.deepEqual(result(pairStatements([pay("z1", "Зарплата за ноябрь"), pay("z2", "Перечисление отпускных")], [line("r1"), line("r2")])),
    { pairs: { z1: "r1", z2: "r2" }, doubts: {} });
});

test("3 операции и 2 строки одного дня — как в срезе 13: «дубль?» у всех трёх, не «в выписке нет»", () => {
  assert.deepEqual(result(pairStatements([op("a:out", "2026-11-05", "Перевод ZenMoney"), op("b:out", "2026-11-05", "Перевод ZenMoney"),
    op("c:out", "2026-11-05", "Перевод ZenMoney")], [row("r1", "2026-11-05", "Transfer"), row("r2", "2026-11-05", "Transfer")])),
  { pairs: {}, doubts: { "a:out": ["r1", "r2"], "b:out": ["r1", "r2"], "c:out": ["r1", "r2"] } });
});

test("уже связанная строка в сопоставление не входит: свободная строка дня берётся одна", () => {
  // The adapter passes only rows no operation took; with one row left for two operations of a day — questions.
  assert.deepEqual(result(pairStatements([op("z1", "2026-11-10", ""), op("z2", "2026-11-10", "")], [row("r2", "2026-11-10", "Bizum")])),
    { pairs: {}, doubts: { z1: ["r2"], z2: ["r2"] } });
});
