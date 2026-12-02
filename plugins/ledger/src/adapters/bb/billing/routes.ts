import {
  defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi, type ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { assertDirectCompensationsAllowed, calculateDirect, calculateItq, calculateProjectWork } from "../../../core/billing/calculation.ts";
import { BillingError, billingSchemas, calculation, contractPolicy, staleCalculationMessages } from "../../../core/billing/contracts.ts";
import type { BillingKey, CalendarMonth, Compensation, selection } from "../../../core/billing/contracts.ts";
import type { BillingRatesResult } from "../../../core/billing-fx/rates.ts";
import { lastWorkingDate, type BillingCalendar } from "../../../core/billing-fx/calendar.ts";
import { generalExpenseProject } from "../../../core/expenses/contracts.ts";
import { timeSchemas } from "../../../core/time/contract.ts";
import { conversionCurrencyMessage, id, RegistryError, type Actor, type Settlement } from "../../../core/registry/model.ts";
import { readItqOfficialRates } from "../billing-fx/cbr.ts";
import { decodeOriginal } from "../expenses/original-format.ts";
import { openExpenseStore } from "../expenses/store.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { createRegistryStore } from "../registry/store.ts";
import { expenseEligibility } from "./compensations.ts";
import { importedInvoices } from "./imported.ts";
import { billingVersionFor, contractPolicyFor } from "./policy.ts";
import { prepareInvoicePdf } from "./pdf.ts";
import { openBillingStore } from "./store.ts";

export const billingRpc = defineRpcContract(billingSchemas);

export type BillingDependencies = {
  archive: string;
  registry?: ReturnType<typeof createRegistryStore>;
  resolveActor: (context: ExperimentalPluginRpcHandlerContext) => Actor | null;
  beforeClose?: (month: string, settlement: Settlement) => void;
  compensationSummary?: (month: string, contractId: string) => Pick<z.output<typeof billingSchemas["billing.overview"]["output"]>,
    "compensationEurMinor" | "compensationNeedsConversion">;
  billingCalendar?: (month: string) => BillingCalendar | null;
  readCalendar?: (month: string, signal: AbortSignal) => Promise<CalendarMonth>;
  /**
   * Decides an incomplete Jira period for one client's contract: complete when every incomplete instance belongs
   * to other clients; otherwise the reason naming the client's connection, or null for the calendar's own refusal.
   */
  jiraGate?: (clientId: string, incomplete: readonly string[] | undefined, signal: AbortSignal) =>
    Promise<{ complete: true } | { complete: false; reason: string | null }>;
  readRates?: (month: string, signal: AbortSignal) => Promise<BillingRatesResult>;
  now?: () => Date;
};

function refuse(code: BillingError["code"], message: string): never {
  throw new BillingError(code, message);
}

function asFile(bytes: Buffer) {
  return { contentBase64: bytes.toString("base64"), sha256: sha256(bytes) };
}

export function registerBillingRoutes(bb: BbPluginApi, deps: BillingDependencies) {
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  id.parse(deps.archive);
  const registry = deps.registry ?? createRegistryStore(db);
  const expenses = openExpenseStore(storage);
  const store = openBillingStore(db);

  const now = deps.now ?? (() => new Date());

  function authorizeOwner(context: ExperimentalPluginRpcHandlerContext) {
    context.experimental_signal.throwIfAborted();
    const actor = deps.resolveActor(context);
    if (actor?.role !== "owner" || !id.safeParse(actor.id).success) {
      refuse("forbidden", "Недостаточно прав для расчётов.");
    }
    return actor;
  }

  function authorize(key: Pick<BillingKey, "contractId">, context: ExperimentalPluginRpcHandlerContext, calculating: boolean) {
    const actor = authorizeOwner(context);
    const contract = registry.contract(actor, key.contractId);
    const settlement = contract && registry.settlementForContract(actor, { clientId: contract.clientId, contractId: contract.id });
    if (calculating && contract && !settlement) refuse("conflict", "В договоре не настроены расчёты.");
    if (!contract || settlement?.contour !== "autonomo") refuse("forbidden", "Расчёт месяца доступен только договорам autónomo.");
    return { actor, contract, settlement };
  }

  function resolvedArchive(contractId: string | undefined, context: ExperimentalPluginRpcHandlerContext) {
    if (contractId) return authorize({ contractId }, context, false).contract.importedArchive;
    authorizeOwner(context);
    return deps.archive;
  }

  async function handleBilling<T>(handle: () => T | Promise<T>): Promise<T> {
    try {
      return await handle();
    } catch (error) {
      if (error instanceof BillingError || error instanceof RegistryError) {
        throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      }
      throw error;
    }
  }

  function run<T>(
    key: BillingKey, context: ExperimentalPluginRpcHandlerContext, handle: (access: ReturnType<typeof authorize>) => T | Promise<T>, calculating = false,
  ): Promise<T> {
    return handleBilling(() => handle(authorize(key, context, calculating)));
  }

  function findProject(actor: Actor, projectId: string) {
    let after: number | undefined;
    do {
      const page = registry.list(actor, "project", { after, limit: 100 });
      const value = page.items.find(row => row.kind === "project" && row.id === projectId);
      if (value?.kind === "project") return value;
      after = page.next ?? undefined;
    } while (after !== undefined);
    return refuse("not_found", "Связанная запись реестра не найдена.");
  }

  function collect(input: z.infer<typeof selection>, actor: Actor, clientId: string): Compensation[] {
    const seen = new Set<string>();
    return input.compensations.map(({ projectId, expenseId, eurMinor, basis, originalIds }) => {
      const project = findProject(actor, projectId);
      if (project.clientId !== clientId) refuse("invalid", "Расход относится к другому клиенту.");
      const expenseKey = JSON.stringify([projectId, expenseId]);
      if (seen.has(expenseKey)) refuse("invalid", "Расход включён в компенсации несколько раз.");
      seen.add(expenseKey);
      if (new Set(originalIds).size !== originalIds.length) refuse("invalid", "Оригинал указан несколько раз.");
      let after = "";
      let expense;
      do {
        const page = expenses.list(projectId, after);
        expense = page.find(row => row.id === expenseId);
        after = page.at(-1)?.id ?? "";
      } while (!expense && after && after < expenseId);
      if (!expense) return refuse("not_found", "Расход для компенсации не найден.");
      const eligibility = expenseEligibility(db, input, { projectId, expenseId, date: expense.date });
      if (eligibility === "claimed") refuse("conflict", "Расход уже включён в другой расчёт.");
      if (eligibility === "unavailable") {
        refuse("invalid", "Для расхода нет ставки по этому договору на дату расхода.");
      }
      const requested = new Set(originalIds);
      const originals = [];
      for (const { bytes: _bytes, ...original } of expenses.readOriginals(projectId)) {
        if (original.expenseId === expenseId && requested.delete(original.id)) originals.push(original);
        if (!requested.size) break;
      }
      if (requested.size) refuse("not_found", "Оригинал не относится к выбранному расходу или отсутствует.");
      return { projectId, expenseId, eurMinor, basis, expense, originals };
    });
  }

  const readCalendar = deps.readCalendar ?? ((month: string, signal: AbortSignal) => bb.sdk.plugins.callRpc({
    pluginId: "makosh-ledger", method: "time.calendar", signal,
    input: { view: "month", anchor: `${month}-01` }, outputSchema: timeSchemas["time.calendar"].output,
  }));
  const readRates = deps.readRates ?? ((month: string, signal: AbortSignal) =>
    readItqOfficialRates(month, deps.billingCalendar?.(month), (url, init) => fetch(url, {
      ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    })));

  function requirePolicy(key: BillingKey, { actor, contract, settlement }: ReturnType<typeof authorize>) {
    const conversion = contract.conversion;
    if (!conversion) refuse("conflict", "В договоре не выбрано правило пересчёта валюты.");
    if (conversion.kind === "none") {
      const version = billingVersionFor(registry, actor, key);
      if (!version) refuse("conflict", "Условия договора не подтверждены.");
      return { kind: conversion.kind, versionId: version.id, currency: settlement.currency };
    }
    if (settlement.currency !== "EUR") refuse("conflict", conversionCurrencyMessage);
    const policy = contractPolicy.safeParse(contractPolicyFor(registry, actor, key));
    if (!policy.success) refuse("conflict", "Условия договора не подтверждены.");
    return { kind: conversion.kind, contract: policy.data };
  }

  async function preview(input: z.infer<typeof selection>, context: ExperimentalPluginRpcHandlerContext, initial: ReturnType<typeof authorize>) {
    const signal = context.experimental_signal;
    const key = { contractId: input.contractId, month: input.month };
    if (input.compensations.some(row => row.projectId === generalExpenseProject)) {
      refuse("invalid", "Общий расход не компенсируется клиентом.");
    }
    const initialPolicy = requirePolicy(key, initial);
    const [calendar, exchange] = await Promise.all([
      readCalendar(input.month, signal),
      initialPolicy.kind === "cbr_surcharge" ? readRates(input.month, signal) : null,
    ]);
    const access = authorize(key, context, true);
    const policy = requirePolicy(key, access);
    if (policy.kind !== initialPolicy.kind) refuse("conflict", staleCalculationMessages.policy);
    const { actor, settlement } = access;
    let calendarSnapshot = timeSchemas["time.calendar"].output.parse(calendar);
    if (calendarSnapshot.jiraComplete === false && deps.jiraGate) {
      const gate = await deps.jiraGate(settlement.clientId, calendarSnapshot.jiraIncomplete, signal);
      if (gate.complete) calendarSnapshot = { ...calendarSnapshot, jiraComplete: true };
      else if (gate.reason) refuse("conflict", gate.reason);
    }
    const rateOn = (query: Parameters<typeof registry.rateOn>[1]) => registry.rateOn(actor, query);
    let confirmationId: string | null = null;
    const base = { month: input.month, calendar: calendarSnapshot };
    let value;
    if (policy.kind === "none") {
      assertDirectCompensationsAllowed(policy.currency, input.compensations.length);
      value = calculateDirect({
        ...base, contractId: input.contractId, versionId: policy.versionId, currency: policy.currency,
        compensations: collect(input, actor, settlement.clientId),
      }, rateOn);
    } else {
      if (!exchange) refuse("conflict", "Курс для расчёта отсутствует.");
      confirmationId = exchange.status === "manual_confirmation_required" ? input.confirmationId ?? null : null;
      const confirmation = confirmationId ? store.confirmation(key, confirmationId) : null;
      if (confirmationId && !confirmation) refuse("not_found", "Подтверждённый снимок курса не найден.");
      if (confirmation && "date" in exchange && exchange.date !== confirmation.date) {
        refuse("invalid", "Подтверждение относится к другой дате курса.");
      }
      value = calculateItq({
        ...base, contract: policy.contract, fx: confirmation ?? exchange,
        compensations: collect(input, actor, settlement.clientId),
      }, rateOn);
    }
    const snapshot = calculation.parse(value);
    const digest = sha256(JSON.stringify(snapshot));
    const previous = store.current(key);
    return { calculation: snapshot, digest, savedVersion: previous?.version ?? 0, changed: previous?.digest !== digest, confirmationId };
  }

  function requireVersion(input: Parameters<typeof store.version>[0]) {
    return store.version(input) ?? refuse("not_found", "Сохранённая версия расчёта не найдена.");
  }

  bb.rpc.register(billingRpc, {
    "billing.preview": (input, context) => run(input, context, async access => {
      const { confirmationId: _confirmationId, ...result } = await preview(input, context, access);
      return result;
    }, true),
    "billing.overview": (key, context) => run(key, context, async () => {
      const calendar = timeSchemas["time.calendar"].output.parse(await readCalendar(key.month, context.experimental_signal));
      const { actor, contract, settlement } = authorize(key, context, true);
      const entries = calendar.entries.filter(row => row.target?.contractId === key.contractId
        && row.state === "submitted" && !row.needsReview);
      const seconds = entries.reduce((sum, row) => sum + (row.seconds ?? 0), 0);
      const direct = contract.conversion?.kind === "none";
      const currency = direct ? settlement.currency : "RUB";
      let minor: string | null;
      try {
        minor = calculateProjectWork(key.contractId, entries, calendar, currency, query => registry.rateOn(actor, query)).servicesMinor.toString();
      } catch (error) {
        if (!(error instanceof BillingError) || error.code !== "invalid") throw error;
        minor = null;
      }
      const compensation = !direct || currency === "EUR" ? deps.compensationSummary?.(key.month, key.contractId) : undefined;
      return {
        seconds, servicesRubMinor: direct ? null : minor,
        ...(direct ? { services: minor === null ? null : { currency, minor } } : {}),
        ...(compensation ?? { compensationEurMinor: null, compensationNeedsConversion: false }),
      };
    }, true),
    "billing.close": (input, context) => run(input, context, async access => {
      const value = await preview(input, context, access);
      const refreshed = authorize(input, context, true);
      requirePolicy(input, refreshed);
      const { actor, settlement } = refreshed;
      deps.beforeClose?.(input.month, settlement);
      if (value.digest !== input.expectedDigest) refuse("conflict", staleCalculationMessages.digest);
      return store.close({
        contractId: input.contractId, month: input.month, calculation: value.calculation, confirmationId: value.confirmationId,
        digest: value.digest, closedBy: actor.id, closedAt: now().toISOString(),
      }, input.expectedVersion);
    }, true),
    "billing.latest": (input, context) => run(input, context, () => store.current(input)),
    "billing.version": (input, context) => run(input, context, () => requireVersion(input)),
    "billing.confirmRates": (input, context) => run(input, context, ({ actor }) => {
      const { snapshot } = input;
      const expectedDate = lastWorkingDate(input.month, deps.billingCalendar?.(input.month));
      if (!snapshot.date.startsWith(`${input.month}-`) || (expectedDate && snapshot.date !== expectedDate)
        || snapshot.rates.RUB.value !== "1" || snapshot.rates.RUB.nominal !== 1) {
        refuse("invalid", "Дата или базовая котировка ручного подтверждения не соответствует расчёту.");
      }
      return store.confirm(input, { ...snapshot, status: "confirmed", confirmedBy: actor.id, confirmedAt: now().toISOString() });
    }),
    "billing.preparePdf": (input, context) => run(input, context, () => {
      const value = requireVersion(input);
      return asFile(prepareInvoicePdf(value.calculation, value.version));
    }),
    "billing.attach": (input, context) => run(input, context, ({ actor }) => {
      const { contentBase64, ...metadata } = input;
      const original = decodeOriginal(contentBase64);
      if (original?.format !== "application/pdf") return refuse("invalid", "Требуется исходный файл PDF.");
      return store.attach(metadata, original.bytes, actor.id, now().toISOString());
    }),
    "billing.documents": (input, context) => run(input, context, () => {
      requireVersion(input);
      return store.documents(input);
    }),
    "billing.file": (input, context) => run(input, context, () => {
      const item = store.readFile(input);
      return item ? asFile(item.bytes) : refuse("not_found", "Оригинал счёта не найден.");
    }),
    "billing.importedList": ({ contractId }, context) => handleBilling(() => {
      const archive = resolvedArchive(contractId, context);
      return archive ? billingSchemas["billing.importedList"].output.parse(importedInvoices(db, archive).list()) : [];
    }),
    "billing.importedFile": ({ archive, year, number, contractId }, context) => handleBilling(() => {
      if (archive !== resolvedArchive(contractId, context)) refuse("forbidden", "Недостаточно прав для доступа к архиву.");
      return asFile(importedInvoices(db, archive).read(year, number).bytes);
    }),
  }, { experimental_discoverable: false });

  // Trusted backup composition can stream issued and signed PDFs. Imported
  // MacTower PDFs and expense receipts remain in their canonical archives.
  return { readOriginals: store.readOriginals };
}
