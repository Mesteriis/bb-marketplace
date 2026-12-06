// Review 3 of the K1 audit, 5: quarters filed and fixed by the installed version (b38d3f11) keep their figures — their
// list is the fixed view's, read as it is. The profile and its answers were captured with b38d3f11's code
// (fixtures/filed-b38d3f11.json: 303 I–III filed, II with its result); restored here, the answers match byte for byte.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { setup } from "../server/fixture.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/filed-b38d3f11.json", import.meta.url), "utf8")) as { answers: Record<string, string>; snapshot: string };

test("проверка 3, 5: поданные кварталы, зафиксированные установленной версией, — ответы 303 I–IV и сверки побайтно как в b38d3f11", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<unknown>;
  restore(bb.storage.database() as unknown as ImportDatabase, decode(Buffer.from(fixture.snapshot, "utf8")));
  for (const quarter of [1, 2, 3, 4]) {
    assert.equal(JSON.stringify(await call("spainTax.quarter", { year: 2026, quarter })), fixture.answers[`spainTax.quarter ${quarter}`], `303 ${quarter}`);
  }
  assert.equal(JSON.stringify(await call("spainTax.reconcile", { year: 2026 })), fixture.answers["spainTax.reconcile"]);
});
