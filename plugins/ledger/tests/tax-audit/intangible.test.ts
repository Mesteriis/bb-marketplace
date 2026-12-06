// Tax audit № 12 (LIS art. 12.3.e via LIRPF art. 28.1; Orden 27.03.1998): the free write-off up to 300 € is for new tangible
// items; a software licence of the same group is depreciated by the table.
import assert from "node:assert/strict";
import { test } from "node:test";
import { depreciationOf, fixedAsset, type FixedAsset } from "../../src/core/irpf/assets.ts";

const base: FixedAsset = { id: "a", title: "Монитор", group: "information", inServiceOn: "2026-07-01", costMinor: "30000", isNew: true, source: null,
  review: "needs_review" };
const year = (asset: FixedAsset) => depreciationOf([asset], 2026, null).map(row => row.yearMinor);

test("U: лицензия ПО за 300 € (нематериальная) — по таблице 26 % за 184 дня: 39,32 €; оборудование за 300 € — целиком 300 €", () => {
  assert.deepEqual(year(base), ["30000"]);
  assert.deepEqual(year({ ...base, id: "lic", title: "Лицензия (бессрочная)", intangible: true }), ["3932"]);
  assert.equal(fixedAsset.safeParse({ ...base, intangible: true }).success, true);
  assert.equal(fixedAsset.safeParse(base).success, true);
});

import { setup } from "../server/fixture.ts";
test("RPC: основное средство «нематериальное» сохраняется и амортизируется по таблице", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  await call("irpf.saveAsset", { id: null, title: "Лицензия (бессрочная)", group: "information", inServiceOn: "2026-07-01", isNew: true, intangible: true,
    source: null, costMinor: "30000" });
  const view = await call<{ depreciation: { asset: { intangible?: boolean }; yearMinor: string }[] }>("irpf.deductions", { year: 2026 });
  assert.deepEqual(view.depreciation.map(row => [row.asset.intangible, row.yearMinor]), [[true, "3932"]]);
});
