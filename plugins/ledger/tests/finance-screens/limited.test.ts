import assert from "node:assert/strict";
import { test } from "node:test";
import { mapLimited } from "../../src/adapters/bb/finance-screens/limited.ts";

test("запросы идут параллельно, не больше заданного числа сразу, результаты в исходном порядке", async () => {
  let running = 0;
  let peak = 0;
  const started: number[] = [];
  const result = await mapLimited([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 4, async month => {
    started.push(month);
    running++;
    peak = Math.max(peak, running);
    await new Promise(resolve => setTimeout(resolve, 13 - month));
    running--;
    return `2026-${String(month).padStart(2, "0")}`;
  });
  assert.equal(peak, 4);
  assert.deepEqual(started.slice(0, 4), [1, 2, 3, 4]);
  assert.deepEqual(result, ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
    "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
});

test("ошибка одного запроса отклоняет всё и новых запросов не начинает", async () => {
  const started: number[] = [];
  await assert.rejects(mapLimited([1, 2, 3, 4, 5], 2, async value => {
    started.push(value);
    if (value === 2) throw new Error("Отказ месяца 2");
    await new Promise(resolve => setTimeout(resolve, 5));
    return value;
  }), { message: "Отказ месяца 2" });
  assert.deepEqual(started, [1, 2]);
});
