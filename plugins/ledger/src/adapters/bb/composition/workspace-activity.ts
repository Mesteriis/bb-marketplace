import { billingChoice } from "../../../core/billing/contracts.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { id, type Settlement } from "../../../core/registry/model.ts";
import type { InvoiceKey, invoiceBalance } from "../../../core/reconciliation/payment.ts";
import type { AccountingContext, AccountingSelection } from "../reconciliation/accounting.ts";
import { defineRpcContract, experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { month } from "../../../core/billing/contracts.ts";
import { activityRow, monthCheck } from "../../../core/workspace/activity.ts";
import { expenseEligibility } from "../billing/compensations.ts";
import type { LedgerScope } from "../access/index.ts";
import type { ImportDatabase } from "../import.ts";
import type { createOwnerRpc } from "./owner-rpc.ts";

export function registerWorkspaceActivity(owner: ReturnType<typeof createOwnerRpc>, db: ImportDatabase,
  accounting: AccountingContext, timeZone: string, permitted: (scope: LedgerScope) => boolean,
  /** Unsettled meetings of a month for a contract, from Ledger's saved calendar (see core/meetings/settled.ts). */
  meetings?: { unsettled(month: string, contractId: string): { blocking: number; unassigned: number } }) {
  const sources = [
    { scope: "archive", kind: "import", title: "Перенос MacTower", sql: "SELECT token AS id, applied_at AS at, '' AS detail FROM mactower_import_runs" },
    { scope: "time", kind: "close", title: "Закрытие месяца", sql: `SELECT rowid AS id, json_extract(body, '$.closedAt') AS at,
      month || ' · версия ' || version AS detail FROM ledger_billing_versions` },
    { scope: "time", kind: "invoice", title: "Выпуск счёта", sql: `SELECT rowid AS id, json_extract(body, '$.recordedAt') AS at,
      '№ ' || json_extract(body, '$.number') || ' · ' || month AS detail FROM ledger_billing_documents
      WHERE json_extract(body, '$.kind')='issued'` },
    { scope: "time", kind: "meeting", title: "Учтена встреча", sql: `SELECT id, json_extract(payload, '$.startedAt') AS at,
      json_extract(payload, '$.target.taskId') AS detail FROM ledger_time_entries WHERE meeting_id IS NOT NULL AND state='submitted'` },
    { scope: "expenses", kind: "expense", title: "Подтверждена компенсация", sql: `SELECT rowid AS id, confirmed_at AS at,
      expense_id AS detail FROM ledger_confirmed_compensations` },
    { scope: "archive", kind: "bank", title: "Подтверждена банковская сверка", sql: `SELECT p.rowid AS id, b.date AS at, b.account, b.currency,
      'Счёт № ' || p.number || ' · дата операции ' || b.date AS detail
      FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id)` },
    { scope: "archive", kind: "quarter", title: "Выпуск квартального пакета", sql: `SELECT id, json_extract(metadata, '$.issuedAt') AS at,
      year || ' · ' || quarter || ' квартал · версия ' || version AS detail FROM ledger_gestoria_exports` },
    { scope: "archive", kind: "archive", title: "Пакет сохранён в архив AEAT", sql: `SELECT a.id, a.recorded_at AS at,
      q.year || ' · ' || q.quarter || ' квартал · версия ' || q.version AS detail FROM ledger_tax_archive a
      JOIN ledger_gestoria_exports q ON q.id=json_extract(a.body, '$.quarterId') WHERE a.kind='quarterExport'` },
    { scope: "archive", kind: "gestor", title: "Сохранено подтверждение gestoría", sql: `SELECT id,
      json_extract(body, '$.verification.checkedOn') AS at, taxpayer_id AS detail FROM ledger_tax_planning_profiles
      WHERE json_type(body, '$.verification')='object'` },
    { scope: "archive", kind: "tax", title: "Налоговое напоминание отмечено", sql: `SELECT rowid AS id, NULL AS at,
      taxpayer_id AS detail FROM ledger_tax_planning_ack` },
  ] as const;

  function receiptChecks(period: string, selectedContractId: string, requireRate: boolean) {
    if (!permitted("expenses")) return null;
    const receipts = db.prepare(`SELECT e.project_id, e.id AS expense_id, json_extract(e.details, '$.date') AS date,
      o.id AS receipt_id, json_extract(o.details, '$.name') AS receipt_name,
      json_extract(e.details, '$.supplier') AS supplier, c.minor, c.currency
      FROM ledger_expenses e
      JOIN ledger_registry_records p ON p.kind='project' AND p.id=e.project_id
      JOIN ledger_registry_records contract ON contract.kind='contract' AND contract.id=?
        AND json_extract(contract.body, '$.clientId')=json_extract(p.body, '$.clientId')
      JOIN ledger_expense_originals o ON o.project_id=e.project_id AND o.expense_id=e.id
        AND json_extract(o.details, '$.kind')='receipt'
      LEFT JOIN ledger_confirmed_compensations c ON c.project_id=e.project_id AND c.expense_id=e.id AND c.receipt_id=o.id
      WHERE json_extract(e.details, '$.date') LIKE ?`).all(selectedContractId, `${period}-%`);
    return receipts.flatMap(row => {
      const status = requireRate ? expenseEligibility(db, { contractId: selectedContractId, month: period },
        { projectId: String(row.project_id), expenseId: String(row.expense_id), date: String(row.date) }) : "assigned";
      return status === "claimed" || status === "unavailable" ? [] : [Object.assign(row, { ambiguous: status === "ambiguous" })];
    });
  }

  function monthChecks(period: string, selectedContractId: string, configured: Settlement | null): z.output<typeof monthCheck>[] {
    const time = permitted("time") ? db.prepare(`SELECT json_extract(payload, '$.startedAt') AS startedAt FROM ledger_time_entries
      WHERE json_extract(payload, '$.target.contractId')=? AND state<>'submitted'
      `).all(selectedContractId).some(row => civilDay(new Date(String(row.startedAt)), timeZone).startsWith(period)) : null;
    const unsettled = permitted("time") ? meetings?.unsettled(period, selectedContractId) ?? { blocking: 0, unassigned: 0 } : null;
    const receipts = receiptChecks(period, selectedContractId, configured?.contour === "autonomo");
    const bank = permitted("archive") && configured?.contour === "autonomo"
      ? db.prepare(`SELECT DISTINCT b.account, b.currency
        FROM ledger_bank_operations b LEFT JOIN ledger_bank_payments p USING(account,id)
        LEFT JOIN ledger_bank_non_invoice ni USING(account,id)
        WHERE b.date>=date(? || '-01', '-1 month') AND b.date<date(? || '-01', '+1 month')
        AND b.minor<>'0' AND b.minor NOT LIKE '-%' AND p.id IS NULL AND ni.id IS NULL`).all(period, period)
        .some(row => row.account === configured.accountId && row.currency === configured.currency)
      : false;
    return [
      { id: "time", title: "Отправить время", detail: "Черновики и таймеры по расчётному договору", completed: time === false },
      // Meetings without a task do not hold the close; the count is there for the owner's information.
      { id: "meetings", title: "Учесть встречу", completed: unsettled?.blocking === 0,
        detail: !unsettled ? "Встречи недоступны" : unsettled.blocking ? `Встреч без решения: ${unsettled.blocking}` : "Все встречи месяца разобраны",
        ...unsettled ? { unassigned: unsettled.unassigned } : {} },
      { id: "expenses", title: "Проверить чек", detail: "Чеки по расчётному договору",
        completed: receipts !== null && receipts.every(row => row.ambiguous || row.minor !== null) },
      { id: "bank", title: "Объяснить банковское расхождение", detail: "Входящие платежи за текущий и предыдущий месяц", completed: !bank },
    ];
  }

  owner.scoped("expenses").rpc.register(defineRpcContract({
    "expenses.billingChoices": { input: z.strictObject({ contractId: id, month }), output: z.array(billingChoice) },
  }), {
    "expenses.billingChoices"({ contractId, month }) {
      return (receiptChecks(month, contractId, true) ?? []).filter(row => row.minor !== null).map(row => billingChoice.parse({
        projectId: row.project_id, expenseId: row.expense_id, receiptId: row.receipt_id, receiptName: row.receipt_name,
        supplier: row.supplier, currency: row.currency, minor: row.minor, ambiguous: row.ambiguous,
      }));
    },
  });
  owner.scoped("archive").rpc.register(defineRpcContract({
    "workspace.activity": { input: z.strictObject({}), output: activityRow.array() },
    "workspace.monthChecks": {
      input: z.strictObject({ month, contractId: id }), output: monthCheck.array(),
    },
  }), {
    "workspace.activity"() {
      return sources.filter(source => permitted(source.scope)).flatMap(({ sql, kind, title }) => {
        const rows = kind !== "bank"
          ? db.prepare(`SELECT * FROM (${sql}) ORDER BY at DESC, id DESC LIMIT 100`).all()
          : db.prepare(`SELECT * FROM (${sql}) ORDER BY at DESC, id DESC`).all().filter(row => {
            const account = String(row.account);
            const binding = accounting.byAccount(account);
            return binding ? binding.contour === "autonomo" && binding.currency === row.currency : accounting.legacy(account);
          }).slice(0, 100);
        return rows.map(row => ({
          id: `${kind}:${row.id}`, title, at: row.at === null ? null : String(row.at), detail: String(row.detail ?? ""),
        }));
      }).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "") || a.id.localeCompare(b.id));
    },
    "workspace.monthChecks"({ month, contractId }) {
      const selection = accounting.contract(contractId);
      if (!selection) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Договор не найден." });
      return monthChecks(month, contractId, accounting.current(selection));
    },
  });
  function confirmedInsights(binding: Settlement, importedArchive: string | null, issuedArchive: string,
    invoices: readonly InvoiceKey[],
    balance: (invoice: InvoiceKey, selection: AccountingSelection) => ReturnType<typeof invoiceBalance>) {
    const { accountId, clientId, contractId, currency, contour } = binding;
    const rows = db.prepare(`SELECT substr(b.date, 1, 7) AS period, b.minor
      FROM ledger_bank_operations b
      LEFT JOIN ledger_bank_payments p USING(account,id)
      LEFT JOIN ledger_bank_non_invoice n USING(account,id)
      LEFT JOIN ledger_tax_planning_bank_matches t ON t.account=b.account AND t.operation_id=b.id
      WHERE b.account=? AND b.currency=? AND (
        (((p.archive=? AND json_type(p.receipt, '$.issued') IS NULL)
          OR (p.archive=? AND json_type(p.receipt, '$.issued')='object'))
          AND json_extract(p.receipt, '$.selection.clientId')=? AND json_extract(p.receipt, '$.selection.contractId')=?)
        OR (json_extract(n.receipt, '$.selection.clientId')=? AND json_extract(n.receipt, '$.selection.contractId')=?)
        OR (?='autonomo' AND t.account IS NOT NULL))
      ORDER BY period`).all(accountId, currency, importedArchive, contour === "autonomo" ? issuedArchive : null,
        clientId, contractId, clientId, contractId, contour);
    const periods = new Map<string, { received: bigint | null; spent: bigint | null }>();
    for (const row of rows) {
      const period = String(row.period);
      const totals = periods.get(period) ?? { received: null, spent: null };
      const amount = BigInt(String(row.minor));
      if (amount > 0n) totals.received = (totals.received ?? 0n) + amount;
      if (amount < 0n) totals.spent = (totals.spent ?? 0n) - amount;
      periods.set(period, totals);
    }
    const counts = { periodLabel: "Все счета для сверки", paid: 0, partial: 0, unpaid: 0 };
    for (const invoice of invoices) {
      const { paidMinor, remainingMinor } = balance(invoice, binding);
      if (BigInt(remainingMinor) <= 0n) counts.paid++;
      else if (BigInt(paidMinor) > 0n) counts.partial++;
      else counts.unpaid++;
    }
    return [{ currency,
      periods: [...periods].map(([id, { received, spent }]) => ({
        id, label: id, receivedMinor: received?.toString() ?? null, spentMinor: spent?.toString() ?? null,
      })),
      payments: invoices.length ? counts : null,
    }];
  }

  return {
    monthChecks, confirmedInsights,
    compensationSummary(period: string, selectedContractId: string) {
      const receipts = receiptChecks(period, selectedContractId, true);
      const confirmed = new Map<string, { minor: string; currency: string }>();
      let conflict = false;
      for (const row of receipts ?? []) {
        if (row.ambiguous || row.minor === null) continue;
        const key = JSON.stringify([row.project_id, row.expense_id]);
        const next = { minor: String(row.minor), currency: String(row.currency) };
        const prior = confirmed.get(key);
        if (prior && (prior.minor !== next.minor || prior.currency !== next.currency)) conflict = true;
        confirmed.set(key, next);
      }
      const values = [...confirmed.values()];
      return {
        compensationEurMinor: receipts === null || conflict ? null
          : values.reduce((sum, row) => row.currency === "EUR" ? sum + BigInt(row.minor) : sum, 0n).toString(),
        compensationNeedsConversion: values.some(row => row.currency !== "EUR"),
      };
    },
  };
}
