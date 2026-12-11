// Review of K3d-3 (the coordinator's probe): Ledger's time zone — the business card's — is read again when the registry
// changes and after a restore, not only at the start. At 23:30 in Madrid (22:30 UTC) the day is the 9th; the fallback zone
// (Europe/Moscow) would say the 10th. A restore into an empty profile, a first zone on the business card and a changed
// zone give at once the day a restart would. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { capture, decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import plugin from "../../server.ts";
import { setup } from "../server/fixture.ts";
import { settlementStand } from "../settlements/fixture.ts";

const night = "2026-12-09T22:30:00Z";
const business = { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" };
const day = async (call: (method: string, input?: object) => Promise<unknown>) => (await call("periods.view") as { today: string }).today;

test("пояс Ledger: карточка деятельности получила пояс — день сразу по нему; пояс сменился — тоже", async t => {
  const s = await settlementStand(t, [], night);
  assert.equal(await day(s.call), "2026-12-10", "запасной пояс (Москва)");
  await s.call("registry.update", { ...business, timeZone: "Europe/Madrid" });
  assert.equal(await day(s.call), "2026-12-09", "пояс Мадрида на карточке");
  await s.call("registry.update", { ...business, timeZone: "Asia/Tokyo" });
  assert.equal(await day(s.call), "2026-12-10", "пояс сменился на Токио");
});

test("пояс Ledger: восстановление в пустой профиль в 23:30 по Мадриду — день тот же, что после перезапуска", async t => {
  const s = await settlementStand(t, [], night);
  await s.call("registry.update", { ...business, timeZone: "Europe/Madrid" });
  const copy = decode(capture(s.bb.storage.database() as unknown as ImportDatabase, night, 1e9));
  const host = await setup(t);
  const token = await host.unlock();
  await restore(host.bb.storage.database() as unknown as ImportDatabase, copy);
  const restoredCall = (method: string, input: object = {}) => host.rpc(method, { token, ...input });
  assert.equal(await day(restoredCall), "2026-12-09", "сразу после восстановления");
  const answers = async (call: typeof restoredCall) => {
    const out: string[] = [];
    for (const [method, input] of [["periods.view", {}], ["budget.card", {}], ["budget.month", {}], ["forecast.card", {}], ["cashflow.view", {}],
      ["irpf.annual", { year: 2026 }], ["irpf.rules", {}], ["spainTax.quarter", { year: 2026, quarter: 4 }],
      // Tails of K3, move 2: the readers that took the zone at the start — time, the meetings' queue, the workspace's activity.
      ["time.calendar", { view: "today" }], ["time.meetingQueue", { month: "2026-12" }], ["workspace.activity", {}]] as const) {
      out.push(JSON.stringify(await call(method, input).catch((error: Error) => ({ error: error.message }))).replace(/acct-[0-9a-f]{8}/gu, "acct"));
    }
    return out;
  };
  const restored = await answers(restoredCall);
  // The calendar's day and the queue's zone right after the restore are Madrid's, as after a restart.
  assert.match(restored[8], /2026-12-09/u, "календарь времени: сегодня — 09.12");
  assert.match(restored[9], /"timeZone":"Europe\/Madrid"/u, "очередь встреч: пояс Мадрида");
  const started = await host.harness.lifecycle.reload(next => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  const response = await started.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" });
  const { token: again } = await response.json() as { token: string };
  const restartedCall = (method: string, input: object = {}) => started.harness.behavior.callRpc(method, { token: again, ...input });
  assert.equal(await day(restartedCall), "2026-12-09", "после перезапуска");
  assert.deepEqual(await answers(restartedCall), restored);
});
