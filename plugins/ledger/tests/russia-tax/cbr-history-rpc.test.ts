// Rates history slice through the plugin's RPC: the Bank of Russia's history state and the owner's «Обновить» (network
// substituted; only dates and the euro's code go out). A fresh profile without roubles asks nothing at its start.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

test("состояние истории ЦБ РФ: до загрузки пусто, старт без рублей в сеть не ходит; «Обновить» — пять лет по годам", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-08T09:00:00Z") });
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (target: string) => {
    asked.push(String(target));
    const params = new URL(String(target)).searchParams;
    const dotted = (text: string | null) => (text ?? "").replaceAll("/", ".");
    return new Response(`<?xml version="1.0" encoding="windows-1251"?><ValCurs ID="R01239" DateRange1="${dotted(params.get("date_req1"))}" `
      + `DateRange2="${dotted(params.get("date_req2"))}" name="Foreign Currency Market Dynamic"></ValCurs>`, { status: 200 });
  });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string) => host.rpc(method, { token }) as Promise<any>;
  const empty = await call("russiaTax.cbrHistory");
  assert.deepEqual(empty, { source: "ЦБ РФ, официальный курс евро", loadedToday: false, from: null, through: null, days: 0, first: null, last: null, run: null });
  assert.deepEqual(asked, []);
  const view = await call("russiaTax.refreshCbrHistory");
  assert.equal(asked.length, 6);
  assert.equal(asked[0], "https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=08/12/2021&date_req2=31/12/2021&VAL_NM_RQ=R01239");
  // No records at all (a stand-in that sets nothing): the span is covered through yesterday — today has no rate set yet.
  assert.deepEqual([view.from, view.through, view.days, view.run.trigger, view.run.error, view.loadedToday], ["2021-12-08", "2026-12-07", 0, "button", null, true]);
});
