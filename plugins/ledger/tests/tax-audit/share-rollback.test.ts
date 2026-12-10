// Review A of the tax audit, finding 2: the owner's share of art. 109.1 RIRPF lives apart from the year's row of
// «Решения года» (entries of the tax journal), so a rollback to 1310a0e3 reads that row as before. Two copies:
// `share-new.json` — written by this build (2026: devengo, last year's net 30 000 €, share 75 %, closed; 2027: cobros,
// share 80 %); `share-after-1310a0e3.json` — the same restored by build 1310a0e3, which read 2026 closed with its decisions
// and saved 2027 by its form (withholdings 100 €), then copied. Checked by hand there (log tax-audit-a3-rollback.log).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { setup } from "../server/fixture.ts";

async function read(t: Parameters<typeof setup>[0], file: string) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-02T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  await restore(host.bb.storage.database() as never, decode(readFileSync(new URL(`./fixtures/${file}`, import.meta.url))));
  const settings = (year: number) => host.rpc("irpf.settings", { token, year }) as Promise<Record<string, unknown>>;
  const pick = ({ closed, incomeCriterion, previousNet, withholdingMinor, previousWithholdingShareBps }: Record<string, unknown>) =>
    [closed ?? false, incomeCriterion, previousNet ?? null, withholdingMinor, previousWithholdingShareBps ?? null];
  return [pick(await settings(2026)), pick(await settings(2027))];
}

test("копия новой сборки с долей: восстанавливается, решения года и доля на месте", async t => {
  assert.deepEqual(await read(t, "share-new.json"), [
    [true, "accrual", { kind: "amount", minor: "3000000" }, "0", 7500],
    [false, "cash", null, "0", 8000]]);
});

test("после отката на 1310a0e3 (её сохранение 2027 из формы) и возврата: год закрыт, удержания 100 € от старой сборки, доля не стёрта", async t => {
  assert.deepEqual(await read(t, "share-after-1310a0e3.json"), [
    [true, "accrual", { kind: "amount", minor: "3000000" }, "0", 7500],
    [false, "cash", null, "10000", 8000]]);
});
