// Tax audit, items 1 and 2 on a closed year (the coordinator's follow-up, item 3): a copy written by build 1310a0e3 — 2026
// closed with a foreign salary 42 000 € and the activity's loss 10 000 €, before the fixes (the base 40 000 €, the result
// 9 661,25 €, as that build counted them) — is read after the update with the same figures: a closed year is not recounted.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { setup } from "../server/fixture.ts";

const at1310a0e3 = readFileSync(new URL("./fixtures/snapshot-1310a0e3.json", import.meta.url));

test("копия 1310a0e3, 2026 закрыт до правок 1 и 2: после обновления irpf.annual — база 40 000 €, итог 9 661,25 €, как при закрытии", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-01T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  await restore(host.bb.storage.database() as never, decode(at1310a0e3));
  const annual = await host.rpc("irpf.annual", { token, year: 2026 }) as { foreign: { baseWithMinor: string }; resultMinor: string };
  assert.deepEqual([annual.foreign.baseWithMinor, annual.resultMinor], ["4000000", "966125"]);
});
