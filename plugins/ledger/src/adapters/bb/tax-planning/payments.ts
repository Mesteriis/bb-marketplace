import type { AccountingContext } from "../reconciliation/accounting.ts";
import { type Actor } from "../../../core/registry/model.ts";
import { archivePeriodCode, obligationKey } from "../../../core/tax-planning/calendar.ts";
import {
  scopedLinkAnnualPayment, scopedMatchPayment, paymentMatch, requirePlanningOwner, TaxPlanningError, type SavedForecast,
} from "../../../core/tax-planning/model.ts";
import type { ArchiveKind, ArchiveRecord } from "../../../core/tax-archive/model.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import type { createReconciliation } from "../reconciliation/service.ts";
import type { createTaxArchiveStore } from "../tax-archive/store.ts";
import type { z } from "zod";

export type TaxBank = Pick<ReturnType<typeof createReconciliation>, "unmatched">;
type Archive = Pick<ReturnType<typeof createTaxArchiveStore>, "get" | "list">;

export function createTaxPaymentComparison(db: ImportDatabase, archive: Archive, bank: TaxBank, accounting?: AccountingContext) {
  function* records<K extends ArchiveKind>(actor: Actor, kind: K, periodId?: string) {
    let after: number | null = 0;
    while (after !== null) {
      const { items, next } = archive.list(actor, { kind, periodId, after, limit: 100 });
      for (const item of items) {
        if (item.kind !== kind) throw new Error("Тип записи архива AEAT не совпадает с запросом.");
        yield item as Extract<ArchiveRecord, { kind: K }>;
      }
      after = next;
    }
  }

  function bankMatch(paymentId: string) {
    const row = db.prepare("SELECT body FROM ledger_tax_planning_bank_matches WHERE payment_id=?").get(paymentId);
    return row ? paymentMatch.parse(JSON.parse(String(row.body))) : null;
  }

  function selection(taxpayerId: string, clientId?: string) {
    if (!accounting) return null;
    const context = accounting.taxSelection(taxpayerId, clientId);
    if (context === undefined) throw new TaxPlanningError("invalid", "Для плательщика требуется однозначный расчётный контур клиента.");
    return context;
  }

  function paymentSelection(owner: Actor, payment: Extract<ArchiveRecord, { kind: "payment" }>, clientId?: string) {
    const period = archive.get(owner, payment.periodId);
    if (period?.kind !== "period") throw new TaxPlanningError("invalid", "Не найден налоговый период платежа.");
    return selection(period.taxpayerId, clientId);
  }

  function acceptsBank(account: string, context: ReturnType<typeof selection>) {
    return !accounting || (context ? account === context.accountId : accounting.legacy(account));
  }

  function viewPayment({ id, paidOn, minor, reference }: Extract<ArchiveRecord, { kind: "payment" }>, linkReason: string | null, context: ReturnType<typeof selection>) {
    const match = bankMatch(id);
    return match && !acceptsBank(match.account, context) ? null : { id, paidOn, minor, reference, bank: match, linkReason };
  }

  function annualObligation(forecast: SavedForecast): void {
    const { basis, deadline, forms, period, rule } = forecast.result;
    if (basis.kind !== "confirmed" || rule.id !== "vat-annual" || forms.length || !period || !deadline) {
      throw new TaxPlanningError("invalid", "Выберите подтверждённое годовое обязательство IVA без опубликованной формы.");
    }
  }

  return {
    matchPayment(actor: Actor | null, data: z.infer<typeof scopedMatchPayment>) {
      const owner = requirePlanningOwner(actor);
      const { clientId, ...input } = scopedMatchPayment.parse(data);
      return registryTransaction(db, () => {
        const payment = archive.get(owner, input.paymentId);
        if (payment?.kind !== "payment") throw new TaxPlanningError("not_found", "Платёж в архиве AEAT не найден.");
        const context = paymentSelection(owner, payment, clientId);
        if (!acceptsBank(input.account, context)) {
          throw new TaxPlanningError("invalid", "Выбранный расчётный счёт не относится к платежу AEAT.");
        }
        const previous = bankMatch(input.paymentId);
        if (previous) {
          const { confirmedAt, confirmedBy, ...original } = previous;
          if (JSON.stringify(original) === JSON.stringify(input)) return previous;
          throw new TaxPlanningError("conflict", "Платёж уже связан с банковской операцией.");
        }
        const used = db.prepare("SELECT 1 FROM ledger_tax_planning_bank_matches WHERE account=? AND operation_id=?")
          .get(input.account, input.operationId);
        if (used) throw new TaxPlanningError("conflict", "Банковская операция уже связана с платежом AEAT.");
        const operation = bank.unmatched(input.account, context ?? undefined).find(item => item.id === input.operationId);
        if (!operation || operation.currency !== "EUR" || operation.date !== payment.paidOn
          || BigInt(operation.minor) !== -BigInt(payment.minor)) {
          throw new TaxPlanningError("invalid", "Нужны совпадающие дата, сумма и списание в EUR.");
        }
        const record = paymentMatch.parse({ ...input, confirmedAt: new Date().toISOString(), confirmedBy: owner.id });
        db.prepare("INSERT INTO ledger_tax_planning_bank_matches VALUES (?, ?, ?, ?)")
          .run(input.paymentId, input.account, input.operationId, JSON.stringify(record));
        return record;
      });
    },
    linkAnnualPayment(actor: Actor | null, forecast: SavedForecast, data: z.infer<typeof scopedLinkAnnualPayment>) {
      const owner = requirePlanningOwner(actor);
      const { paymentId, reason, clientId } = scopedLinkAnnualPayment.parse(data);
      annualObligation(forecast);
      return registryTransaction(db, () => {
        const payment = archive.get(owner, paymentId);
        if (payment?.kind !== "payment") throw new TaxPlanningError("not_found", "Платёж в архиве AEAT не найден.");
        const period = archive.get(owner, payment.periodId);
        if (period?.kind !== "period" || period.code !== "0A" || period.year !== forecast.result.period?.year
          || period.taxpayerId !== forecast.selection.taxpayerId) {
          throw new TaxPlanningError("invalid", "Платёж относится к другому налоговому периоду или плательщику.");
        }
        selection(period.taxpayerId, clientId);
        const declaration = archive.get(owner, payment.declarationId);
        if (declaration?.kind !== "declaration" || declaration.model === "100" || declaration.model === "390") {
          throw new TaxPlanningError("invalid", "Документ платежа не подходит для годового IVA.");
        }
        const obligation = obligationKey(forecast);
        const previous = db.prepare("SELECT obligation, reason FROM ledger_tax_planning_annual_payments WHERE payment_id=?")
          .get(paymentId);
        if (previous) {
          if (previous.obligation === obligation && previous.reason === reason) return true;
          throw new TaxPlanningError("conflict", "Платёж уже связан с годовым обязательством.");
        }
        db.prepare("INSERT INTO ledger_tax_planning_annual_payments VALUES (?, ?, ?, ?, ?)")
          .run(paymentId, obligation, reason, new Date().toISOString(), owner.id);
        return true;
      });
    },
    compare(actor: Actor | null, forecast: SavedForecast, model?: string, clientId?: string) {
      const owner = requirePlanningOwner(actor);
      const { basis, period, forms } = forecast.result;
      if (basis.kind !== "confirmed" || !period || (model !== undefined && !forms.includes(model))) {
        throw new TaxPlanningError("invalid", "Для сверки нужен подтверждённый прогноз с налоговым периодом.");
      }
      const context = selection(forecast.selection.taxpayerId, clientId);
      const payments: NonNullable<ReturnType<typeof viewPayment>>[] = [];
      function include(payment: Extract<ArchiveRecord, { kind: "payment" }>, reason: string | null) {
        const view = viewPayment(payment, reason, context);
        if (view) payments.push(view);
      }
      if (model === undefined) {
        annualObligation(forecast);
        const rows = db.prepare("SELECT payment_id, reason FROM ledger_tax_planning_annual_payments WHERE obligation=? ORDER BY payment_id")
          .all(obligationKey(forecast));
        for (const row of rows) {
          const payment = archive.get(owner, String(row.payment_id));
          if (payment?.kind !== "payment") throw new Error("Связанный платёж отсутствует в архиве AEAT.");
          include(payment, String(row.reason));
        }
      } else {
        const code = archivePeriodCode(period);
        for (const archivedPeriod of records(owner, "period")) {
          if (archivedPeriod.taxpayerId !== forecast.profile.taxpayerId || archivedPeriod.year !== period.year
            || archivedPeriod.code !== code) continue;
          const declarations = new Set([...records(owner, "declaration", archivedPeriod.id)]
            .filter(item => item.model === model).map(item => item.id));
          for (const payment of records(owner, "payment", archivedPeriod.id)) {
            if (declarations.has(payment.declarationId)) include(payment, null);
          }
          break;
        }
      }
      if (new Set(payments.flatMap(row => row.bank ? [row.bank.account] : [])).size > 1) {
        throw new TaxPlanningError("invalid", "Сверка платежей требует одного расчётного счёта.");
      }
      const paid = payments.length ? payments.reduce((sum, item) => sum + BigInt(item.minor), 0n) : null;
      const estimateMinor = forecast.result.estimate?.amountMinor ?? null;
      return {
        estimateMinor, paidMinor: paid?.toString() ?? null, payments,
        differenceMinor: paid !== null && estimateMinor !== null ? (paid - BigInt(estimateMinor)).toString() : null,
      };
    },
  };
}
