// Linked currency exchanges: a debit and a credit in another currency, both marked «Обмен валюты». The pair keeps the
// deal's rate for reference; the operations themselves count nowhere by their sphere.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { exchangeRate, exchangeRpcSchemas, type ExchangePairView } from "../../../core/personal/exchange.ts";
import type { PersonalOperation } from "../../../core/personal/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";

export const exchangePairsTable = "ledger_exchange_pairs";
export const exchangeTables = [exchangePairsTable] as const;
export const exchangeTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${exchangePairsTable} (
    from_account TEXT NOT NULL, from_id TEXT NOT NULL, to_account TEXT NOT NULL, to_id TEXT NOT NULL,
    author TEXT NOT NULL, at TEXT NOT NULL, detail TEXT NOT NULL CHECK(json_valid(detail)),
    PRIMARY KEY (from_account, from_id, to_account, to_id),
    FOREIGN KEY (from_account, from_id) REFERENCES ledger_bank_operations (account, id),
    FOREIGN KEY (to_account, to_id) REFERENCES ledger_bank_operations (account, id)
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS ${exchangePairsTable}_from ON ${exchangePairsTable} (from_account, from_id);
  CREATE UNIQUE INDEX IF NOT EXISTS ${exchangePairsTable}_to ON ${exchangePairsTable} (to_account, to_id);`;

export function verifyExchangeRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT detail FROM main.${exchangePairsTable}`).all()) requireIntegrity(parseJson(row.detail) !== null);
}

class ExchangeError extends Error {
  readonly code: "invalid" | "not_found" | "conflict";
  constructor(code: ExchangeError["code"], message: string) {
    super(message);
    this.code = code;
  }
}
type Key = { account: string; id: string };
const same = (row: PersonalOperation, key: Key) => row.account === key.account && row.id === key.id;

export function openExchanges(db: ImportDatabase, personal: { all(): Promise<PersonalOperation[]> }) {
  db.exec(exchangeTablesDdl);
  const stored = () => db.prepare(`SELECT * FROM ${exchangePairsTable} ORDER BY at, from_account, from_id`).all().map(row => ({
    from: { account: String(row.from_account), id: String(row.from_id) }, to: { account: String(row.to_account), id: String(row.to_id) },
    at: String(row.at),
  }));
  const viewOf = (rows: readonly PersonalOperation[], pair: { from: Key; to: Key; at: string }): ExchangePairView | null => {
    const from = rows.find(row => same(row, pair.from));
    const to = rows.find(row => same(row, pair.to));
    // A side no longer marked «Обмен валюты» breaks the pair: no rate is shown for money that counts again.
    if (!from || !to || from.sphere !== "exchange" || to.sphere !== "exchange") return null;
    const side = (row: PersonalOperation) => ({ account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency,
      description: row.description });
    return { from: side(from), to: side(to), rate: exchangeRate(from.minor, to.minor), at: pair.at };
  };
  return {
    /** `known` — the labelled operations the caller already read («Бюджет»), not read again. */
    async list(month?: string, known?: readonly PersonalOperation[]) {
      const rows = known ?? await personal.all();
      return { pairs: stored().flatMap(pair => viewOf(rows, pair) ?? [])
        .filter(pair => !month || pair.from.date.startsWith(month) || pair.to.date.startsWith(month)) };
    },
    async link(actor: Actor, from: Key, to: Key) {
      const rows = await personal.all();
      return registryTransaction(db, () => {
        const known = stored().find(pair => pair.from.account === from.account && pair.from.id === from.id
          && pair.to.account === to.account && pair.to.id === to.id);
        if (known) return viewOf(rows, known)!;
        const debit = rows.find(row => same(row, from));
        const credit = rows.find(row => same(row, to));
        if (!debit || !credit) throw new ExchangeError("not_found", "Операция счёта владельца не найдена.");
        if (!debit.minor.startsWith("-") || credit.minor.startsWith("-") || debit.currency === credit.currency) {
          throw new ExchangeError("invalid", "Обмен — это списание в одной валюте и поступление в другой.");
        }
        if (debit.sphere !== "exchange" || credit.sphere !== "exchange") {
          throw new ExchangeError("conflict", "Сначала отметьте обе операции как «Обмен валюты».");
        }
        // Broken pairs (a side unmarked since) give way to the new link.
        for (const pair of stored()) {
          if (viewOf(rows, pair)) continue;
          db.prepare(`DELETE FROM ${exchangePairsTable} WHERE from_account=? AND from_id=? AND to_account=? AND to_id=?`)
            .run(pair.from.account, pair.from.id, pair.to.account, pair.to.id);
        }
        if (stored().some(pair => (pair.from.account === from.account && pair.from.id === from.id) || (pair.to.account === to.account && pair.to.id === to.id))) {
          throw new ExchangeError("conflict", "Операция уже связана в другом обмене.");
        }
        const at = new Date().toISOString();
        db.prepare(`INSERT INTO ${exchangePairsTable} VALUES (?, ?, ?, ?, ?, ?, ?)`).run(from.account, from.id, to.account, to.id, actor.id, at,
          JSON.stringify({ rate: exchangeRate(debit.minor, credit.minor) }));
        return viewOf(rows, { from, to, at })!;
      });
    },
    unlink(from: Key, to: Key) {
      return registryTransaction(db, () => {
        const result = db.prepare(`DELETE FROM ${exchangePairsTable} WHERE from_account=? AND from_id=? AND to_account=? AND to_id=?`)
          .run(from.account, from.id, to.account, to.id);
        return { changed: Number((result as { changes: number | bigint }).changes) > 0 };
      });
    },
  };
}

export function registerExchanges(bb: BbPluginApi, exchanges: ReturnType<typeof openExchanges>, resolveActor: () => Actor) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof ExchangeError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(exchangeRpcSchemas), {
    "personal.linkExchange": ({ from, to }) => run(actor => exchanges.link(actor, from, to)),
    "personal.unlinkExchange": ({ from, to }) => run(() => exchanges.unlink(from, to)),
    "personal.exchanges": ({ month }) => run(() => exchanges.list(month)),
  });
}
