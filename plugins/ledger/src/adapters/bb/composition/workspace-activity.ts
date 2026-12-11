import { civilDay, zoneNow, type ZoneSource } from "../../../core/time/calendar.ts";
import { id, type Settlement } from "../../../core/registry/model.ts";
import type { AccountingContext } from "../reconciliation/accounting.ts";
import { defineRpcContract, experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { month } from "../../../core/billing/contracts.ts";
import { activityRow, monthCheck } from "../../../core/workspace/activity.ts";
import { settlementLinkedSql } from "../settlements/linked.ts";
import { legacyStandingSql } from "../settlements/legacy.ts";
import { invoiceCounts } from "../settlements/receivables.ts";
import type { LedgerScope } from "../access/index.ts";
import type { ImportDatabase } from "../import.ts";
import type { createOwnerRpc } from "./owner-rpc.ts";
import { receiptJson, warnMalformedReceipts } from "../reconciliation/receipt-json.ts";

/** SQL of a day `dd.mm.yyyy` from an ISO date expression. */
const dayOf = (expression: string) => `substr(${expression}, 9, 2) || '.' || substr(${expression}, 6, 2) || '.' || substr(${expression}, 1, 4)`;
/** SQL of a sum `-10,00 EUR` from minor units (two places) and a currency expression. */
const moneyOf = (minor: string, currency: string) => `(CASE WHEN CAST(${minor} AS INTEGER) < 0 THEN '-' ELSE '' END) || (ABS(CAST(${minor} AS INTEGER)) / 100) || ','
  || substr('0' || (ABS(CAST(${minor} AS INTEGER)) % 100), -2) || ' ' || ${currency}`;

export function registerWorkspaceActivity(owner: ReturnType<typeof createOwnerRpc>, db: ImportDatabase,
  accounting: AccountingContext, timeZone: ZoneSource, permitted: (scope: LedgerScope) => boolean,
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
      -- Numbers bound from JavaScript are stored as REAL: a whole one reads without «.0».
      'Счёт № ' || (CASE WHEN typeof(p.number)='real' AND p.number=CAST(p.number AS INTEGER)
        THEN CAST(p.number AS INTEGER) ELSE p.number END) || ' · дата операции ' || b.date AS detail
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
    // K1 (audit): documents of the accounting core — the invoice issued in Ledger, its corrections, payments, documents.
    { scope: "archive", kind: "k1-invoice", title: "Выпуск счёта Ledger", table: "ledger_invoices", sql: `SELECT id, json_extract(body, '$.issuedAt') AS at,
      '№ ' || json_extract(body, '$.number.code') || '/' || json_extract(body, '$.number.year') || '/' || json_extract(body, '$.number.n')
        || ' от ' || ${dayOf("json_extract(body, '$.fields.issuedOn')")} AS detail
      FROM ledger_invoices WHERE state='issued' AND json_extract(body, '$.number') IS NOT NULL` },
    { scope: "archive", kind: "k1-rectification", title: "Исправительный счёт", table: "ledger_invoice_rectifications", sql: `SELECT id,
      json_extract(body, '$.recordedAt') AS at, '№ ' || json_extract(body, '$.number.code') || '/' || json_extract(body, '$.number.year') || '/R/'
        || json_extract(body, '$.number.n') || ' от ' || ${dayOf("json_extract(body, '$.on')")} || ' · ' || ${moneyOf("json_extract(body, '$.amountMinor')", "'EUR'")}
        AS detail FROM ledger_invoice_rectifications` },
    { scope: "archive", kind: "k1-void", title: "Аннулирование счёта", table: "ledger_invoice_voids", sql: `SELECT id, json_extract(body, '$.recordedAt') AS at,
      'от ' || ${dayOf("json_extract(body, '$.on')")} || ' · ' || json_extract(body, '$.reason') AS detail FROM ledger_invoice_voids` },
    { scope: "archive", kind: "k1-payment", title: "Оплата привязана", table: "ledger_settlement_payments", sql: `SELECT id,
      json_extract(body, '$.recordedAt') AS at, 'поступление от ' || ${dayOf("json_extract(body, '$.date')")} || ' · '
        -- A receipt in EUR against another currency: what the bank credited, then what it covered (fx income, review 1).
        || CASE WHEN json_extract(body, '$.bank') IS NULL THEN ${moneyOf("json_extract(body, '$.netMinor')", "json_extract(body, '$.currency')")}
          ELSE ${moneyOf("json_extract(body, '$.bank.netMinor')", "json_extract(body, '$.bank.currency')")} || ', покрыто '
            || ${moneyOf("json_extract(body, '$.netMinor')", "json_extract(body, '$.currency')")} END AS detail FROM ledger_settlement_payments` },
    { scope: "archive", kind: "k1-unlink", title: "Оплата отвязана", table: "ledger_settlement_unlinks", sql: `SELECT u.id, json_extract(u.body, '$.recordedAt') AS at,
      'поступление от ' || ${dayOf("json_extract(p.body, '$.date')")} || ' · ' || ${dayOf("json_extract(u.body, '$.on')")} AS detail
      FROM ledger_settlement_unlinks u JOIN ledger_settlement_payments p ON p.id=u.payment_id` },
    { scope: "archive", kind: "k1-document", title: "Документ при счёте", table: "ledger_invoice_documents", sql: `SELECT d.id, json_extract(d.body, '$.recordedAt') AS at,
      json_extract(i.body, '$.number.code') || '/' || json_extract(i.body, '$.number.year') || '/' || json_extract(i.body, '$.number.n') || '/' || d.k
        || ' · ' || CASE json_extract(d.body, '$.kind') WHEN 'receipt' THEN 'квитанция' WHEN 'act' THEN 'акт' WHEN 'time_report' THEN 'отчёт о времени'
        ELSE 'приложение по компенсациям' END || ' от ' || ${dayOf("json_extract(d.body, '$.on')")} AS detail
      FROM ledger_invoice_documents d JOIN ledger_invoices i ON 'manual:' || i.id=d.invoice_id` },
  ] as const;

  function monthChecks(period: string, selectedContractId: string, configured: Settlement | null): z.output<typeof monthCheck>[] {
    const time = permitted("time") ? db.prepare(`SELECT json_extract(payload, '$.startedAt') AS startedAt FROM ledger_time_entries
      WHERE json_extract(payload, '$.target.contractId')=? AND state<>'submitted'
      `).all(selectedContractId).some(row => civilDay(new Date(String(row.startedAt)), zoneNow(timeZone)).startsWith(period)) : null;
    const unsettled = permitted("time") ? meetings?.unsettled(period, selectedContractId) ?? { blocking: 0, unassigned: 0 } : null;
    const bank = permitted("archive") && configured?.contour === "autonomo"
      ? db.prepare(`SELECT DISTINCT b.account, b.currency
        FROM ledger_bank_operations b LEFT JOIN ledger_bank_payments p USING(account,id)
        LEFT JOIN ledger_bank_non_invoice ni USING(account,id)
        WHERE b.date>=date(? || '-01', '-1 month') AND b.date<date(? || '-01', '+1 month')
        AND b.minor<>'0' AND b.minor NOT LIKE '-%' AND (p.id IS NULL OR NOT ${legacyStandingSql(db, "p")}) AND ni.id IS NULL
        AND NOT ${settlementLinkedSql("b")}
        AND NOT EXISTS (SELECT 1 FROM ledger_account_transfers tf WHERE tf.state='confirmed' AND tf.to_account=b.account AND tf.to_id=b.id)`).all(period, period)
        .some(row => row.account === configured.accountId && row.currency === configured.currency)
      : false;
    return [
      { id: "time", title: "Отправить время", detail: "Черновики и таймеры по расчётному договору", completed: time === false },
      // Meetings without a task do not hold the close; the count is there for the owner's information.
      { id: "meetings", title: "Учесть встречу", completed: unsettled?.blocking === 0,
        detail: !unsettled ? "Встречи недоступны" : unsettled.blocking ? `Встреч без решения: ${unsettled.blocking}` : "Все встречи месяца разобраны",
        ...unsettled ? { unassigned: unsettled.unassigned } : {} },
      // Expenses «к компенсации» are picked in the close itself: those left out wait for a later month.
      { id: "expenses", title: "Выбрать компенсации", detail: "Траты к компенсации клиенту договора",
        completed: permitted("expenses") },
      { id: "bank", title: "Объяснить банковское расхождение", detail: "Входящие платежи за текущий и предыдущий месяц", completed: !bank },
    ];
  }

  owner.scoped("archive").rpc.register(defineRpcContract({
    "workspace.activity": { input: z.strictObject({}), output: activityRow.array() },
    "workspace.monthChecks": {
      input: z.strictObject({ month, contractId: id }), output: monthCheck.array(),
    },
  }), {
    "workspace.activity"() {
      const exists = (table: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table));
      return sources.filter(source => permitted(source.scope) && (!("table" in source) || exists(source.table))).flatMap(({ sql, kind, title }) => {
        const rows = kind !== "bank"
          ? db.prepare(`SELECT * FROM (${sql}) ORDER BY at DESC, id DESC LIMIT 100`).all()
          : db.prepare(`SELECT * FROM (${sql}) ORDER BY at DESC, id DESC`).all().filter(row => {
            const account = String(row.account);
            const bound = accounting.onAccount(account);
            // An account the autónomo's several contracts share: its operation is theirs when one of them takes its currency.
            if (bound.length > 1) return bound.some(binding => binding.contour === "autonomo" && (binding.currency === row.currency
              || (binding.currency !== "EUR" && row.currency === "EUR")));
            const binding = bound[0];
            return binding ? binding.contour === "autonomo" && binding.currency === row.currency
              : accounting.legacy(account) || accounting.ownAccount(account);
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
  function confirmedInsights(binding: Settlement, importedArchive: string | null, issuedArchive: string) {
    const { accountId, clientId, contractId, currency, contour } = binding;
    warnMalformedReceipts(db, "ledger_bank_payments");
    warnMalformedReceipts(db, "ledger_bank_non_invoice");
    const rows = db.prepare(`SELECT substr(b.date, 1, 7) AS period, b.minor
      FROM ledger_bank_operations b
      LEFT JOIN ledger_bank_payments p USING(account,id)
      LEFT JOIN ledger_bank_non_invoice n USING(account,id)
      LEFT JOIN ledger_tax_planning_bank_matches t ON t.account=b.account AND t.operation_id=b.id
      WHERE b.currency=? AND (
        (((p.archive=? AND json_type(${receiptJson("p")}, '$.issued') IS NULL)
          OR (p.archive=? AND json_type(${receiptJson("p")}, '$.issued')='object'))
          AND json_extract(${receiptJson("p")}, '$.selection.clientId')=? AND json_extract(${receiptJson("p")}, '$.selection.contractId')=?
          AND ${legacyStandingSql(db, "p")})
        OR EXISTS (SELECT 1 FROM ledger_settlement_payments sp WHERE sp.account=b.account AND sp.operation_id=b.id
          AND json_extract(sp.body, '$.clientId')=? AND json_extract(sp.body, '$.contractId')=?
          AND NOT EXISTS (SELECT 1 FROM ledger_settlement_unlinks su WHERE su.payment_id=sp.id))
        OR (b.account=? AND json_extract(${receiptJson("n")}, '$.selection.clientId')=? AND json_extract(${receiptJson("n")}, '$.selection.contractId')=?)
        OR (b.account=? AND ?='autonomo' AND t.account IS NOT NULL))
      ORDER BY period`).all(currency, importedArchive, contour === "autonomo" ? issuedArchive : null,
        clientId, contractId, clientId, contractId, accountId, clientId, contractId, accountId, contour);
    const periods = new Map<string, { received: bigint | null; spent: bigint | null }>();
    for (const row of rows) {
      const period = String(row.period);
      const totals = periods.get(period) ?? { received: null, spent: null };
      const amount = BigInt(String(row.minor));
      if (amount > 0n) totals.received = (totals.received ?? 0n) + amount;
      if (amount < 0n) totals.spent = (totals.spent ?? 0n) - amount;
      periods.set(period, totals);
    }
    // K1: the contract's invoices by the settlements register (issued, carried over and manual; voided ones not counted).
    const counts = { periodLabel: "Все счета договора", ...invoiceCounts(db, binding) };
    return [{ currency,
      periods: [...periods].map(([id, { received, spent }]) => ({
        id, label: id, receivedMinor: received?.toString() ?? null, spentMinor: spent?.toString() ?? null,
      })),
      payments: counts.paid + counts.partial + counts.unpaid ? counts : null,
    }];
  }

  return {
    monthChecks, confirmedInsights,
  };
}
