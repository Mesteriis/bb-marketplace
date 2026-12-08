// Rates history slice through the plugin's RPC: the Bank of Russia's history state and the owner's «Обновить» (network
// substituted; only dates and the euro's code go out). A fresh profile without roubles asks nothing at its start.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

test("состояние истории ЦБ РФ: до загрузки пусто, старт без рублей в сеть не ходит; «Обновить» на пустые ответы — ошибка, ничего не охвачено", async t => {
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
  assert.deepEqual(empty, { source: "ЦБ РФ, официальный курс евро", loadedToday: false, from: null, through: null, days: 0, first: null, last: null, gaps: [], run: null });
  assert.deepEqual(asked, []);
  const view = await call("russiaTax.refreshCbrHistory");
  // Review 1: a bank that sets nothing for a whole year gives a broken answer, not the New Year holidays — the run stops with
  // its error at the first year, nothing is covered and the day is not loaded.
  assert.deepEqual(asked, ["https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=08/12/2021&date_req2=31/12/2021&VAL_NM_RQ=R01239"]);
  assert.deepEqual([view.from, view.through, view.days, view.run.trigger, view.run.error, view.loadedToday], [null, null, 0, "button",
    "08.12.2021–31.12.2021: ЦБ РФ не дал курсы за 08.12.2021–31.12.2021: ответ пуст дольше новогодних каникул.", false]);
});
