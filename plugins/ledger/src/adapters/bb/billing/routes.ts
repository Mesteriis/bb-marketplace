import {
  defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi, type ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { calculateItq, calculateItqWork } from "../../../core/billing/calculation.ts";
import { BillingError, billingSchemas, calculation, contractPolicy } from "../../../core/billing/contracts.ts";
import type { BillingKey, CalendarMonth, Compensation, ContractPolicy, selection } from "../../../core/billing/contracts.ts";
import type { BillingRatesResult } from "../../../core/billing-fx/rates.ts";
import { lastWorkingDate, type BillingCalendar } from "../../../core/billing-fx/calendar.ts";
import { timeSchemas } from "../../../core/time/contract.ts";
import { id, RegistryError, type Actor, type RecordKind, type RegistryRecord } from "../../../core/registry/model.ts";
import { readItqOfficialRates } from "../billing-fx/cbr.ts";
import { decodeOriginal } from "../expenses/original-format.ts";
import { openExpenseStore } from "../expenses/store.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { createRegistryStore } from "../registry/store.ts";
import { importedInvoices } from "./imported.ts";
import { prepareInvoicePdf } from "./pdf.ts";
import { openBillingStore } from "./store.ts";

export const billingRpc = defineRpcContract(billingSchemas);
const october = "2026-10";

export type BillingDependencies = {
  contractId: string;
  archive: string;
  // Only trusted composition supplies the contract and the policy agreed for this period.
  policy: (key: BillingKey) => ContractPolicy | null;
  resolveActor: (context: ExperimentalPluginRpcHandlerContext) => Actor | null;
  beforeClose?: (month: string) => void;
  compensationSummary?: (month: string) => Pick<z.output<typeof billingSchemas["billing.overview"]["output"]>,
    "compensationEurMinor" | "compensationNeedsConversion">;
  billingCalendar?: (month: string) => BillingCalendar | null;
  readCalendar?: (month: string, signal: AbortSignal) => Promise<CalendarMonth>;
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
  id.parse(deps.contractId);
  id.parse(deps.archive);
  const registry = createRegistryStore(db);
  const expenses = openExpenseStore(storage);
  const store = openBillingStore(db);
  const imported = importedInvoices(db, deps.archive);
  const now = deps.now ?? (() => new Date());

  function authorizeOwner(context: ExperimentalPluginRpcHandlerContext) {
    context.experimental_signal.throwIfAborted();
    const actor = deps.resolveActor(context);
    if (actor?.role !== "owner" || !id.safeParse(actor.id).success) {
      refuse("forbidden", "Недостаточно прав для расчётов.");
    }
    return actor;
  }

  function authorize(key: BillingKey, context: ExperimentalPluginRpcHandlerContext) {
    const actor = authorizeOwner(context);
    if (key.contractId !== deps.contractId) refuse("forbidden", "Недостаточно прав для расчётов по договору.");
    return actor;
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
    key: BillingKey, context: ExperimentalPluginRpcHandlerContext, handle: (actor: Actor) => T | Promise<T>,
  ): Promise<T> {
    return handleBilling(() => handle(authorize(key, context)));
  }

  function registryRecord<K extends RecordKind>(actor: Actor, kind: K, recordId: string): Extract<RegistryRecord, { kind: K }> {
    let after: number | undefined;
    do {
      const page = registry.list(actor, kind, { after, limit: 100 });
      const value = page.items.find((row): row is Extract<RegistryRecord, { kind: K }> => row.kind === kind && row.id === recordId);
      if (value) return value;
      after = page.next ?? undefined;
    } while (after !== undefined);
    return refuse("not_found", "Связанная запись реестра не найдена.");
  }

  function collect(input: z.infer<typeof selection>, actor: Actor, clientId: string): Compensation[] {
    const seen = new Set<string>();
    return input.compensations.map(({ projectId, expenseId, eurMinor, basis, originalIds }) => {
      const project = registryRecord(actor, "project", projectId);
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

  function fresh(key: BillingKey) {
    if (key.month === october) refuse("conflict", "Согласованный октябрь 2026 года сохранён в архиве счёта №5.");
  }

  const readCalendar = deps.readCalendar ?? ((month: string, signal: AbortSignal) => bb.sdk.plugins.callRpc({
    pluginId: "makosh-ledger", method: "time.calendar", signal,
    input: { view: "month", anchor: `${month}-01` }, outputSchema: timeSchemas["time.calendar"].output,
  }));
  const readRates = deps.readRates ?? ((month: string, signal: AbortSignal) =>
    readItqOfficialRates(month, deps.billingCalendar?.(month), (url, init) => fetch(url, {
      ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    })));

  async function preview(input: z.infer<typeof selection>, context: ExperimentalPluginRpcHandlerContext) {
    const signal = context.experimental_signal;
    fresh(input);
    const key = { contractId: input.contractId, month: input.month };
    const [calendar, exchange] = await Promise.all([readCalendar(input.month, signal), readRates(input.month, signal)]);
    const actor = authorize(key, context);
    const contract = contractPolicy.safeParse(deps.policy(key));
    if (!contract.success || contract.data.contractId !== input.contractId) refuse("conflict", "Условия договора не подтверждены.");
    const calendarSnapshot = timeSchemas["time.calendar"].output.parse(calendar);
    const version = registryRecord(actor, "contractVersion", contract.data.versionId);
    if (version.contractId !== input.contractId || version.startsOn > calendarSnapshot.through || version.source !== contract.data.source) {
      refuse("conflict", "Версия договора не подтверждена реестром.");
    }
    const party = registryRecord(actor, "contract", input.contractId);
    const confirmationId = exchange.status === "manual_confirmation_required" ? input.confirmationId ?? null : null;
    const confirmation = confirmationId ? store.confirmation(key, confirmationId) : null;
    if (confirmationId && !confirmation) refuse("not_found", "Подтверждённый снимок курса не найден.");
    if (confirmation && "date" in exchange && exchange.date !== confirmation.date) {
      refuse("invalid", "Подтверждение относится к другой дате курса.");
    }
    const value = calculation.parse(calculateItq({
      month: input.month, contract: contract.data, calendar: calendarSnapshot,
      fx: confirmation ?? exchange, compensations: collect(input, actor, party.clientId),
    }, query => registry.rateOn(actor, query)));
    const digest = sha256(JSON.stringify(value));
    const previous = store.current(key);
    return { calculation: value, digest, savedVersion: previous?.version ?? 0, changed: previous?.digest !== digest, confirmationId };
  }

  function requireVersion(input: Parameters<typeof store.version>[0]) {
    return store.version(input) ?? refuse("not_found", "Сохранённая версия расчёта не найдена.");
  }

  function historical(key: BillingKey) {
    if (key.month !== october) refuse("not_found", "Для периода нет согласованного исторического счёта.");
    const row = imported.read(2026, 5);
    if (row.period !== october || row.currency !== "EUR" || row.minor !== "717500") {
      throw new Error("Счёт №5 не совпадает с согласованным архивом.");
    }
    return {
      ...asFile(row.bytes), archive: deps.archive, number: 5 as const,
      servicesEurMinor: "646000" as const, compensationEurMinor: "71500" as const, totalEurMinor: "717500" as const,
    };
  }

  bb.rpc.register(billingRpc, {
    "billing.preview": (input, context) => run(input, context, async () => {
      const { confirmationId: _confirmationId, ...result } = await preview(input, context);
      return result;
    }),
    "billing.overview": (key, context) => run(key, context, async () => {
      const calendar = timeSchemas["time.calendar"].output.parse(await readCalendar(key.month, context.experimental_signal));
      const actor = authorize(key, context);
      const entries = calendar.entries.filter(row => row.target?.contractId === key.contractId
        && row.state === "submitted" && !row.needsReview);
      const seconds = entries.reduce((sum, row) => sum + (row.seconds ?? 0), 0);
      let servicesRubMinor: string | null;
      try {
        servicesRubMinor = calculateItqWork(key.contractId, entries, calendar, query => registry.rateOn(actor, query)).servicesRubMinor.toString();
      } catch (error) {
        if (!(error instanceof BillingError) || error.code !== "invalid") throw error;
        servicesRubMinor = null;
      }
      return { seconds, servicesRubMinor, ...(deps.compensationSummary?.(key.month)
        ?? { compensationEurMinor: null, compensationNeedsConversion: false }) };
    }),
    "billing.close": (input, context) => run(input, context, async () => {
      const value = await preview(input, context);
      const actor = authorize({ contractId: input.contractId, month: input.month }, context);
      deps.beforeClose?.(input.month);
      if (value.digest !== input.expectedDigest) refuse("conflict", "Данные изменились после предпросмотра.");
      return store.close({
        contractId: input.contractId, month: input.month, calculation: value.calculation, confirmationId: value.confirmationId,
        digest: value.digest, closedBy: actor.id, closedAt: now().toISOString(),
      }, input.expectedVersion);
    }),
    "billing.latest": (input, context) => run(input, context, () => store.current(input)),
    "billing.version": (input, context) => run(input, context, () => requireVersion(input)),
    "billing.confirmRates": (input, context) => run(input, context, (actor) => {
      fresh(input);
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
    "billing.attach": (input, context) => run(input, context, actor => {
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
    "billing.importedList": (_input, context) => handleBilling(() => {
      authorizeOwner(context);
      return billingSchemas["billing.importedList"].output.parse(imported.list());
    }),
    "billing.importedFile": ({ archive, year, number }, context) => handleBilling(() => {
      authorizeOwner(context);
      if (archive !== deps.archive) refuse("forbidden", "Недостаточно прав для доступа к архиву.");
      return asFile(imported.read(year, number).bytes);
    }),
    "billing.historical": (input, context) => run(input, context, () => historical(input)),
  }, { experimental_discoverable: false });

  // Trusted backup composition can stream issued and signed PDFs. Imported
  // MacTower PDFs and expense receipts remain in their canonical archives.
  return { readOriginals: store.readOriginals };
}
