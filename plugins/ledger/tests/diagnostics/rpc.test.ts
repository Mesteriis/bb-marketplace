// «Диагностика» on the real server: the owner's calls are measured at the one door they all pass, the schedules where
// they are registered, and `diagnostics.timings` lists them by name — with no input and no answer of any call.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

type Row = { name: string; count: number; totalMs: number; maxMs: number; lastMs: number; lastAt: string; failed: number };

test("the owner's calls and a refused one are listed by name with their count; the list holds names and numbers only", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-12T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  await rpc("registry.add", { token, kind: "business", id: "biz", name: "Синтетическое дело" });
  await rpc("accounts.list", { token });
  await rpc("accounts.list", { token });
  await assert.rejects(rpc("accounts.get", { token, id: "нет-такого" }));
  const { rows } = await rpc("diagnostics.timings", { token }) as { rows: Row[] };
  const by = new Map(rows.map(row => [row.name, row]));
  assert.deepEqual([by.get("accounts.list")?.count, by.get("accounts.list")?.failed], [2, 0]);
  assert.deepEqual([by.get("registry.add")?.count, by.get("registry.add")?.failed], [1, 0]);
  assert.deepEqual([by.get("accounts.get")?.count, by.get("accounts.get")?.failed], [1, 1]);
  assert.equal(by.get("accounts.list")?.lastAt, "2026-12-12T10:00:00.000Z");
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ["count", "failed", "lastAt", "lastMs", "maxMs", "name", "totalMs"]);
  const text = JSON.stringify(rows);
  assert.equal(text.includes("Синтетическое дело"), false);
  assert.equal(text.includes("нет-такого"), false);
  assert.equal(text.includes(token), false);
});

test("a run of a schedule is listed as «фон: имя»", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-12T10:00:00Z") });
  const { rpc, unlock, harness } = await setup(t);
  const token = await unlock();
  await harness.behavior.runSchedule("zenmoney-sync");
  const { rows } = await rpc("diagnostics.timings", { token }) as { rows: Row[] };
  const run = rows.find(row => row.name === "фон: zenmoney-sync");
  assert.deepEqual([run?.count, run?.failed], [1, 0]);
});

test("the list needs the owner's session with the archive right", async t => {
  const { rpc } = await setup(t);
  await assert.rejects(rpc("diagnostics.timings", { token: "no-such-token" }));
});
