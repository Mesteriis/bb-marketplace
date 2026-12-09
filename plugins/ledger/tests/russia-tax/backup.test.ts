// Small slice 10, backups and the stored Bank of Russia rates: a copy made by main c1b6a129 (captured with that version's
// own code from a synthetic profile with an employment contract and two payslips) restores — no rates stored, the next
// run fills them, the same ЭКОС as before (6 680,28 €); a new copy carries the rates and reads them with no network; a
// broken rate row refuses the copy. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { cbrEurRatesTable } from "../../src/adapters/bb/russia-tax/cbr-store.ts";
import type { RussiaYearView } from "../../src/core/russia-tax/contract.ts";
import { setup } from "../server/fixture.ts";
import { cbrXml } from "./cbr-bank.ts";

const atc1b6a129 = readFileSync(new URL("./fixtures/snapshot-c1b6a129.json", import.meta.url));

/** The clock and the stand-in bank, once per test. */
function world(t: TestContext) {
  const online = { value: true };
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-08T10:00:00Z") });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (!online.value) throw new TypeError("network down");
    return new Response(cbrXml(/date_req=(\d{2})\/(\d{2})\/(\d{4})/u.exec(String(url))!.slice(1).join(".")), { status: 200 });
  });
  return online;
}

async function profile(t: TestContext) {
  const host = await setup(t);
  const token = await host.unlock();
  return { db: host.bb.storage.database() as never as Parameters<typeof restore>[0] & { prepare(sql: string): { run(...v: unknown[]): unknown } },
    call: <T = any>(method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<T> };
}

test("копия c1b6a129 восстанавливается: курсов нет, листки на месте; запуск наполняет — ЭКОС 6 680,28 €, как было", { timeout: 120_000 }, async t => {
  const online = world(t);
  online.value = false;
  const target = await profile(t);
  const older = decode(atc1b6a129);
  assert.equal(preview(target.db, older)[cbrEurRatesTable] ?? 0, 0);
  await restore(target.db, older);
  const before = await target.call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([before.spain.rubMinor, before.spain.complete], ["60000000", false]);
  online.value = true;
  await target.call("russiaTax.refreshRates");
  const after = await target.call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([after.spain.eurMinor, after.spain.complete], ["668028", true]);
});

test("новая копия несёт курсы и читает их без сети; испорченная строка курса отклоняет копию", { timeout: 120_000 }, async t => {
  const online = world(t);
  const source = await profile(t);
  await restore(source.db, decode(atc1b6a129));
  await source.call("russiaTax.refreshRates");
  const fresh = decode(capture(source.db, "2026-12-08T12:00:00.000Z", 10_000_000));
  assert.equal(preview(source.db, fresh)[cbrEurRatesTable], 2);
  online.value = false;
  const target = await profile(t);
  await restore(target.db, fresh);
  const view = await target.call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([view.spain.eurMinor, view.spain.complete], ["668028", true]);

  source.db.prepare(`UPDATE ${cbrEurRatesTable} SET body=json_set(body, '$.day', '2026-01-01')`).run();
  assert.throws(() => capture(source.db, "2026-12-08T12:00:00.000Z", 10_000_000), /целостность/u);
});
