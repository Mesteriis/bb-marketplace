// The owner's accounts in the Ledger database, and their migration from settlement keys of earlier versions.
import { randomUUID } from "node:crypto";
import {
  AccountError, accountInput, accountTitle, kindOf, ownerAccount, storedOf, transferText, viewOf,
  type AccountInput, type AccountOrigin, type AccountView, type OwnerAccount,
} from "../../../core/accounts/model.ts";
import { compactIban } from "../../../core/accounts/checks.ts";
import type { StatementBalance } from "../../../core/accounts/statement.ts";
import type { StoredBalance } from "../../../core/accounts/balances.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { accountJournalView } from "../registry/journal-privacy.ts";
import { accountBalancesTable, accountTablesDdl, ownerAccountJournalTable, ownerAccountsTable } from "./schema.ts";

type Actor = { id: string };
type Stored = { account: OwnerAccount; origin: AccountOrigin };
/** `current`: a settlement binds the key now or it has operations; otherwise it is known from replaced history only. */
type Candidate = { currencies: Set<string>; contour?: "autonomo" | "employment"; clientId?: string; current?: boolean };

const parseJson = (value: unknown) => JSON.parse(String(value)) as Record<string, unknown>;

/**
 * Whether `id` is the owner's savings account (small slice 14): kept without requisites, so a registry write that needs
 * them (a contract's settlement, the business card's accounts) refuses it. Reads only; no table — no account.
 */
export function savingsAccount(db: ImportDatabase, id: string) {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(ownerAccountsTable)) return false;
  const row = db.prepare(`SELECT origin, body, requisites FROM ${ownerAccountsTable} WHERE id=?`).get(id);
  if (!row) return false;
  const parsed = ownerAccount.safeParse({ ...parseJson(row.body), ...row.requisites === null ? {} : parseJson(row.requisites) });
  return parsed.success && kindOf(parsed.data, row.origin as AccountOrigin, savingsMarked(db).has(id)) === "savings";
}

/**
 * Accounts the owner last made, saved or closed as savings, by the account journal (review of small slice 16): what tells a
 * closed savings account from a closed current one without requisites — their stored form is the same, so that build
 * b8b826ae reads both. The journal is in the backups; an earlier build ignores it.
 */
export function savingsMarked(db: ImportDatabase): Set<string> {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(ownerAccountJournalTable)) return new Set();
  const last = new Map<string, unknown>();
  for (const row of db.prepare(`SELECT account, json_extract(view, '$.kind') AS kind FROM ${ownerAccountJournalTable}
    WHERE action IN ('create', 'update', 'close') ORDER BY sequence`).all()) last.set(String(row.account), row.kind);
  return new Set([...last].filter(([, kind]) => kind === "savings").map(([id]) => id));
}

export function openAccountStore(db: ImportDatabase) {
  db.exec(accountTablesDdl);
  const tableExists = (name: string) =>
    Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

  function decode(row: Record<string, unknown>): Stored {
    const secret = row.requisites === null ? {} : parseJson(row.requisites);
    return { account: ownerAccount.parse({ ...parseJson(row.body), ...secret }), origin: row.origin as AccountOrigin };
  }

  function find(id: string): Stored | null {
    const row = db.prepare(`SELECT * FROM ${ownerAccountsTable} WHERE id=?`).get(id);
    return row ? decode(row) : null;
  }

  function write(account: OwnerAccount, origin: AccountOrigin) {
    const { requisites, credit, ...open } = account;
    const secret = requisites || credit ? JSON.stringify({ requisites, credit }) : null;
    db.prepare(`INSERT INTO ${ownerAccountsTable} (id, origin, body, requisites) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET body=excluded.body, requisites=excluded.requisites`)
      .run(account.id, origin, JSON.stringify(open), secret);
  }

  /** The journal keeps the view without the holder (a personal field) and whether the holder changed against `before`. */
  function journal(actor: Actor, action: string, view: AccountView, before: AccountView | null = view) {
    db.prepare(`INSERT INTO ${ownerAccountJournalTable} (actor_id, at, account, action, view) VALUES (?, ?, ?, ?, ?)`)
      .run(actor.id, new Date().toISOString(), view.id, action, JSON.stringify(accountJournalView(before, view)));
  }

  /** Every key a settlement or a statement used becomes an account; a business's IBAN moves into its account. */
  function candidates() {
    const found = new Map<string, Candidate>();
    const add = (id: string, currency: string | null, rest: Omit<Candidate, "currencies"> = {}) => {
      const current = found.get(id) ?? { currencies: new Set<string>() };
      if (currency) current.currencies.add(currency);
      found.set(id, { ...rest, ...current, currencies: current.currencies, contour: current.contour ?? rest.contour,
        clientId: current.clientId ?? rest.clientId, current: Boolean(current.current || rest.current) });
    };
    if (tableExists("ledger_registry_records")) {
      const settlements = db.prepare("SELECT body FROM ledger_registry_records WHERE kind='settlement' ORDER BY sequence").all()
        .map(row => parseJson(row.body));
      const released = db.prepare(`SELECT after_body AS body FROM ledger_registry_journal WHERE kind='settlement'
        UNION ALL SELECT before_body FROM ledger_registry_journal WHERE kind='settlement' AND before_body IS NOT NULL`).all()
        .map(row => parseJson(row.body));
      for (const row of settlements) {
        add(String(row.accountId), String(row.currency), { contour: row.contour as Candidate["contour"],
          clientId: String(row.clientId), current: true });
      }
      for (const row of released) {
        add(String(row.accountId), String(row.currency), { contour: row.contour as Candidate["contour"], clientId: String(row.clientId) });
      }
    }
    if (tableExists("ledger_bank_operations")) {
      for (const row of db.prepare("SELECT DISTINCT account, currency FROM ledger_bank_operations ORDER BY account, currency").all()) {
        add(String(row.account), String(row.currency), { current: true });
      }
    }
    return found;
  }

  /** The day a settlement stopped using the key: the latest journal entry that moved away from it. */
  function replacedOn(id: string) {
    const at = db.prepare(`SELECT max(at) AS at FROM ledger_registry_journal WHERE kind='settlement'
      AND json_extract(before_body, '$.accountId')=? AND json_extract(after_body, '$.accountId')<>?`).get(id, id)?.at;
    return typeof at === "string" ? at.slice(0, 10) : new Date().toISOString().slice(0, 10);
  }

  function businessOf(clientId: string | undefined) {
    if (!clientId || !tableExists("ledger_registry_records")) return undefined;
    const value = db.prepare("SELECT json_extract(body, '$.businessId') AS business FROM ledger_registry_records WHERE kind='client' AND id=?")
      .get(clientId)?.business;
    return typeof value === "string" ? value : undefined;
  }

  function migrateBusinessIbans(): string[] {
    if (!tableExists("ledger_registry_records")) return [];
    const problems: string[] = [];
    const businesses = db.prepare(`SELECT id, body FROM ledger_registry_records WHERE kind='business'
      AND json_type(body, '$.iban')='text' ORDER BY sequence`).all();
    for (const row of businesses) {
      const business = parseJson(row.body);
      const iban = compactIban(String(business.iban));
      const known = db.prepare(`SELECT 1 FROM ${ownerAccountsTable}
        WHERE replace(upper(json_extract(requisites, '$.requisites.iban')), ' ', '')=? LIMIT 1`).get(iban);
      if (known) continue;
      const bic = typeof business.bic === "string" ? business.bic.trim().toUpperCase() : "";
      const bank = typeof business.bankName === "string" ? business.bankName : undefined;
      // The business's current autónomo settlement accounts first; failing exactly one, its only open business account.
      const current = db.prepare(`SELECT a.* FROM ${ownerAccountsTable} a
        WHERE a.origin='migrated' AND a.requisites IS NULL AND EXISTS (
          SELECT 1 FROM ledger_registry_records s JOIN ledger_registry_records c
            ON c.kind='client' AND c.id=json_extract(s.body, '$.clientId')
          WHERE s.kind='settlement' AND json_extract(s.body, '$.contour')='autonomo'
            AND json_extract(s.body, '$.accountId')=a.id AND json_extract(c.body, '$.businessId')=?)`).all(String(row.id))
        .map(decode).filter(item => item.account.currencies.includes("EUR"));
      const targets = current.length === 1 ? current : db.prepare(`SELECT * FROM ${ownerAccountsTable}
        WHERE origin='migrated' AND requisites IS NULL
        AND json_extract(body, '$.businessId')=? AND json_extract(body, '$.purpose')='business'`).all(String(row.id))
        .map(decode).filter(item => item.account.currencies.includes("EUR") && !item.account.archived);
      const base: OwnerAccount = targets.length === 1 ? targets[0].account : {
        id: `business-${String(row.id)}`.slice(0, 256), bank: bank ?? "Банк предпринимателя", country: iban.slice(0, 2),
        purpose: "business", businessId: String(row.id), kind: "current", currencies: ["EUR"],
      };
      const parsed = ownerAccount.safeParse({ ...base, ...(bank && targets.length === 1 ? { bank } : {}),
        requisites: { scheme: "sepa", iban, bic } });
      if (!parsed.success) {
        problems.push(`Реквизиты предпринимателя ${String(row.id)} не перенесены: IBAN или BIC не проходят проверку.`);
        continue;
      }
      if (targets.length !== 1 && find(base.id)) continue;
      write(parsed.data, "migrated");
    }
    return problems;
  }

  /** What the last following of the registry could not carry over (a business's IBAN or BIC that does not pass). */
  let problems: string[] = [];

  /**
   * The registry's settlements, statements and businesses' IBANs become accounts. Run where the cause is — a write of the
   * registry, a statement's import, a restored copy, the plugin's start (small slice 12) — never in a read.
   */
  function sync() {
    problems = follow();
    return problems;
  }

  /**
   * After the very `registry.setSettlement` that replaced the key `id`: its account goes to the archive (closed on the day
   * of the change) when the owner never touched it — made from the key, no requisites, operations or journal entry — and
   * no settlement holds the key any more. Nothing else archives an account.
   */
  function retire(id: string) {
    const stored = find(id);
    if (!stored || stored.origin !== "migrated" || stored.account.archived || stored.account.requisites || stored.account.credit) return false;
    if (candidates().get(id)?.current) return false;
    if (db.prepare(`SELECT 1 FROM ${ownerAccountJournalTable} WHERE account=? LIMIT 1`).get(id)) return false;
    registryTransaction(db, () => write(ownerAccount.parse({ ...stored.account, archived: true, closedOn: replacedOn(id) }), "migrated"));
    return true;
  }

  function follow() {
    const found = candidates();
    const missing = [...found].filter(([id]) => !find(id));
    // An archived account used again (bound or with operations) opens again.
    const revived = [...found].filter(([id, candidate]) => candidate.current && find(id)?.account.archived);
    const ibans = tableExists("ledger_registry_records") ? db.prepare(`SELECT 1 FROM ledger_registry_records b WHERE kind='business'
      AND json_type(body, '$.iban')='text' AND NOT EXISTS (SELECT 1 FROM ${ownerAccountsTable} a
        WHERE replace(upper(json_extract(a.requisites, '$.requisites.iban')), ' ', '')=replace(upper(json_extract(b.body, '$.iban')), ' ', ''))
      LIMIT 1`).get() : undefined;
    if (!missing.length && !revived.length && !ibans) return [];
    return registryTransaction(db, () => {
      for (const [id] of revived) {
        const stored = find(id);
        if (!stored) continue;
        const { archived: _, closedOn: __, ...open } = stored.account;
        write(ownerAccount.parse(open), stored.origin);
      }
      for (const [id, candidate] of [...candidates()].filter(([key]) => !find(key))) {
        const currencies = [...candidate.currencies].sort();
        const account = ownerAccount.parse({
          id, bank: id, country: currencies.length === 1 && currencies[0] === "RUB" ? "RU" : "ES",
          purpose: candidate.contour === "employment" ? "employment" : "business",
          ...(businessOf(candidate.clientId) ? { businessId: businessOf(candidate.clientId) } : {}),
          kind: "current", currencies: currencies.length ? currencies : ["EUR"],
          ...(candidate.current ? {} : { archived: true, closedOn: replacedOn(id) }),
        });
        write(account, "migrated");
      }
      return migrateBusinessIbans();
    });
  }

  function require(id: string) {
    const stored = find(id);
    if (!stored) throw new AccountError("not_found", "Счёт владельца не найден.");
    return stored;
  }

  /** An account with the same IBAN, Russian account number or credit contract. */
  function sameNumber(account: OwnerAccount) {
    const numbers = (value: OwnerAccount) => [
      value.requisites?.scheme === "sepa" ? `iban:${value.requisites.iban}` : value.requisites ? `ru:${value.requisites.account}` : "",
      value.credit ? `contract:${value.credit.contractNumber}` : "",
    ].filter(Boolean);
    const wanted = new Set(numbers(account));
    if (!wanted.size) return null;
    return db.prepare(`SELECT * FROM ${ownerAccountsTable} WHERE requisites IS NOT NULL AND id<>?`).all(account.id).map(decode)
      .find(stored => numbers(stored.account).some(number => wanted.has(number))) ?? null;
  }

  /** Another open wallet of the same country and currency: one wallet per region and currency. */
  function sameWallet(account: OwnerAccount) {
    if (account.kind !== "cash" || account.closedOn) return null;
    return db.prepare(`SELECT * FROM ${ownerAccountsTable} WHERE id<>? AND json_extract(body, '$.kind')='cash'
      AND json_extract(body, '$.closedOn') IS NULL`).all(account.id).map(decode)
      .find(stored => stored.account.country === account.country && stored.account.currencies[0] === account.currencies[0]) ?? null;
  }

  function keyInUse(id: string) {
    return (tableExists("ledger_bank_operations") && db.prepare("SELECT 1 FROM ledger_bank_operations WHERE account=? LIMIT 1").get(id))
      || (tableExists("ledger_registry_records") && db.prepare(`SELECT 1 FROM ledger_registry_records WHERE kind='settlement'
        AND json_extract(body, '$.accountId')=? LIMIT 1`).get(id));
  }

  function currenciesInUse(id: string) {
    return tableExists("ledger_bank_operations")
      ? db.prepare("SELECT DISTINCT currency FROM ledger_bank_operations WHERE account=?").all(id).map(row => String(row.currency))
      : [];
  }

  function parseInput(value: unknown, strict: boolean): OwnerAccount {
    const parsed = (strict ? accountInput : ownerAccount).safeParse(value);
    if (!parsed.success) throw new AccountError("invalid", parsed.error.issues[0]?.message ?? "Некорректные данные счёта.");
    // A savings account is stored as a current one without requisites (small slice 14).
    return ownerAccount.parse(storedOf(parsed.data));
  }

  return {
    sync,
    retire,
    /** The last `sync`'s problems: a read says them without following the registry again. */
    problems: () => problems,
    find,
    views(): AccountView[] {
      const marked = savingsMarked(db);
      return db.prepare(`SELECT * FROM ${ownerAccountsTable}
        ORDER BY json_extract(body, '$.closedOn') IS NOT NULL, json_extract(body, '$.bank'), id`).all().map(decode)
        .map(({ account, origin }) => viewOf(account, origin, marked.has(account.id)));
    },
    view(id: string) {
      const { account, origin } = require(id);
      return viewOf(account, origin, savingsMarked(db).has(id));
    },
    create(actor: Actor, input: Omit<AccountInput, "id">) {
      return registryTransaction(db, () => {
        const id = `acct-${randomUUID().slice(0, 8)}`;
        if (find(id) || keyInUse(id)) throw new AccountError("conflict", "Повторите создание счёта.");
        const account = parseInput({ ...input, id }, true);
        // A repeated request (e.g. after a lost answer) must not add the same account twice.
        const twin = sameNumber(account);
        if (twin) throw new AccountError("conflict", `Счёт с этим номером уже есть: ${accountTitle(viewOf(twin.account, twin.origin))}.`);
        if (sameWallet(account)) throw new AccountError("conflict", `Кошелёк ${account.currencies[0]} в этой стране уже есть.`);
        write(account, "owner");
        const view = viewOf(account, "owner", input.kind === "savings");
        journal(actor, "create", view, null);
        return view;
      });
    },
    /**
     * An account for a ZenMoney account bound nowhere (the owner's word of 11.12.2026), inside the sync's transaction: kept
     * as a carried-over one — no holder or requisites, an incomplete card the owner checks — with its journal entry.
     */
    createFromZenmoney(actor: Actor, input: { bank: string; country: string; purpose: "personal"; kind: "current" | "cash"; currencies: [string] }) {
      const id = `acct-${randomUUID().slice(0, 8)}`;
      if (find(id) || keyInUse(id)) throw new AccountError("conflict", "Повторите: идентификатор счёта занят.");
      const account = ownerAccount.parse({ ...input, id });
      write(account, "migrated");
      const view = viewOf(account, "migrated");
      journal(actor, "create", view, null);
      return view;
    },
    /** A second currency of an account (a ZenMoney account of the same bank in it), inside the sync's transaction. */
    addCurrency(actor: Actor, id: string, currency: string) {
      const stored = require(id);
      if (stored.account.currencies.includes(currency)) return viewOf(stored.account, stored.origin);
      const before = viewOf(stored.account, stored.origin);
      const account = ownerAccount.parse({ ...stored.account, currencies: [...stored.account.currencies, currency] });
      write(account, stored.origin);
      const view = viewOf(account, stored.origin, savingsMarked(db).has(id));
      journal(actor, "update", view, before);
      return view;
    },
    /**
     * The open wallet of a country and currency, opened if there is none. Runs inside the caller's transaction: a batch
     * of ATM confirmations opens the wallet and moves the cash in one write.
     */
    walletFor(actor: Actor, country: string, currency: string): AccountView {
      const wanted = { id: `acct-${randomUUID().slice(0, 8)}`, bank: `Наличные ${currency}`, country, purpose: "personal" as const,
        kind: "cash" as const, currencies: [currency] };
      const existing = sameWallet(ownerAccount.parse(wanted));
      if (existing) return viewOf(existing.account, existing.origin);
      if (find(wanted.id) || keyInUse(wanted.id)) throw new AccountError("conflict", "Повторите: идентификатор кошелька занят.");
      const account = parseInput(wanted, true);
      write(account, "owner");
      const view = viewOf(account, "owner");
      journal(actor, "create", view, null);
      return view;
    },
    /** Without `requisites` and `credit` the stored ones are kept: the screen never holds them unless revealed. */
    update(actor: Actor, input: AccountInput & { keepRequisites?: boolean }) {
      return registryTransaction(db, () => {
        const { keepRequisites, ...value } = input;
        const stored = require(value.id);
        const merged = keepRequisites
          ? { ...value, requisites: stored.account.requisites, credit: value.kind === "credit" ? stored.account.credit : undefined }
          : value;
        const account = parseInput(merged, stored.origin === "owner" || Boolean(merged.requisites));
        const twin = sameNumber(account);
        if (twin) throw new AccountError("conflict", `Счёт с этим номером уже есть: ${accountTitle(viewOf(twin.account, twin.origin))}.`);
        if (stored.account.kind !== account.kind && (stored.account.kind === "cash" || account.kind === "cash")) {
          throw new AccountError("conflict", "Кошелёк наличных не становится банковским счётом и наоборот.");
        }
        if (sameWallet(account)) throw new AccountError("conflict", `Кошелёк ${account.currencies[0]} в этой стране уже есть.`);
        const dropped = currenciesInUse(account.id).filter(currency => !account.currencies.includes(currency));
        if (dropped.length) throw new AccountError("conflict", `У счёта есть операции в валюте ${dropped.join(", ")}.`);
        write(account, stored.origin);
        const view = viewOf(account, stored.origin, value.kind === "savings");
        journal(actor, "update", view, viewOf(stored.account, stored.origin, savingsMarked(db).has(stored.account.id)));
        return view;
      });
    },
    close(actor: Actor, id: string, closedOn: string) {
      return registryTransaction(db, () => {
        const stored = require(id);
        if (stored.account.closedOn) throw new AccountError("conflict", "Счёт уже закрыт.");
        const account = parseInput({ ...stored.account, closedOn }, false);
        // A savings account stays savings when closed: the journal entry of the close says so.
        const savings = kindOf(stored.account, stored.origin, savingsMarked(db).has(id)) === "savings";
        write(account, stored.origin);
        const view = viewOf(account, stored.origin, savings);
        journal(actor, "close", view);
        return view;
      });
    },
    /** Full requisites of one account, on the owner's explicit action. */
    reveal(actor: Actor, id: string, currency?: string) {
      const { account } = require(id);
      if (!account.requisites) throw new AccountError("invalid", "У счёта нет полных реквизитов.");
      const text = transferText(account, currency);
      journal(actor, "reveal", viewOf(account, require(id).origin));
      return { requisites: account.requisites, credit: account.credit ?? null, transferText: text };
    },
    /** Keeps the latest balance per currency and product; an older statement does not overwrite a newer one. */
    recordBalances(account: string, balances: readonly StatementBalance[]) {
      const put = db.prepare(`INSERT INTO ${accountBalancesTable} (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(account, currency, product) DO UPDATE SET on_date=excluded.on_date, minor=excluded.minor
        WHERE excluded.on_date >= ${accountBalancesTable}.on_date`);
      for (const row of balances) put.run(account, row.currency, row.product, row.on, row.minor);
    },
    balances(): StoredBalance[] {
      return db.prepare(`SELECT account, currency, product, on_date, minor FROM ${accountBalancesTable} ORDER BY account, product, currency`)
        .all().map(row => ({ account: String(row.account), currency: String(row.currency), product: String(row.product),
          on: String(row.on_date), minor: String(row.minor) }));
    },
  };
}

export type AccountStore = ReturnType<typeof openAccountStore>;
