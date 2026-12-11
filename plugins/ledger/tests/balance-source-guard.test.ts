// The owner's word (11.12.2026): «учётное ядро делали именно для того, чтобы был один источник истины». An account's
// balance comes from the core of the current balance (`core/accounts/current.ts`) assembled in one place
// (`adapters/bb/accounts/current.ts`); every screen and calculation takes it there. Only the files listed here may read the
// stored statement balances (`ledger_account_balances`, the store's `balances()`) or call the core's assembly; a new file
// doing so fails this test. Each one says why it is no second source of an account's balance.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { moneyAccounts } from "../src/adapters/bb/accounts/current.ts";
import type { AccountStore } from "../src/adapters/bb/accounts/store.ts";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const allowed: Record<string, string> = {
  // The core of the current balance: the statement plus what came after, or ZenMoney's.
  "src/core/accounts/current.ts": "the core",
  // Its one assembly: the stored statement balances, ZenMoney's facts, the core.
  "src/adapters/bb/accounts/current.ts": "the assembly",
  // The statement import writes the balances and the table's own reader the assembly calls.
  "src/adapters/bb/accounts/store.ts": "the statement import's writes and the stored rows' reader",
  "src/adapters/bb/accounts/schema.ts": "the table's definition",
  // A cash count writes the wallet's balance (wallets are counted, not summed).
  "src/adapters/bb/accounts/cash.ts": "the wallet count's write",
  // Copies of the table, not its figures.
  "src/adapters/bb/backup/history.ts": "the backup's table list",
  // Which currencies exist, for the exchange rates — no amount.
  "src/adapters/bb/spain-tax/ecb-history.ts": "currencies only",
  "src/adapters/bb/russia-tax/cbr-history.ts": "currencies only",
};
// Any receiver's `.balances()` (`accountStore.balances()`, `deps.accounts.balances()`), a `balances` taken out of the
// accounts by destructuring, the table, the core's assembly (review of 6fd32df9).
const reads = new RegExp([
  "ledger_account_balances", "accountBalancesTable", String.raw`\.balances\(`, String.raw`\{[^{}]*\bbalances\b[^{}]*\}\s*=\s*[\w.]*[Aa]ccount`,
  String.raw`\bcurrentBalances\(\{`, String.raw`\bcurrentStatementRows\(`,
].join("|"), "u");

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test("остаток счёта — один источник: сохранённые остатки выписок и сборку остатка трогают только перечисленные файлы", () => {
  const files = [...sources(join(pluginRoot, "src")), join(pluginRoot, "server.ts")]
    .map(path => ({ name: relative(pluginRoot, path).split(sep).join("/"), text: readFileSync(path, "utf8") }));
  const found = files.filter(file => reads.test(file.text)).map(file => file.name).sort();
  assert.deepEqual(found, Object.keys(allowed).sort());
});

test("страж ловит обходы: accountStore.balances(), деструктуризацию { balances } из счетов", () => {
  for (const text of ["const rows = accountStore.balances();", "const rows = deps.accounts.balances();",
    "const { views, balances } = deps.accounts;", "const { balances } = accountStore;"]) assert.equal(reads.test(text), true, text);
  for (const text of ["deps.balances.assemble(views)", "const { balances, problems } = summary;"]) assert.equal(reads.test(text), false, text);
});

// The consumers get a port without the stored statement balances: `balances()` is not on it.
test("потребители получают счета без balances(): порт moneyAccounts и server.ts отдаёт им только его", () => {
  const store = { views: () => [], balances: () => { throw new Error("read"); }, find: () => null, recordBalances: () => {} } as unknown as AccountStore;
  const port = moneyAccounts(store, { rows: () => [] } as never);
  assert.deepEqual(Object.keys(port).sort(), ["currentBalances", "find", "recordBalances", "views"]);
  assert.deepEqual(port.currentBalances(), []);
  const server = readFileSync(join(pluginRoot, "server.ts"), "utf8");
  assert.match(server, /const money = moneyAccounts\(accounts, accountBalances\);/u);
  assert.doesNotMatch(server, /\.\.\.accounts\b/u);
});
