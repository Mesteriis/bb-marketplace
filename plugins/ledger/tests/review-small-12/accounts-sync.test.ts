// Small slice 12 (review of small slice 11, finding 1): the owner's accounts follow the registry where the cause is — the
// registry's writes, a statement's import, a restored copy and the plugin's start — never in a read. A fresh profile's
// first «Кешфлоу» shows its rouble account; a restored copy has it with no read at all; a start with nothing to follow
// writes nothing. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import plugin from "../../server.ts";
import { setup } from "../server/fixture.ts";

type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[]; run(...args: unknown[]): unknown } };
const accounts = (db: Db) => db.prepare("SELECT id, origin, body FROM ledger_owner_accounts ORDER BY id").all();
const employmentAccount = [{ id: "employment-account", origin: "migrated",
  body: JSON.stringify({ id: "employment-account", bank: "employment-account", country: "RU", purpose: "employment",
    businessId: "business", kind: "current", currencies: ["RUB"] }) }];

async function profile(t: TestContext, dataDir?: string) {
  const host = await setup(t, dataDir);
  const token = await host.unlock();
  return { db: host.bb.storage.database() as unknown as Db & Parameters<typeof restore>[0], harness: host.harness,
    call: <T = any>(method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<T> };
}

async function rouble(call: (method: string, input?: object) => Promise<unknown>) {
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный работодатель" },
    { kind: "contract", id: "employment", clientId: "client", reference: "T-1" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "employment", contour: "employment", currency: "RUB", accountId: "employment-account" });
}

type Cashflow = { russia: { lines: { account: string }[] } };

test("свежий профиль с договором в рублях: счёт заведён записью реестра, первый же «Кешфлоу» показывает счёт РФ, второй — тот же ответ", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-08T10:00:00Z") });
  const { db, call } = await profile(t);
  await rouble(call);
  // Was: no account until a read synced it; the first «Кешфлоу» said «Нет данных о счетах», the second showed it.
  assert.deepEqual(accounts(db), employmentAccount);
  const first = await call<Cashflow>("cashflow.view");
  assert.deepEqual(first.russia.lines.map(line => line.account), ["employment-account"]);
  assert.deepEqual(await call("cashflow.view"), first);
});

test("копия main c1b6a129 (расчёт есть, счёта нет): после восстановления счёт РФ уже в базе, без единого чтения", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-08T10:00:00Z") });
  const { db, call } = await profile(t);
  const copy = decode(readFileSync(new URL("../russia-tax/fixtures/snapshot-c1b6a129.json", import.meta.url)));
  await restore(db, copy);
  // Was: [] until the first read.
  assert.deepEqual(accounts(db), employmentAccount);
  const first = await call<Cashflow>("cashflow.view");
  assert.deepEqual(first.russia.lines.map(line => line.account), ["employment-account"]);
});

test("старт на профиле, где счета уже заведены: счета прежние, старт проходит; на профиле прежней версии без счёта — заводит его", { timeout: 120_000 }, async t => {
  const first = await profile(t);
  await rouble(first.call);
  const synced = accounts(first.db);
  const again = await first.harness.lifecycle.reload(next => plugin(next));
  const reopened = again.bb.storage.database() as unknown as Db;
  assert.deepEqual(accounts(reopened), synced);
  // A profile of an earlier version: the settlement stands, its account was never made (as on main before a read).
  reopened.prepare("DELETE FROM ledger_owner_accounts").run();
  const third = await again.harness.lifecycle.reload(next => plugin(next));
  assert.deepEqual(accounts(third.bb.storage.database() as unknown as Db), employmentAccount);
});

test("замена ключа расчёта: нетронутый счёт прежнего ключа — в архив с днём замены; счёт, который владелец правил, остаётся открытым", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-08T10:00:00Z") });
  const { db, call } = await profile(t);
  await rouble(call);
  const archived = () => db.prepare("SELECT id, json_extract(body, '$.archived') AS archived, json_extract(body, '$.closedOn') AS closedOn FROM ledger_owner_accounts ORDER BY id").all()
    .map(row => ({ ...row as object }));
  // Was: «employment-account» stayed open (made at the first write, never archived by the second).
  await call("registry.setSettlement", { clientId: "client", contractId: "employment", contour: "employment", currency: "RUB", accountId: "second-account" });
  assert.deepEqual(archived(), [{ id: "employment-account", archived: 1, closedOn: "2026-12-08" }, { id: "second-account", archived: null, closedOn: null }]);
  await call("accounts.update", { id: "second-account", bank: "Учебный банк", country: "RU", purpose: "employment", businessId: "business",
    kind: "current", currencies: ["RUB"] });
  await call("registry.setSettlement", { clientId: "client", contractId: "employment", contour: "employment", currency: "RUB", accountId: "third-account" });
  assert.deepEqual(archived().map(row => [(row as { id: string }).id, (row as { archived: unknown }).archived]),
    [["employment-account", 1], ["second-account", null], ["third-account", null]]);
});
