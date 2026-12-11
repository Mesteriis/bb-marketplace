// Exchange deals (small slice 18; docs/specs/2026-12-09-exchange-deal-design.md): debits «Обмен валюты» in one currency,
// credits in another — operations, or expected ones a statement closes. A deal's operations are listed apart (one
// operation, one deal or pair) and take the sphere «Обмен валюты» from it (personal/service.ts). The pairs of
// `personal.linkExchange` are read as deals of one debit and one credit; their table and answers stay as they were.
// Closing an expected credit is a write: after operations are stored (`settle`, beside the labelling of new operations)
// and when a deal is made; a read only computes the owner's questions.
import { randomUUID } from "node:crypto";
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { accountTitle, type AccountView } from "../../../core/accounts/model.ts";
import type { PersonalOperation } from "../../../core/personal/contract.ts";
import { exchangeMonth } from "../../../core/personal/exchange.ts";
import { closingCandidates, dealRate, exchangeDealRpcSchemas, expectedClosing, expectedMonth, type CandidateOperation, type ExchangeDealView } from "../../../core/personal/exchange-deal.ts";
import { regionOf } from "../../../core/personal/summary.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { inWindow } from "../../../core/zenmoney/match.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { exchangePairsTable } from "./exchange.ts";

export const exchangeDealsTable = "ledger_exchange_deals";
export const exchangeDealOperationsTable = "ledger_exchange_deal_operations";
export const exchangeDealTables = [exchangeDealsTable, exchangeDealOperationsTable] as const;
export const exchangeDealTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${exchangeDealsTable} (
    id TEXT PRIMARY KEY, author TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${exchangeDealOperationsTable} (
    account TEXT NOT NULL, id TEXT NOT NULL, deal TEXT NOT NULL REFERENCES ${exchangeDealsTable} (id) ON DELETE CASCADE,
    side TEXT NOT NULL CHECK(side IN ('out', 'in')),
    PRIMARY KEY (account, id)
  ) STRICT;`;

const key = z.strictObject({ account: z.string(), id: z.string() });
const dealBody = z.strictObject({
  on: z.iso.date(), debits: key.array().min(1),
  credits: z.discriminatedUnion("kind", [
    key.extend({ kind: z.literal("operation"), closed: z.strictObject({ expected: z.string(), at: z.iso.datetime() }).optional() }),
    z.strictObject({ kind: z.literal("expected"), id: z.string(), account: z.string(), minor: z.string(), currency: z.string() }),
  ]).array().min(1),
});
type DealBody = z.output<typeof dealBody>;
type Key = { account: string; id: string };

export function verifyExchangeDealRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT body FROM main.${exchangeDealsTable}`).all()) requireIntegrity(dealBody.safeParse(parseJson(row.body)).success);
}

export class ExchangeDealError extends Error {
  readonly code: "invalid" | "not_found" | "conflict";
  constructor(code: ExchangeDealError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const keyOf = (account: string, id: string) => `${account}\u0000${id}`;
const sameKey = (a: Key, b: Key) => a.account === b.account && a.id === b.id;

export function openExchangeDeals(db: ImportDatabase, deps: {
  /** `all` — the labelled operations as «Личные финансы» count them; `labelled` — the same now, without the payroll's
   * salary (the write step of closing cannot wait for the payslips: salary goes to an employment account). */
  personal: { all(): Promise<PersonalOperation[]>; labelled(): PersonalOperation[] };
  accounts: { views(): AccountView[] };
  /** Both sides of every transfer between the owner's accounts suggested now (keys «account\u0000id»). */
  transferSides?(): ReadonlySet<string>;
  /**
   * Both sides of every confirmed transfer (small slice 16.2): one the owner labelled «обмен» is an exchange in the sphere,
   * but no deal takes it — not offered, not accepted, not closing an expected credit.
   */
  confirmedSides?(): ReadonlySet<string>;
  journal(actor: string, action: string, detail: unknown): void;
}) {
  db.exec(exchangeDealTablesDdl);
  const tableExists = (name: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

  function stored() {
    return db.prepare(`SELECT id, at, body FROM ${exchangeDealsTable} ORDER BY at, id`).all()
      .map(row => ({ id: String(row.id), at: String(row.at), body: dealBody.parse(JSON.parse(String(row.body))) }));
  }
  function pairs() {
    return tableExists(exchangePairsTable) ? db.prepare(`SELECT * FROM ${exchangePairsTable} ORDER BY at, from_account, from_id`).all().map(row => ({
      from: { account: String(row.from_account), id: String(row.from_id) }, to: { account: String(row.to_account), id: String(row.to_id) },
    })) : [];
  }
  /** Operations a deal or a pair holds: never in two. */
  function taken() {
    const keys = new Set(db.prepare(`SELECT account, id FROM ${exchangeDealOperationsTable}`).all().map(row => keyOf(String(row.account), String(row.id))));
    for (const pair of pairs()) { keys.add(keyOf(pair.from.account, pair.from.id)); keys.add(keyOf(pair.to.account, pair.to.id)); }
    return keys;
  }
  function operations(): CandidateOperation[] {
    return db.prepare("SELECT account, id, date, minor, currency FROM ledger_bank_operations").all().map(row => ({
      account: String(row.account), id: String(row.id), date: String(row.date), minor: String(row.minor), currency: String(row.currency) }));
  }
  /** Accounts of an employment settlement: their credits are the payroll's (salary), never an exchange's. */
  function salaryAccounts() {
    return new Set(tableExists("ledger_registry_records") ? db.prepare(`SELECT json_extract(body, '$.accountId') AS account FROM ledger_registry_records
      WHERE kind='settlement' AND json_extract(body, '$.contour')='employment'`).all().map(row => String(row.account)) : []);
  }
  /** The credits that may close an expected one: `closingCandidates` over the transfers and salary accounts known now. */
  function candidatesFrom(rows: readonly PersonalOperation[]): CandidateOperation[] {
    const confirmed = deps.confirmedSides?.() ?? new Set<string>();
    return closingCandidates(rows, { transfers: new Set([...deps.transferSides?.() ?? [], ...confirmed]), salary: salaryAccounts() });
  }
  /** The last day of the account's statement rows (not brought by ZenMoney): how far the statement covers. */
  function lastStatementDay(account: string) {
    const value = db.prepare("SELECT max(date) AS last FROM ledger_bank_operations WHERE account=? AND id NOT LIKE 'zm:%'").get(account)?.last;
    return typeof value === "string" ? value : null;
  }
  const write = (id: string, body: DealBody) => db.prepare(`UPDATE ${exchangeDealsTable} SET body=? WHERE id=?`).run(JSON.stringify(body), id);
  const member = (deal: string, row: Key, side: "out" | "in") =>
    db.prepare(`INSERT INTO ${exchangeDealOperationsTable} (account, id, deal, side) VALUES (?, ?, ?, ?)`).run(row.account, row.id, deal, side);

  /** Replaces the expected credit by the operation; the journal says so. Inside the caller's transaction. */
  function close(actor: string, deal: { id: string; body: DealBody }, expected: string, operation: Key) {
    const at = new Date().toISOString();
    const body = { ...deal.body, credits: deal.body.credits.map(credit => credit.kind === "expected" && credit.id === expected
      ? { kind: "operation" as const, account: operation.account, id: operation.id, closed: { expected, at } } : credit) };
    write(deal.id, body);
    member(deal.id, operation, "in");
    deps.journal(actor, "exchange.close", { deal: deal.id, expected, operation });
    return body;
  }

  /** Closes every expected credit the rule closes by itself (one free operation of its sum in the window). */
  function settleAll(actor: string) {
    let closed = 0;
    const all = candidatesFrom(deps.personal.labelled());
    for (const deal of stored()) {
      let body = deal.body;
      for (const credit of deal.body.credits) {
        if (credit.kind !== "expected") continue;
        const decision = expectedClosing({ ...credit, on: body.on }, all, taken(), lastStatementDay(credit.account));
        if (decision.kind !== "close") continue;
        body = close(actor, { id: deal.id, body }, credit.id, decision.operation);
        closed++;
      }
    }
    return closed;
  }

  const views = () => new Map(deps.accounts.views().map(view => [view.id, view]));

  /**
   * The expected credits not yet closed, each with `awaiting` (review of small slice 18, item 2): a candidate already
   * «обмен» counts in «пришло», so the expected one waits for the owner's answer apart, out of «ожидается».
   */
  function openExpected(rows: readonly PersonalOperation[], known: Map<string, AccountView>) {
    const byKey = new Map(rows.map(row => [keyOf(row.account, row.id), row]));
    const all = candidatesFrom(rows);
    const held = taken();
    return stored().flatMap(deal => deal.body.credits.flatMap(credit => {
      if (credit.kind !== "expected") return [];
      const decision = expectedClosing({ ...credit, on: deal.body.on }, all, held, lastStatementDay(credit.account));
      const options = decision.kind === "close" ? [decision.operation] : decision.kind === "question" ? decision.candidates : [];
      return [{ ...credit, deal: deal.id, on: deal.body.on, region: regionOf(known.get(credit.account)?.country ?? "ES"),
        title: titleOf(known, credit.account), awaiting: options.some(row => byKey.get(keyOf(row.account, row.id))?.sphere === "exchange"),
        // The statement covers the window and nothing closed it (recheck 3 of small slice 18): the month's totals show it as
        // waiting for the owner's answer, not «ожидается» beside the credit that may be it.
        missing: decision.kind === "question" && decision.reason === "missing" }];
    }));
  }
  const titleOf = (known: Map<string, AccountView>, account: string) => { const view = known.get(account); return view ? accountTitle(view) : account; };

  function viewOf(deal: { id: string; body: DealBody; pair?: boolean }, rows: Map<string, PersonalOperation>, known: Map<string, AccountView>,
    all: CandidateOperation[], held: Set<string>, descriptions: Map<string, string>): ExchangeDealView | null {
    const side = (row: Key) => {
      const operation = rows.get(keyOf(row.account, row.id));
      return operation ? { account: operation.account, id: operation.id, date: operation.date, minor: operation.minor, currency: operation.currency,
        description: operation.description, accountTitle: operation.accountTitle } : null;
    };
    const debits = deal.body.debits.map(side);
    if (debits.some(row => !row)) return null;
    const credits: ExchangeDealView["credits"] = [];
    const questions: ExchangeDealView["questions"] = [];
    for (const credit of deal.body.credits) {
      if (credit.kind === "operation") {
        const operation = side(credit);
        if (!operation) return null;
        credits.push({ kind: "operation", ...operation, closed: Boolean(credit.closed) });
        continue;
      }
      const decision = expectedClosing({ ...credit, on: deal.body.on }, all, held, lastStatementDay(credit.account));
      // Review of small slice 18, item 2: a candidate already «обмен» counts in «пришло»; until the owner answers, the
      // expected credit stands apart («ждёт вашего ответа»), out of «ожидается», the forecast and the balance's mark.
      const options = decision.kind === "close" ? [decision.operation] : decision.kind === "question" ? decision.candidates : [];
      const awaiting = options.some(row => rows.get(keyOf(row.account, row.id))?.sphere === "exchange");
      credits.push({ kind: "expected", id: credit.id, account: credit.account, accountTitle: titleOf(known, credit.account), minor: credit.minor,
        currency: credit.currency, awaiting });
      const candidate = (row: CandidateOperation) => ({ account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency,
        description: descriptions.get(keyOf(row.account, row.id)) ?? "" });
      if (decision.kind === "close") questions.push({ expected: credit.id, reason: "one", candidates: [candidate(decision.operation)] });
      else if (decision.kind === "question") questions.push({ expected: credit.id, reason: decision.reason,
        candidates: [...decision.candidates].sort((x, y) => x.date.localeCompare(y.date) || x.account.localeCompare(y.account) || x.id.localeCompare(y.id)).map(candidate) });
    }
    const minors = credits.map(row => row.minor);
    return { id: deal.id, on: deal.body.on, rate: dealRate(debits.map(row => row!.minor), minors), pair: Boolean(deal.pair),
      state: credits.some(row => row.kind === "expected") ? "expected" : "closed", debits: debits as ExchangeDealView["debits"], credits, questions };
  }

  async function read() {
    const labelled = await deps.personal.all();
    const rows = new Map(labelled.map(row => [keyOf(row.account, row.id), row]));
    const descriptions = new Map(db.prepare("SELECT account, id, description FROM ledger_bank_operations").all()
      .map(row => [keyOf(String(row.account), String(row.id)), String(row.description)]));
    return { labelled, rows, known: views(), all: candidatesFrom(labelled), held: taken(), descriptions };
  }
  function find(id: string) {
    const deal = stored().find(row => row.id === id);
    if (!deal) throw new ExchangeDealError("not_found", "Сделка обмена не найдена.");
    return deal;
  }
  async function viewById(id: string) {
    const facts = await read();
    return viewOf(find(id), facts.rows, facts.known, facts.all, facts.held, facts.descriptions)!;
  }

  /** The account of an expected credit: open, the owner's for personal money, in the credits' currency. */
  function expectedAccount(known: Map<string, AccountView>, account: string, currency: string | null, debitCurrency: string) {
    const view = known.get(account);
    if (!view) throw new ExchangeDealError("not_found", "Счёт ожидаемого поступления не найден.");
    if (view.closedOn) throw new ExchangeDealError("invalid", "Счёт ожидаемого поступления закрыт.");
    // Review of small slice 18, item 4: a wallet's money is written at once by its own operation, never expected.
    if (view.kind === "cash") throw new ExchangeDealError("invalid", "Ожидаемое поступление обмена — не на кошелёк наличных: наличные записываются сразу операцией кошелька.");
    if (view.purpose !== "personal") throw new ExchangeDealError("invalid", "Ожидаемое поступление обмена — только на личный счёт: обмен — личные деньги, счёт деятельности autónomo в сделку не входит.");
    const chosen = currency ?? (view.currencies.filter(code => code !== debitCurrency).length === 1 ? view.currencies.find(code => code !== debitCurrency)! : null);
    if (!chosen) throw new ExchangeDealError("invalid", "У счёта несколько валют: сначала добавьте пришедшее поступление, валюта сделки возьмётся из него.");
    if (!view.currencies.includes(chosen)) throw new ExchangeDealError("invalid", `Счёт ожидаемого поступления не ведёт ${chosen}.`);
    if (chosen === debitCurrency) throw new ExchangeDealError("invalid", "Обмен — это списание в одной валюте и поступление в другой.");
    return chosen;
  }

  return {
    settle: () => registryTransaction(db, () => settleAll("ledger")),

    async list(month?: string) {
      const facts = await read();
      const every: { id: string; pair?: boolean; body: DealBody }[] = [...stored(), ...pairs().map(pair => ({ id: `pair:${pair.from.account}:${pair.from.id}`, pair: true,
        body: { on: facts.rows.get(keyOf(pair.from.account, pair.from.id))?.date ?? "1970-01-01", debits: [pair.from],
          credits: [{ kind: "operation" as const, ...pair.to }] } as DealBody }))];
      const deals = every.flatMap(deal => {
          const view = viewOf(deal, facts.rows, facts.known, facts.all, facts.held, facts.descriptions);
          // A pair whose side is no longer «Обмен валюты» is broken (as `personal.exchanges`).
          const sides = [...view?.debits ?? [], ...view?.credits.flatMap(row => row.kind === "operation" ? [row] : []) ?? []];
          if (!view || (deal.pair && sides.some(row => facts.rows.get(keyOf(row.account, row.id))?.sphere !== "exchange"))) return [];
          return [view];
        })
        .filter(view => !month || view.on.startsWith(month) || [...view.debits, ...view.credits].some(row => "date" in row && row.date.startsWith(month)));
      const pending = openExpected(facts.labelled, facts.known);
      const open = pending.filter(row => !row.awaiting);
      const byAccount = new Map<string, { account: string; minor: string; currency: string }>();
      for (const row of open) {
        const id = keyOf(row.account, row.currency);
        const before = byAccount.get(id);
        byAccount.set(id, { account: row.account, currency: row.currency, minor: (BigInt(before?.minor ?? "0") + BigInt(row.minor)).toString() });
      }
      let totals = null;
      if (month) {
        const done = exchangeMonth(month, facts.labelled);
        const waiting = expectedMonth(month, open.filter(row => !row.missing));
        const answer = expectedMonth(month, pending.filter(row => row.awaiting || row.missing));
        const region = (name: "ES" | "RU") => ({ currency: done[name].currency, outMinor: done[name].outMinor, inMinor: done[name].inMinor,
          expectedMinor: waiting[name], awaitingMinor: answer[name] });
        totals = { ES: region("ES"), RU: region("RU") };
      }
      const accounts = [...facts.known.values()].filter(view => view.purpose === "personal" && !view.closedOn && !view.archived && view.kind !== "cash")
        .map(view => ({ id: view.id, title: accountTitle(view), currencies: [...view.currencies] })).sort((a, b) => a.title.localeCompare(b.title, "ru"));
      return { deals, month: totals, expectedByAccount: [...byAccount.values()].sort((a, b) => a.account.localeCompare(b.account)), accounts };
    },

    async create(actor: Actor, input: { debits: Key[]; credits: Key[]; expected: { account: string; minor: string }[] }) {
      const facts = await read();
      const confirmed = deps.confirmedSides?.() ?? new Set<string>();
      const known = (row: Key) => {
        const operation = facts.rows.get(keyOf(row.account, row.id));
        if (!operation) throw new ExchangeDealError("not_found", "Операция счёта владельца не найдена.");
        if (operation.sphere !== "exchange") throw new ExchangeDealError("conflict", "Сначала отметьте операции сделки как «Обмен валюты».");
        if (confirmed.has(keyOf(row.account, row.id))) throw new ExchangeDealError("conflict", "Сторона перевода между своими счетами в сделку не берётся.");
        return operation;
      };
      const debits = input.debits.map(known);
      const credits = input.credits.map(known);
      const debitCurrency = debits[0]!.currency;
      if (debits.some(row => !row.minor.startsWith("-") || row.currency !== debitCurrency)) {
        throw new ExchangeDealError("invalid", "Списания сделки — расходы в одной валюте.");
      }
      if (credits.some(row => row.minor.startsWith("-") || row.minor === "0" || row.currency === debitCurrency || row.currency !== credits[0]!.currency)) {
        throw new ExchangeDealError("invalid", "Поступления сделки — приходы в одной валюте, другой, чем у списаний.");
      }
      if (!credits.length && !input.expected.length) throw new ExchangeDealError("invalid", "В сделке нужно поступление: пришедшее или ожидаемое.");
      const keys = [...input.debits, ...input.credits];
      if (new Set(keys.map(row => keyOf(row.account, row.id))).size !== keys.length) throw new ExchangeDealError("invalid", "Операция указана в сделке дважды.");
      let currency: string | null = credits[0]?.currency ?? null;
      const expected = input.expected.map(row => {
        currency = expectedAccount(facts.known, row.account, currency, debitCurrency);
        return { kind: "expected" as const, id: `exp-${randomUUID().slice(0, 8)}`, account: row.account, minor: row.minor, currency };
      });
      const on = debits.map(row => row.date).sort()[0]!;
      const id = `deal-${randomUUID().slice(0, 8)}`;
      registryTransaction(db, () => {
        const held = taken();
        if (keys.some(row => held.has(keyOf(row.account, row.id)))) throw new ExchangeDealError("conflict", "Операция уже связана в другом обмене.");
        const body: DealBody = { on, debits: input.debits, credits: [...input.credits.map(row => ({ kind: "operation" as const, ...row })), ...expected] };
        db.prepare(`INSERT INTO ${exchangeDealsTable} (id, author, at, body) VALUES (?, ?, ?, ?)`).run(id, actor.id, new Date().toISOString(), JSON.stringify(body));
        for (const row of input.debits) member(id, row, "out");
        for (const row of input.credits) member(id, row, "in");
        deps.journal(actor.id, "exchange.create", { deal: id });
        settleAll(actor.id);
      });
      return viewById(id);
    },

    async addExpected(actor: Actor, dealId: string, account: string, minor: string) {
      const deal = find(dealId);
      const facts = await read();
      const debit = facts.rows.get(keyOf(deal.body.debits[0]!.account, deal.body.debits[0]!.id));
      const credit = deal.body.credits[0]!;
      const currency = expectedAccount(facts.known, account, credit.kind === "expected" ? credit.currency
        : facts.rows.get(keyOf(credit.account, credit.id))?.currency ?? null, debit?.currency ?? "");
      registryTransaction(db, () => {
        write(deal.id, { ...deal.body, credits: [...deal.body.credits, { kind: "expected", id: `exp-${randomUUID().slice(0, 8)}`, account, minor, currency }] });
        deps.journal(actor.id, "exchange.expect", { deal: deal.id, account });
        settleAll(actor.id);
      });
      return viewById(deal.id);
    },

    async removeExpected(actor: Actor, dealId: string, expected: string) {
      const deal = find(dealId);
      if (!deal.body.credits.some(credit => credit.kind === "expected" && credit.id === expected)) {
        throw new ExchangeDealError("not_found", "Ожидаемое поступление не найдено: возможно, выписка его уже закрыла.");
      }
      const credits = deal.body.credits.filter(credit => !(credit.kind === "expected" && credit.id === expected));
      registryTransaction(db, () => {
        // The last credit gone: the deal is gone too (its operations keep their labels).
        if (!credits.length) db.prepare(`DELETE FROM ${exchangeDealsTable} WHERE id=?`).run(deal.id);
        else write(deal.id, { ...deal.body, credits });
        deps.journal(actor.id, "exchange.unexpect", { deal: deal.id, expected });
      });
      return credits.length ? viewById(deal.id) : null;
    },

    async closeExpected(actor: Actor, dealId: string, expected: string, operation: Key) {
      const deal = find(dealId);
      const credit = deal.body.credits.find(row => row.kind === "expected" && row.id === expected);
      if (!credit || credit.kind !== "expected") throw new ExchangeDealError("not_found", "Ожидаемое поступление не найдено: возможно, выписка его уже закрыла.");
      const row = operations().find(item => sameKey(item, operation));
      if (!row) throw new ExchangeDealError("not_found", "Операция счёта владельца не найдена.");
      if (row.account !== credit.account || row.currency !== credit.currency || row.minor.startsWith("-") || row.minor === "0") {
        throw new ExchangeDealError("invalid", "Ожидаемое закрывается поступлением на тот же счёт в той же валюте.");
      }
      registryTransaction(db, () => {
        if (taken().has(keyOf(row.account, row.id))) throw new ExchangeDealError("conflict", "Операция уже связана в другом обмене.");
        close(actor.id, deal, expected, operation);
      });
      return viewById(deal.id);
    },

    cancel(actor: Actor, dealId: string) {
      return registryTransaction(db, () => {
        db.prepare(`DELETE FROM ${exchangeDealOperationsTable} WHERE deal=?`).run(dealId);
        const result = db.prepare(`DELETE FROM ${exchangeDealsTable} WHERE id=?`).run(dealId);
        const changed = Number((result as { changes: number | bigint }).changes) > 0;
        if (changed) deps.journal(actor.id, "exchange.cancel", { deal: dealId });
        return { changed };
      });
    },

    /** Credits «Обмен валюты» in another currency within the debit's day −1…+7 that no deal or pair holds. */
    async candidates(debit: Key) {
      const facts = await read();
      const from = facts.rows.get(keyOf(debit.account, debit.id));
      if (!from) throw new ExchangeDealError("not_found", "Операция счёта владельца не найдена.");
      const confirmed = deps.confirmedSides?.() ?? new Set<string>();
      return { items: facts.labelled.filter(row => row.sphere === "exchange" && !row.minor.startsWith("-") && row.minor !== "0"
        && row.currency !== from.currency && inWindow(from.date, row.date) && !facts.held.has(keyOf(row.account, row.id))
        && !confirmed.has(keyOf(row.account, row.id)))
        .map(row => ({ account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency, description: row.description }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.account.localeCompare(b.account) || a.id.localeCompare(b.id)) };
    },
    /** Expected credits not yet closed, for the forecast: the deal's month, the account's region and title. */
    expected() {
      // Waiting for the owner's answer: out of the forecast (its candidate «обмен» is in the balance already).
      return openExpected(deps.personal.labelled(), views()).filter(row => !row.awaiting).map(row => ({ month: row.on.slice(0, 7), on: row.on,
        minor: row.minor, currency: row.currency, account: row.title, region: row.region }));
    },
    /**
     * The credits of a deal of an earlier month dated in a later one — closing an expected credit (second recheck of small slice
     * 18, item 1) or taken when the deal was made (recheck 3, M26),
     * keys `JSON.stringify([account, id])`: the forecast counted them by the carried line, not in the month's exchange.
     */
    closedLater() {
      const date = db.prepare("SELECT date FROM ledger_bank_operations WHERE account=? AND id=?");
      return new Set(stored().flatMap(deal => deal.body.credits.flatMap(credit => {
        // Taken when the deal was made or by a closing alike (recheck 3 of small slice 18, M26): the deal's month's exchange.
        if (credit.kind !== "operation") return [];
        const on = date.get(credit.account, credit.id)?.date;
        return typeof on === "string" && on.slice(0, 7) > deal.body.on.slice(0, 7) ? [JSON.stringify([credit.account, credit.id])] : [];
      })));
    },
    /** The operations of deals (not pairs): they take the sphere «Обмен валюты» (personal/service.ts). */
    members() {
      return new Set(db.prepare(`SELECT account, id FROM ${exchangeDealOperationsTable}`).all().map(row => keyOf(String(row.account), String(row.id))));
    },
  };
}
export type ExchangeDeals = ReturnType<typeof openExchangeDeals>;

export function registerExchangeDeals(bb: BbPluginApi, deals: ExchangeDeals, resolveActor: () => Actor) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof ExchangeDealError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(exchangeDealRpcSchemas), {
    "personal.exchangeDeals": ({ month }) => run(() => deals.list(month)),
    "personal.createExchangeDeal": input => run(actor => deals.create(actor, input)),
    "personal.addExpected": ({ deal, account, minor }) => run(actor => deals.addExpected(actor, deal, account, minor)),
    "personal.removeExpected": ({ deal, expected }) => run(actor => deals.removeExpected(actor, deal, expected)),
    "personal.closeExpected": ({ deal, expected, operation }) => run(actor => deals.closeExpected(actor, deal, expected, operation)),
    "personal.cancelExchangeDeal": ({ deal }) => run(actor => deals.cancel(actor, deal)),
    "personal.exchangeCandidates": ({ debit }) => run(() => deals.candidates(debit)),
  });
}
