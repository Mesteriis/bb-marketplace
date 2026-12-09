// Backups and the owner's rates of invoices in another currency (fx income): a copy made by 1a9eb92d (main before the
// rates; captured with that version's own code from a synthetic profile with a USD invoice and a quick action run)
// restores into an empty profile — no rates, the invoice there; a new copy carries a rate and restores with it; a broken
// rate row refuses the copy.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { capture, decode, initializeBackupProfile, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { spainSaleRatesTable } from "../../src/adapters/bb/spain-tax/sale-rates.ts";
import { setup } from "../server/fixture.ts";
import { fxStand } from "./fixture.ts";

const at1a9eb92d = readFileSync(new URL("./fixtures/snapshot-1a9eb92d.json", import.meta.url));
type Db = { prepare(sql: string): { run(...values: unknown[]): unknown }; exec(sql: string): void };

async function emptyProfile(t: Parameters<typeof setup>[0]) {
  const host = await setup(t);
  const token = await host.unlock();
  return { db: host.bb.storage.database() as unknown as Db & Parameters<typeof restore>[0],
    call: (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any> };
}

test("Копия 1a9eb92d (до курсов) восстанавливается в пустой профиль: курсов нет, счёт в USD на месте", { timeout: 120_000 }, async t => {
  const older = decode(at1a9eb92d);
  const target = await emptyProfile(t);
  assert.equal(preview(target.db, older)[spainSaleRatesTable] ?? 0, 0);
  await restore(target.db, older);
  assert.deepEqual(await target.call("spainTax.saleRates"), []);
  const invoices = await target.call("invoices.list", { clientId: "devco", contractId: "devco" });
  assert.deepEqual(invoices.map((row: any) => [row.currency, row.totalMinor, row.state]), [["USD", "360000", "issued"]]);
});

test("Новая копия несёт курс счёта и восстанавливается с ним; испорченная строка курса отклоняет копию", { timeout: 120_000 }, async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }], "2026-10");
  const rate = { invoiceId: invoice.id, rate: "0.9050", on: "2026-11-03", source: "Banco de España, tipo vendedor" };
  await stand.call("spainTax.setSaleRate", rate);
  const db = stand.bb.storage.database() as unknown as Db & Parameters<typeof capture>[0];
  const fresh = decode(capture(db, "2026-12-08T12:00:00.000Z", 10_000_000));
  assert.equal(preview(db, fresh)[spainSaleRatesTable], 1);
  const target = await emptyProfile(t);
  await restore(target.db, fresh);
  assert.deepEqual(await target.call("spainTax.saleRates"), [rate]);
  // A separate profile (the backup host's): its schema made from this one takes the copy with the rate, and the older copy.
  for (const [copy, rates] of [[fresh, 1], [decode(at1a9eb92d), 0]] as const) {
    const separate = new DatabaseSync(":memory:");
    t.after(() => separate.close());
    initializeBackupProfile(db, separate as never);
    await restore(separate as never, copy);
    assert.equal(separate.prepare(`SELECT count(*) AS total FROM ${spainSaleRatesTable}`).get()?.total, rates);
  }

  db.prepare(`UPDATE ${spainSaleRatesTable} SET body=json_set(body, '$.invoiceId', 'manual:other')`).run();
  assert.throws(() => capture(db, "2026-12-08T12:00:00.000Z", 10_000_000), /целостность/u);
});
