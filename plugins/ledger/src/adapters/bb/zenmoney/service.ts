// The ZenMoney screen's server side: one sync at a time, the owner's mappings, decisions and tag categories.
import { missingReason } from "./apply.ts";
import { accountTitle, AccountError, type AccountView } from "../../../core/accounts/model.ts";
import { planZenmoneyAccounts } from "../../../core/zenmoney/accounts.ts";
import { diffRequest, parseDiff } from "../../../core/zenmoney/api.ts";
import type { ZenmoneyView } from "../../../core/zenmoney/contract.ts";
import { lastDigits, suggestAccount } from "../../../core/zenmoney/match.ts";
import { minorOf } from "../../../core/zenmoney/money.ts";
import { tagCategories } from "../../../core/zenmoney/tags.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { registryTransaction } from "../registry/migration.ts";
import type { ApplyCounts, LedgerAccountInfo, ZenmoneyLedger } from "./apply.ts";
import { ZenmoneyStateError, type ZenmoneyConnection } from "./connection.ts";
import { createOutside, type OutsideAnswer } from "./outside.ts";
import { suggestedZenmoney } from "./balances.ts";
import { zmJournalTable } from "./schema.ts";
import type { ZenmoneyStore } from "./store.ts";
import { ZenmoneyError, type ZenmoneyTransport } from "./transport.ts";
import { ZenmoneyVaultUnavailable } from "./vault.ts";

type Category = { id: string; name: string; type: "expense" | "income"; hidden: boolean };
const keyOf = (account: string, id: string) => JSON.stringify([account, id]);
const transactionOf = (key: string) => key.replace(/:(out|in)$/u, "");
/** The journal's actor of what the sync does by itself (no owner's session behind a scheduled sync). */
const syncActor = "zenmoney:auto";
/** A fixed text: never a database's or ZenMoney's message on the screen. */
const transfersFailedText = "Переводы ZenMoney не подтверждены: запись отказала. Повтор — со следующей синхронизацией.";

export function createZenmoneyService(deps: {
  db: ImportDatabase; store: ZenmoneyStore; ledger: ZenmoneyLedger; connection: ZenmoneyConnection; transport: ZenmoneyTransport;
  accounts(): AccountView[]; categories(): Category[];
  /** Ledger accounts for ZenMoney accounts bound nowhere (the owner's word of 11.12.2026); inside the sync's transaction. */
  autoAccounts?: {
    create(input: { bank: string; country: string; purpose: "personal"; kind: "current"; currencies: [string] }): { id: string };
    addCurrency(account: string, currency: string): void;
  };
  /** After operations were added: label them with the owner's rules. */
  stored(): void;
  /**
   * After a sync's matching: confirm the transfers both sides of one ZenMoney transfer make (small slice 16, the owner's
   * decision of 09.12.2026); the count. `zenmoney.map` does not call it — only the sync, scheduled or by hand.
   */
  confirmTransfers?(): number | Promise<number>;
  now?: () => number; warn?(message: string): void;
}) {
  const { db, store, ledger, connection, transport } = deps;
  const now = deps.now ?? Date.now;
  let running: Promise<ApplyCounts> | undefined;
  const outside = createOutside({ db, store, links: () => ledger.links() });

  const ledgerAccounts = (): LedgerAccountInfo[] => deps.accounts().map(view => ({ id: view.id, title: accountTitle(view),
    currencies: view.currencies, closedOn: view.closedOn ?? null }));

  async function applied() {
    const before = new Set(ledger.links().map(link => link.key));
    const asked = outside.questions().length;
    const run = await ledger.run(ledgerAccounts());
    // Small slice 20: what came from an account answered «свои деньги вне Ledger» is counted so at once (new ones only); a
    // question about a new such account is one more thing «требует решения».
    outside.afterSync(before);
    const counts = { ...run, decisions: run.decisions + Math.max(0, outside.questions().length - asked) };
    if (counts.created || counts.linked) {
      try {
        deps.stored();
      } catch (error) {
        deps.warn?.(`Операции ZenMoney перенесены, но не размечены правилами: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return counts;
  }

  /**
   * The sync's confirmations, all or none: a failure leaves the operations taken over, confirms nothing and is named to the
   * owner (the journal entry of the sync, its line on the screen); the next sync tries again.
   */
  async function confirmed(): Promise<{ count: number; failed?: string }> {
    try {
      return { count: await deps.confirmTransfers?.() ?? 0 };
    } catch (error) {
      deps.warn?.(`Переводы ZenMoney не подтверждены: ${error instanceof Error ? error.message : String(error)}`);
      return { count: 0, failed: transfersFailedText };
    }
  }

  async function syncOnce(): Promise<ApplyCounts> {
    const state = store.state();
    if (state.needsReconnect) throw new ZenmoneyStateError(state.lastError ?? "Нужно переподключить ZenMoney.");
    if (!state.connected) throw new ZenmoneyStateError("ZenMoney не подключён.");
    try {
      const body = () => diffRequest(store.state().serverTimestamp, now());
      let answer: unknown;
      try {
        answer = await transport.diff(await connection.accessToken(), body());
      } catch (error) {
        if (!(error instanceof ZenmoneyError) || error.failure !== "rejected") throw error;
        answer = await transport.diff(await connection.accessToken(true), body());
      }
      // Record by record: one broken record is left out with its reason, the rest and the timestamp move on.
      const titles = new Map(store.accounts().map(row => [row.id, row.title]));
      const parsed = parseDiff(answer, id => titles.get(id));
      if (!parsed) throw new ZenmoneyError("invalid");
      store.saveDiff(parsed.diff, parsed.rejected);
      const made = createAccounts();
      const counts = await applied();
      const transfers = await confirmed();
      const at = new Date(now()).toISOString();
      const previous = store.state().lastSyncAt;
      store.setState({ lastSyncAt: at, lastError: null });
      // The journal names the count or the failure; its time is the sync's own, so the screen tells the last sync's. The
      // same failure sync after sync is one entry with its repeats (review 2 of small slice 16).
      if (transfers.failed) store.recordTransfersFailure(syncActor, transfers.failed, at, previous);
      else if (transfers.count) store.record(syncActor, "confirmTransfers", { count: transfers.count }, at);
      return { ...counts, transfers: transfers.count, ...made.length ? { accounts: made } : {} };
    } catch (error) {
      const known = error instanceof ZenmoneyError || error instanceof ZenmoneyStateError || error instanceof ZenmoneyVaultUnavailable;
      store.setState({ lastError: known ? error.message : "Синхронизация ZenMoney не выполнена." });
      throw error;
    }
  }

  /**
   * ZenMoney accounts bound nowhere become Ledger accounts and are bound (the owner's word of 11.12.2026): only at a sync,
   * one transaction. The journal entry «createAccount» is the mark: never again for that ZenMoney account (closed or unbound
   * by the owner since). Returns the ZenMoney titles taken over.
   */
  function createAccounts(): string[] {
    if (!deps.autoAccounts) return [];
    const auto = deps.autoAccounts;
    const views = deps.accounts().filter(view => !view.archived);
    const instruments = store.instruments();
    const accounts = store.accounts();
    // Never again: what the sync made before, and what the owner unbound by hand (their decision, review of the slice).
    const created = new Set(db.prepare(`SELECT json_extract(detail, '$.zmAccount') AS zm FROM ${zmJournalTable}
      WHERE action='createAccount' OR (action='map' AND json_extract(detail, '$.account') IS NULL)`).all().map(row => String(row.zm)));
    const suggested = suggestedZenmoney(store, views);
    const foreign = new Set([...outside.answers()].filter(([, answer]) => answer === "foreign").map(([id]) => id));
    const plans = planZenmoneyAccounts(accounts, instruments, { mapped: store.mappings(), foreign, created, suggested });
    if (!plans.length) return [];
    return registryTransaction(db, () => plans.map(plan => {
      const title = accounts.find(row => row.id === plan.zmAccount)?.title ?? plan.zmAccount;
      const account = plan.kind === "create" ? auto.create(plan.account).id : plan.account;
      if (plan.kind === "currency") auto.addCurrency(account, plan.currency);
      store.setMapping(plan.zmAccount, { account, currency: plan.currency });
      store.record(syncActor, "createAccount", { zmAccount: plan.zmAccount, account, title, kind: plan.kind });
      return title;
    }));
  }

  function linkedCount(zmAccount: string) {
    const keys = new Set(ledger.links().map(link => transactionOf(link.key)));
    return store.transactions().filter(tx => keys.has(tx.id) && (tx.incomeAccount === zmAccount || tx.outcomeAccount === zmAccount)).length;
  }

  function hintsByOperation() {
    const categories = tagCategories(store.tags(), store.tagCategories(), deps.categories());
    const result = new Map<string, string>();
    for (const [key, row] of ledger.tagsByOperation()) {
      const category = row.tags.map(tag => categories.get(tag)?.category).find(value => value);
      if (category) result.set(key, category);
    }
    return result;
  }

  return {
    /** For «Личные финансы»: tag hints and operations ZenMoney deleted that stay for their references. */
    personal: {
      hints: hintsByOperation,
      hidden: () => new Set(ledger.hidden().map(row => keyOf(row.account, row.id))),
      /** Operations in Ledger with an open «Требует решения»: the subscriptions leave them out until it is settled. */
      waiting() {
        const open = new Set(ledger.decisions().map(row => row.key));
        return new Set(ledger.links().filter(link => open.has(link.key)).map(link => keyOf(link.account, link.id)));
      },
    },
    running: () => running !== undefined,
    sync(): Promise<ApplyCounts> {
      if (running) return Promise.reject(new ZenmoneyStateError("Синхронизация ZenMoney уже идёт."));
      const current = syncOnce();
      running = current;
      return current.finally(() => {
        running = undefined;
      });
    },
    view(): ZenmoneyView {
      const state = store.state();
      const instruments = store.instruments();
      const views = deps.accounts().filter(view => !view.archived);
      const titles = new Map(deps.accounts().map(view => [view.id, accountTitle(view)]));
      const choices = views.map(view => ({ id: view.id, bank: view.bank, mask: view.mask, currencies: view.currencies,
        closed: Boolean(view.closedOn) }));
      const mappings = store.mappings();
      const answers = outside.answers();
      const taken = new Set([...mappings.values()].map(row => `${row.account}\u0000${row.currency}`));
      const operationOf = (account: string, id: string) => {
        const row = db.prepare("SELECT * FROM ledger_bank_operations WHERE account=? AND id=?").get(account, id);
        return row ? { id: String(row.id), date: String(row.date), minor: String(row.minor), currency: String(row.currency),
          description: String(row.description) } : null;
      };
      const categories = deps.categories();
      const tagMap = tagCategories(store.tags(), store.tagCategories(), categories);
      return {
        status: {
          configured: state.configured, connected: state.connected, needsReconnect: state.needsReconnect, running: running !== undefined,
          // Filled from the Vault by the RPC (`connection.method`): the state row has no such field.
          method: null,
          redirectUri: connection.redirectUri(), callbackUri: connection.callbackUri,
          redirectCustom: state.redirectUri !== null, lastSyncAt: state.lastSyncAt, lastError: state.lastError, synced: state.serverTimestamp > 0,
          hold: store.transactions().filter(tx => tx.hold === true && !tx.deleted).length,
          lastTransfers: store.confirmedAt(state.lastSyncAt).count,
          transfersFailed: store.confirmedAt(state.lastSyncAt).failed,
          problems: state.problems.map(row => row.text),
        },
        accounts: store.accounts().map(account => {
          const answer = answers.get(account.id) ?? null;
          const currency = account.instrument === null ? null : instruments.get(account.instrument) ?? null;
          const mapped = mappings.get(account.id)?.account ?? null;
          const suggestion = mapped || account.removed ? null : suggestAccount({ ...account, currency }, choices);
          return {
            id: account.id, title: account.title, type: account.type, currency, digits: lastDigits(account),
            balanceMinor: account.balance === null || !currency ? null : minorOf(account.balance, currency),
            archive: account.archive, removed: account.removed, mapped,
            suggestion: suggestion && currency && !taken.has(`${suggestion}\u0000${currency}`) ? suggestion : null,
            operations: linkedCount(account.id), outside: answer, outsideWaiting: answer === null || mapped ? 0 : outside.waiting(account.id),
          };
        }),
        ledgerAccounts: views.map(view => ({ id: view.id, title: accountTitle(view), currencies: view.currencies, closed: Boolean(view.closedOn) })),
        decisions: [...ledger.decisions().map(decision => {
          const account = decision.kind === "duplicate" ? decision.planned.account : decision.account;
          const missing = decision.kind === "problem" && decision.reason === missingReason;
          const source = decision.kind === "deleted" ? null : decision.kind === "problem" ? missing ? ledger.plannedOf(decision.key) : null
            : decision.planned;
          const planned = source ? (({ id, date, minor, currency, description }) => ({ id, date, minor, currency, description }))(source) : null;
          const current = decision.kind === "changed" || decision.kind === "deleted" ? operationOf(decision.account, decision.id)
            : decision.kind === "duplicate" && decision.existing ? operationOf(decision.planned.account, decision.planned.id) : null;
          return {
            key: decision.key, kind: missing ? "missing" as const : decision.kind, account, accountTitle: account === null ? null : titles.get(account) ?? account,
            reason: decision.kind === "problem" ? decision.reason : null, planned: decision.kind === "duplicate" && decision.existing ? null : planned,
            current,
            candidates: decision.kind === "duplicate" ? decision.candidates.flatMap(id => (decision.existing
              ? ledger.pending(decision.planned.account, id) : operationOf(decision.planned.account, id)) ?? []) : [],
          };
        }), ...outside.questions()],
        tags: store.tags().map(tag => ({ ...tag, ...tagMap.get(tag.id)! })),
        categories: categories.filter(row => !row.hidden).map(({ id, name, type }) => ({ id, name, type })),
      };
    },
    /**
     * The owner account a ZenMoney account goes to. It may change or go at any time: operations already taken over stay
     * with the account they went to, new ones follow the new mapping. A closed account takes no new mapping.
     */
    previewMove(zmAccount: string, account: string) {
      const { movable, kept, waiting } = ledger.movePlan(zmAccount, account);
      return { movable: movable.length, kept, waiting, token: sha256(JSON.stringify(["zenmoney-move-v1", zmAccount, account,
        movable.map(link => [link.account, link.id])])) };
    },
    async map(actor: string, zmAccount: string, account: string | null, move?: string): Promise<ApplyCounts> {
      const counts = registryTransaction(db, () => {
        const source = store.accounts().find(row => row.id === zmAccount);
        if (!source || source.removed) throw new AccountError("not_found", "Счёт ZenMoney не найден.");
        const current = store.mappings().get(zmAccount) ?? null;
        if ((current?.account ?? null) === account) return null;
        if (account === null) {
          store.setMapping(zmAccount, null);
        } else {
          const view = deps.accounts().find(row => row.id === account && !row.archived);
          if (!view) throw new AccountError("not_found", "Счёт владельца не найден.");
          if (view.closedOn) throw new AccountError("conflict", `Счёт закрыт ${view.closedOn.split("-").reverse().join(".")}: сопоставлять можно только открытый счёт.`);
          const currency = source.instrument === null ? undefined : store.instruments().get(source.instrument);
          if (!currency || !view.currencies.includes(currency)) {
            throw new AccountError("invalid", `У счёта ${accountTitle(view)} нет валюты ${currency ?? "счёта ZenMoney"}.`);
          }
          const other = [...store.mappings()].find(([id, row]) => id !== zmAccount && row.account === account && row.currency === currency);
          if (other) throw new AccountError("conflict", `Счёт ${accountTitle(view)} в ${currency} уже сопоставлен с другим счётом ZenMoney.`);
          store.setMapping(zmAccount, { account, currency });
          if (move !== undefined) {
            const { movable, waiting } = ledger.movePlan(zmAccount, account);
            if (waiting) {
              throw new AccountError("conflict", `Сначала решите «Требует решения» по ${waiting} операци${waiting === 1 ? "и" : "ям"} этого счёта: `
                + "строки выписки ждут ответа и останутся у прежнего счёта.");
            }
            const token = sha256(JSON.stringify(["zenmoney-move-v1", zmAccount, account, movable.map(link => [link.account, link.id])]));
            if (token !== move) throw new AccountError("conflict", "Предпросмотр переноса устарел: откройте его ещё раз.");
            ledger.move(movable, account);
          }
        }
        store.record(actor, "map", { zmAccount, account });
        return true;
      });
      return counts === null ? { created: 0, linked: 0, updated: 0, deleted: 0, decisions: 0, problems: 0, hold: 0 } : applied();
    },
    mapTag(actor: string, tag: string, category: string | null) {
      if (!store.tags().some(row => row.id === tag)) throw new AccountError("not_found", "Тег ZenMoney не найден.");
      if (category !== null && !deps.categories().some(row => row.id === category && !row.hidden)) {
        throw new AccountError("invalid", "Категория не найдена.");
      }
      store.setTagCategory(tag, category);
      store.record(actor, "mapTag", { tag, category });
      return { tag, category };
    },
    /** Small slice 20: the owner's answer on a ZenMoney account not bound in Ledger; earlier operations stay as they are. */
    answerOutside: (actor: string, zmAccount: string, answer: OutsideAnswer) => outside.answer(actor, zmAccount, answer),
    previewOutside: (zmAccount: string) => outside.preview(zmAccount),
    applyOutside: (actor: string, zmAccount: string, confirmation: string) => outside.apply(actor, zmAccount, confirmation),
    /**
     * «Создать» for «в выписке нет» takes the operation as ZenMoney has it now (tails, money 3): the caller syncs first, so
     * one deleted there since the last sync is not created from the stored copy.
     */
    createsMissing: (key: string, action: string) => action === "separate"
      && ledger.decisions().some(decision => decision.key === key && decision.kind === "problem" && decision.reason === missingReason),
    resolve(actor: string, key: string, action: "link" | "separate" | "dismiss", candidate?: string) {
      const result = ledger.resolve(key, action, candidate);
      if (result === false) throw new AccountError("not_found", "Решение уже принято или больше не нужно.");
      if (result === null) throw new AccountError("invalid", "Это действие к решению не подходит.");
      store.record(actor, "resolve", { key, action });
      if (action !== "dismiss") deps.stored();
      return { resolved: true as const };
    },
  };
}

export type ZenmoneyService = ReturnType<typeof createZenmoneyService>;
