// Backups and the ECB's quotes: a copy made by 21178a18 (main before them; captured with that version's own code from a
// synthetic profile with a USD invoice and the owner's typed rate) restores — no quotes, the rate there; a new copy carries
// the quotes and restores with them; a broken quote row refuses the copy.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { ecbRatesTable } from "../../src/adapters/bb/spain-tax/ecb-rates.ts";
import { setup } from "../server/fixture.ts";
import { fxStand } from "../fx-income/fixture.ts";

const at21178a18 = readFileSync(new URL("./fixtures/snapshot-21178a18.json", import.meta.url));
const october = ["KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE",
  "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-10-29,1.113", "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-10-30,1.1172"].join("\n");

async function empty(t: Parameters<typeof setup>[0]) {
  const host = await setup(t);
  const token = await host.unlock();
  return { db: host.bb.storage.database() as any, call: (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any> };
}

test("Копия 21178a18 (до курсов ЕЦБ) восстанавливается: котировок нет, ручной курс счёта на месте", async t => {
  const older = decode(at21178a18);
  const target = await empty(t);
  assert.equal(preview(target.db, older)[ecbRatesTable] ?? 0, 0);
  await restore(target.db, older);
  assert.deepEqual((await target.call("spainTax.saleRates")).map((row: any) => [row.rate, row.source]), [["0.9050", "Banco de España, tipo vendedor"]]);
});

test("Новая копия несёт котировки ЕЦБ и восстанавливается с ними; испорченная строка отклоняет копию", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(october));
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-10-30", [{ description: "Development", minor: "360000" }]);
  await stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id });
  const db = stand.bb.storage.database() as any;
  const fresh = decode(capture(db, "2026-12-08T12:00:00.000Z", 10_000_000));
  assert.equal(preview(db, fresh)[ecbRatesTable], 2);
  const target = await empty(t);
  await restore(target.db, fresh);
  assert.deepEqual(target.db.prepare(`SELECT day FROM ${ecbRatesTable} ORDER BY day`).all().map((row: any) => row.day), ["2026-10-29", "2026-10-30"]);
  db.prepare(`UPDATE ${ecbRatesTable} SET body=json_set(body, '$.day', '2026-10-01') WHERE day='2026-10-30'`).run();
  assert.throws(() => capture(db, "2026-12-08T12:00:00.000Z", 10_000_000), /целостность/u);
});
