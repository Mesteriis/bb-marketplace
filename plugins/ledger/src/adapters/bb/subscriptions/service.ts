// The owner's subscriptions: found in the labelled operations of «Личные финансы» on every read, decisions stored.
import type { Category } from "../../../core/personal/categories.ts";
import type { PersonalOperation } from "../../../core/personal/contract.ts";
import { RuleError, textMatcher } from "../../../core/personal/rules.ts";
import { regionOf } from "../../../core/personal/summary.ts";
import type { ManualInput, SubscriptionChange, SubscriptionFilter } from "../../../core/subscriptions/contract.ts";
import { addMonths } from "../../../core/subscriptions/dates.ts";
import { forecast, type Horizon } from "../../../core/subscriptions/forecast.ts";
import type { Charge, Decision, DetectedDecision, ManualDecision, Subscription, SubscriptionView } from "../../../core/subscriptions/model.ts";

type ManualDecisionShape = ManualDecision;
import { resolveSubscriptions } from "../../../core/subscriptions/resolve.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { registryTransaction } from "../registry/migration.ts";
import type { SubscriptionStore } from "./store.ts";

export class SubscriptionError extends Error {
  readonly code: "invalid" | "not_found" | "conflict";
  constructor(code: "invalid" | "not_found" | "conflict", message: string) {
    super(message);
    this.code = code;
  }
}

type Actor = { id: string };
type Key = { account: string; id: string };
const keyOf = (account: string, id: string) => JSON.stringify([account, id]);
const maxRefs = 5000;
const labelBatch = 500;

export function createSubscriptions(deps: {
  db: ImportDatabase; store: SubscriptionStore; today(): string;
  /** Every operation of the owner's accounts with its labels (ZenMoney-deleted ones already left out). */
  operations(): Promise<PersonalOperation[]>;
  categories(): readonly Category[];
  accounts(): readonly { id: string; country: string; archived?: boolean }[];
  /** «Личные финансы» labels as the owner: the way «Применить к её операциям» changes operations. */
  label(actor: Actor, input: { operations: Key[]; sphere: "personal" | "business"; category?: string }): Promise<{ changed: number }>;
  /** Registry clients: who may reimburse a subscription. */
  clients?(): readonly { id: string; name: string }[];
  /** Operations ZenMoney holds a decision for (by `keyOf`): they wait, out of the subscriptions. */
  waiting?(): ReadonlySet<string>;
}) {
  const { db, store } = deps;

  const view = ({ operations, ...row }: Subscription): SubscriptionView => ({ ...row, operationsCount: operations.length });
  const indexes = new WeakMap<readonly Subscription[], Map<string, { id: string; title: string }>>();
  function indexOf(subscriptions: readonly Subscription[]) {
    let result = indexes.get(subscriptions);
    if (result) return result;
    result = new Map();
    for (const row of subscriptions) {
      if (row.hidden) continue;
      for (const item of row.operations) result.set(keyOf(item.account, item.id), { id: row.id, title: row.title });
    }
    indexes.set(subscriptions, result);
    return result;
  }
  const chargeOf = (row: PersonalOperation): Charge => ({ account: row.account, id: row.id, date: row.date, minor: row.minor,
    currency: row.currency, description: row.description, region: row.region, sphere: row.sphere, category: row.category });

  /**
   * The database's version as this connection sees it: every write of operations, labels, transfers, ZenMoney links or
   * decisions changes it, so a search over an unchanged base is reused (`personal.operations` asks on every page).
   */
  const version = () => Number(db.prepare("SELECT total_changes() AS changes").get()?.changes ?? 0);
  let cached: { version: number; today: string; rows: readonly PersonalOperation[]; result: ReturnType<typeof search> } | undefined;

  function compute(rows: readonly PersonalOperation[]) {
    const today = deps.today();
    const now = version();
    if (cached && cached.version === now && cached.today === today) return cached.result;
    const result = search(rows, today);
    cached = { version: now, today, rows, result };
    return result;
  }

  function search(rows: readonly PersonalOperation[], today: string) {
    const waiting = deps.waiting?.() ?? new Set<string>();
    const charges = rows.filter(row => !waiting.has(keyOf(row.account, row.id))).map(chargeOf);
    const decisions = store.decisions();
    // The owner's own «Табак» is a habit like the built-in groceries or café: not proposed by itself.
    const excludedCategories = new Set(deps.categories().filter(row => /табак/iu.test(row.name)).map(row => row.id));
    return { decisions, subscriptions: resolveSubscriptions(charges, decisions, today,
      { excludedCategories, ...deps.clients ? { clients: new Set(deps.clients().map(row => row.id)) } : {} }) };
  }

  async function state() {
    // An unchanged base needs neither the operations read again nor the search.
    if (cached && cached.version === version() && cached.today === deps.today()) return { rows: cached.rows, ...cached.result };
    const rows = await deps.operations();
    return { rows, ...compute(rows) };
  }

  function find(subscriptions: readonly Subscription[], id: string) {
    const found = subscriptions.find(row => row.id === id);
    if (!found) throw new SubscriptionError("not_found", "Подписка не найдена.");
    return found;
  }

  function requireCategory(id: string | null | undefined) {
    if (!id) return;
    const found = deps.categories().find(row => row.id === id);
    if (!found) throw new SubscriptionError("invalid", "Категория не найдена.");
    if (found.type !== "expense") throw new SubscriptionError("invalid", "Подписка — расход: категория дохода не подходит.");
    if (found.hidden) throw new SubscriptionError("invalid", "Категория скрыта.");
  }

  function checkMatch(match: ManualInput["match"] | null | undefined) {
    if (!match) return;
    try {
      textMatcher(match);
    } catch (error) {
      if (error instanceof RuleError) throw new SubscriptionError("invalid", error.message);
      throw error;
    }
  }

  /** Amount bounds in order; a day of the period only for months, quarters and years. */
  function checkConstraints(period: string, minMinor?: string, maxMinor?: string, day?: { day: number; tolerance: number }) {
    if (minMinor && maxMinor && BigInt(minMinor) > BigInt(maxMinor)) {
      throw new SubscriptionError("invalid", "Нижняя граница суммы больше верхней.");
    }
    if (day && period === "week") throw new SubscriptionError("invalid", "День задаётся для месяца, квартала или года, не для недели.");
  }

  function requireClient(id: string | null | undefined) {
    if (id && !(deps.clients?.() ?? []).some(row => row.id === id)) throw new SubscriptionError("invalid", "Клиент не найден в реестре.");
  }

  const refsOf = (row: Subscription) => row.operations.slice(-maxRefs).map(item => [item.account, item.id] as [string, string]);

  /**
   * The stored decision of a subscription, or a fresh one for a found subscription the owner has not touched yet: its
   * anchor is the operations he sees now, and stays as it is on later changes.
   */
  function decisionFor(decisions: readonly Decision[], row: Subscription): Decision {
    const stored = decisions.find(item => item.id === row.id);
    return stored ?? { id: row.id, kind: "detected", anchor: refsOf(row),
      seen: { title: row.title, currency: row.currency, region: row.region, period: row.period } };
  }

  /** Writes the decisions that changed (and removes `remove`) and journals them; the subscription after the change. */
  async function write(actor: Actor, id: string, action: string,
    edit: (current: Decision, row: Subscription, all: readonly Subscription[], decisions: readonly Decision[]) => { save: Decision[]; remove?: string[] },
    detail: Record<string, unknown> = {}) {
    const rows = await deps.operations();
    registryTransaction(db, () => {
      const { decisions, subscriptions } = compute(rows);
      const row = find(subscriptions, id);
      const next = edit(decisionFor(decisions, row), row, subscriptions, decisions);
      let written = 0;
      for (const item of next.save) if (store.save(item)) written++;
      for (const item of next.remove ?? []) if (store.remove(item)) written++;
      // The journal keeps what the owner changed: it stays readable if the subscription's operations are ever gone.
      if (written) store.record(actor.id, action, { id, ...detail });
    });
    return view(find(compute(rows).subscriptions, id));
  }

  /**
   * What «Применить к её операциям» would change: its operations whose sphere or category differ from the subscription's.
   * Operations the owner labelled by hand are counted apart and left alone unless `overwriteManual`. The token covers the
   * current labels and the last application, so a preview after the owner relabelled by hand is a new one.
   */
  function previewOf(row: Subscription, rows: readonly PersonalOperation[], stored: Decision | undefined, overwriteManual: boolean) {
    const own = new Set(row.operations.map(item => keyOf(item.account, item.id)));
    const differing = rows.filter(item => own.has(keyOf(item.account, item.id))
      && (item.sphere !== row.sphere || (row.category !== null && item.category !== row.category)));
    const manual = differing.filter(item => item.source === "owner").length;
    const chosen = overwriteManual ? differing : differing.filter(item => item.source !== "owner");
    const writes = chosen.map(item => ({ account: item.account, id: item.id }));
    const token = sha256(JSON.stringify(["subscription-apply-v2", row.id, row.sphere, row.category, overwriteManual,
      stored?.applied?.token ?? null, chosen.map(item => [item.account, item.id, item.sphere, item.category, item.source])]));
    return { writes, result: { id: row.id, count: writes.length, manual, overwriteManual, sphere: row.sphere, category: row.category, token } };
  }

  return {
    /** For «Личные финансы»: the visible subscription of each operation (by `keyOf`). */
    index(rows: readonly PersonalOperation[]) {
      compute(rows);
      return indexOf(cached!.result.subscriptions);
    },
    /**
     * For the answer of a label change: the index of a search over the base as it is now, or none — never a stale one
     * (the page is read again right after the change, with a fresh search).
     */
    recentIndex() {
      return cached && cached.version === version() && cached.today === deps.today() ? indexOf(cached.result.subscriptions)
        : new Map<string, { id: string; title: string }>();
    },

    /** Every subscription with its charges, and the amount bounds of the manual ones («Бюджет»: mandatory payments). */
    async full() {
      const { subscriptions, decisions } = await state();
      const bounds = new Map(decisions.flatMap(row => row.kind === "manual" && (row.minMinor || row.maxMinor)
        ? [[row.id, { minMinor: row.minMinor, maxMinor: row.maxMinor }] as const] : []));
      return { subscriptions, bounds };
    },

    async list(filter: SubscriptionFilter) {
      const { subscriptions } = await state();
      const today = deps.today();
      const rows = subscriptions.filter(row => (filter.hidden ? row.hidden : !row.hidden)
        && (!filter.region || row.region === filter.region) && (!filter.sphere || row.sphere === filter.sphere)
        && (!filter.state || row.state === filter.state));
      return { today, rows: rows.map(view), upcoming: forecast(subscriptions, today, "30d"),
        clients: (deps.clients?.() ?? []).map(({ id, name }) => ({ id, name })) };
    },

    async get(id: string) {
      const { subscriptions, rows } = await state();
      const row = find(subscriptions, id);
      const byKey = new Map(rows.map(item => [keyOf(item.account, item.id), item]));
      const stored = row.origin === "manual" ? store.decisions().find(item => item.id === row.id) : undefined;
      return {
        subscription: view(row),
        // A manual one's template bounds: the card edits them in place.
        template: stored?.kind === "manual" ? { ...stored.match ? { match: stored.match } : {},
          ...stored.minMinor ? { minMinor: stored.minMinor } : {}, ...stored.maxMinor ? { maxMinor: stored.maxMinor } : {},
          ...stored.day ? { day: stored.day } : {} } : null,
        operations: [...row.operations].reverse().map(item => ({ ...item,
          accountTitle: byKey.get(keyOf(item.account, item.id))?.accountTitle ?? item.account })),
      };
    },

    async create(actor: Actor, input: ManualInput) {
      requireCategory(input.category);
      checkMatch(input.match);
      checkConstraints(input.period, input.minMinor, input.maxMinor, input.day);
      requireClient(input.reimbursedBy);
      const account = input.account ? deps.accounts().find(row => row.id === input.account) : undefined;
      if (input.account && !account) throw new SubscriptionError("invalid", "Счёт не найден.");
      const region = account ? regionOf(account.country) : input.region;
      if (!region) throw new SubscriptionError("invalid", "Укажите регион: Испания или Россия.");
      if (account && input.region && input.region !== region) {
        throw new SubscriptionError("invalid", "Регион подписки не совпадает со страной счёта.");
      }
      const body: Decision = {
        id: input.id, kind: "manual", title: input.title, ...input.match ? { match: input.match } : {},
        ...input.account ? { account: input.account } : {}, minor: input.minor, currency: input.currency, region,
        period: input.period, nextDate: input.nextDate, sphere: input.sphere, category: input.category,
        ...input.minMinor ? { minMinor: input.minMinor } : {}, ...input.maxMinor ? { maxMinor: input.maxMinor } : {},
        ...input.day ? { day: input.day } : {}, ...input.reimbursedBy ? { reimbursedBy: input.reimbursedBy } : {},
      };
      const rows = await deps.operations();
      registryTransaction(db, () => {
        const existing = store.decisions().find(row => row.id === input.id);
        if (existing) {
          const { hidden: _, cancelled: __, applied: ___, ...plain } = existing as Decision & { hidden?: true; cancelled?: string; applied?: unknown };
          if (JSON.stringify(plain) !== JSON.stringify(body)) throw new SubscriptionError("conflict", "Подписка с этим идентификатором уже есть.");
          return;
        }
        store.save(body);
        store.record(actor.id, "create", { id: input.id });
      });
      return view(find(compute(rows).subscriptions, input.id));
    },

    update(actor: Actor, input: SubscriptionChange) {
      requireCategory(input.category);
      checkMatch(input.match);
      return write(actor, input.id, "update", current => {
        // A client gone from the registry stays on the subscription: other fields save, a new client must exist.
        if (input.reimbursedBy !== current.reimbursedBy) requireClient(input.reimbursedBy);
        if (current.kind === "detected" && (input.nextDate !== undefined || input.match !== undefined || input.minMinor !== undefined
          || input.maxMinor !== undefined || input.day !== undefined)) {
          throw new SubscriptionError("invalid", "Дата, шаблон, границы суммы и день меняются только у подписки, заведённой вручную.");
        }
        const next = { ...current } as Record<string, unknown>;
        for (const field of ["title", "period", "minor", "sphere", "category", "nextDate"] as const) {
          if (input[field] !== undefined) next[field] = input[field];
        }
        // `null` takes a template field or «Возмещает» away.
        for (const field of ["match", "minMinor", "maxMinor", "day", "reimbursedBy"] as const) {
          if (input[field] === null) delete next[field];
          else if (input[field] !== undefined) next[field] = input[field];
        }
        if (current.kind === "manual") {
          const changed = next as ManualDecisionShape;
          checkConstraints(changed.period, changed.minMinor, changed.maxMinor, changed.day);
        }
        return { save: [next as Decision] };
      }, Object.fromEntries(Object.entries(input).filter(([field]) => field !== "id")));
    },

    /**
     * `other` becomes a part of `id`: its anchor and its own parts join `id`'s, its decision goes (a chain C→A→T ends as one
     * subscription). A repeat after a lost answer finds the part already there and writes nothing.
     */
    merge(actor: Actor, id: string, other: string) {
      if (id === other) throw new SubscriptionError("invalid", "Подписку нельзя объединить саму с собой.");
      return write(actor, id, "merge", (current, row, all, decisions) => {
        if (current.kind !== "detected") throw new SubscriptionError("invalid", "Объединяются только найденные подписки.");
        if ((current.merged ?? []).some(part => part.from === other)) return { save: [] };
        const second = find(all, other);
        if (second.origin !== "detected") throw new SubscriptionError("invalid", "Объединяются только найденные подписки.");
        if (second.currency !== row.currency) throw new SubscriptionError("invalid", "Подписки в разных валютах не объединяются.");
        const absorbed = decisionFor(decisions, second) as DetectedDecision;
        const merged = [...current.merged ?? [], { from: other, anchor: absorbed.anchor }, ...absorbed.merged ?? []];
        if (merged.length > 50) throw new SubscriptionError("invalid", "В одной подписке не больше 50 объединённых.");
        return { save: [{ ...current, merged }], remove: decisions.some(item => item.id === other) ? [other] : [] };
      }, { other });
    },

    /** «Разъединить»: the part leaves the subscription and is shown on its own again (without the decisions it had). */
    unmerge(actor: Actor, id: string, part: string) {
      return write(actor, id, "unmerge", current => {
        if (current.kind !== "detected" || !(current.merged ?? []).some(item => item.from === part)) return { save: [] };
        const merged = (current.merged ?? []).filter(item => item.from !== part);
        const next = { ...current } as DetectedDecision;
        if (merged.length) next.merged = merged;
        else delete next.merged;
        return { save: [next] };
      }, { part });
    },

    /** «Да, подписка»: the decision, anchored on the operations as every other, makes it a subscription in the forecast. */
    confirm(actor: Actor, id: string, confirmed: boolean) {
      return write(actor, id, confirmed ? "confirm" : "unconfirm", current => {
        if (current.kind !== "detected") return { save: [] };
        const next = { ...current } as DetectedDecision;
        if (confirmed) next.confirmed = true;
        else delete next.confirmed;
        return { save: [next] };
      });
    },

    hide(actor: Actor, id: string, hidden: boolean) {
      return write(actor, id, hidden ? "hide" : "show", current => {
        const next = { ...current } as Decision & { hidden?: true };
        if (hidden) next.hidden = true;
        else delete next.hidden;
        return { save: [next] };
      });
    },

    /** «Отменена» from a day no later than a year ahead; charges before a future day stay in the forecast. */
    cancel(actor: Actor, id: string, date: string | null) {
      if (date && date > addMonths(deps.today(), 12)) {
        throw new SubscriptionError("invalid", "Дата отмены — не позже чем через год от сегодняшнего дня.");
      }
      return write(actor, id, date ? "cancel" : "resume", current => {
        const next = { ...current } as Decision & { cancelled?: string };
        if (date) next.cancelled = date;
        else delete next.cancelled;
        return { save: [next] };
      }, { date });
    },

    async previewApply(id: string, overwriteManual = false) {
      const { subscriptions, rows, decisions } = await state();
      return previewOf(find(subscriptions, id), rows, decisions.find(item => item.id === id), overwriteManual).result;
    },

    /**
     * Labels the subscription's operations with its sphere and category as the owner would, after the preview; answers
     * with the number of operations «Личные финансы» actually changed.
     */
    async applyToOperations(actor: Actor, id: string, confirmation: string, overwriteManual = false) {
      const { subscriptions, rows, decisions } = await state();
      const row = find(subscriptions, id);
      const stored = decisions.find(item => item.id === id);
      // A repeat of the applied request (e.g. after a lost answer) returns what it did then.
      if (stored?.applied?.token === confirmation) return { id, changed: stored.applied.changed };
      const { writes, result } = previewOf(row, rows, stored, overwriteManual);
      if (result.token !== confirmation) throw new SubscriptionError("conflict", "Предпросмотр устарел: посмотрите его снова.");
      let changed = 0;
      for (let start = 0; start < writes.length; start += labelBatch) {
        const answer = await deps.label(actor, { operations: writes.slice(start, start + labelBatch), sphere: row.sphere,
          ...row.category ? { category: row.category } : {} });
        changed += answer.changed;
      }
      registryTransaction(db, () => {
        store.save({ ...decisionFor(store.decisions(), row), applied: { token: confirmation, changed } } as Decision);
        store.record(actor.id, "apply", { id, changed });
      });
      return { id, changed };
    },

    async forecast(range: Horizon) {
      const { subscriptions } = await state();
      return forecast(subscriptions, deps.today(), range);
    },
  };
}

export type Subscriptions = ReturnType<typeof createSubscriptions>;
