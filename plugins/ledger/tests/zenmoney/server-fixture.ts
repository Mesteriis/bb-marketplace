import type { TestContext } from "node:test";
import { fakeVault } from "../jira/fake.ts";
import { setup } from "../server/fixture.ts";
import { createFakeZenmoney, fakeApp, seedFakeZenmoney } from "./fake.ts";

export const callbackRoute = "/zenmoney/callback";

/** The Ledger server with a fake Credential Vault and a synthetic ZenMoney behind global fetch; the owner's accounts exist. */
export async function zenmoneyServer(t: TestContext, options: { expiresIn?: number; seed?: boolean } = {}) {
  const zm = createFakeZenmoney({ expiresIn: options.expiresIn });
  if (options.seed !== false) seedFakeZenmoney(zm);
  t.mock.method(globalThis, "fetch", zm.fetch());
  const env = await setup(t);
  const vault = fakeVault(env.harness);
  const token = await env.unlock();
  const call = <T = unknown>(method: string, input: object = {}) => env.rpc(method, { token, ...input }) as Promise<T>;
  const storage = env.bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const accounts = {
    bbva: (await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Синтетический Владелец", country: "ES", purpose: "personal",
      kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } })).id,
    revolut: (await call<{ id: string }>("accounts.create", { bank: "Revolut", holder: "Синтетический Владелец", country: "LT",
      purpose: "personal", kind: "current", currencies: ["EUR", "USD"],
      requisites: { scheme: "sepa", iban: "LT43325000012345678901", bic: "REVOLT21" } })).id,
    tbank: (await call<{ id: string }>("accounts.create", { bank: "Т-Банк", holder: "Синтетический Владелец", country: "RU",
      purpose: "personal", kind: "current", currencies: ["RUB"],
      requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
        inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" } })).id,
  };
  async function connect() {
    await call("zenmoney.saveApp", { consumerKey: fakeApp.key, consumerSecret: fakeApp.secret });
    const { url } = await call<{ url: string }>("zenmoney.connect");
    const back = zm.authorize(url);
    return env.harness.behavior.fetchHttp("GET", `${callbackRoute}${back.search}`);
  }
  const operations = (account: string) => db.prepare("SELECT id, date, minor, currency, description FROM ledger_bank_operations WHERE account=? ORDER BY date, id")
    .all(account).map(row => ({ ...row }));
  return { ...env, zm, vault, token, call, db, accounts, connect, operations };
}

