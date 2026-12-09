// Payments over invoices: one receipt spread over a contract's open invoices (the rest is the client's advance), the
// unlink as a reversal, the advance set off against an invoice. Every write takes the token of its preview and posts the
// register in the same transaction; a repeat of a request id returns what it wrote.
import { noteGate } from "../periods/dry.ts";
import { readSaleRates } from "../spain-tax/sale-rates.ts";
import { clientTreatment } from "../../../core/spain-tax/clients.ts";
import type { VatClient } from "../../../core/spain-tax/clients.ts";

/**
 * K3c-7: a payment whose «Курсовая разница» is IRPF income of its day by devengo (irpf/fx-income `convertedSale`): of an
 * invoice in another currency to a client outside the EU. For the period gate only; never a calculation.
 */
function fxIncome(db: ImportDatabase, clientId: string, currency: string, invoiceIds: readonly string[]) {
  if (currency === "EUR") return false;
  // K3c-7 review, item 4: an invoice without the owner's rate counts nothing (`convertedSale` → null), nor its difference.
  const rates = readSaleRates(db);
  if (!invoiceIds.some(id => rates.has(id))) return false;
  const row = db.prepare("SELECT body FROM ledger_registry_records WHERE kind = 'client' AND id = ?").get(clientId);
  if (!row) return false;
  try {
    return clientTreatment(JSON.parse(String(row.body)) as VatClient).kind === "non_eu";
  } catch {
    return false;
  }
}
import { isDeepStrictEqual } from "node:util";
import { advanceOf, invoiceRestOf } from "../../../core/settlements/balance.ts";
import {
  advanceOffset, legacyUnlink, paymentUnlink, settlementPayment, type AdvanceOffset, type LegacyUnlink, type PaymentUnlink, type SettlementPayment,
} from "../../../core/settlements/contract.ts";
import { bankRate, planPayment, proposeAllocation, receiptTerms, SettlementError, type Allocation, type OpenInvoice } from "../../../core/settlements/payment.ts";
import type { ImportDatabase } from "../import.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { registryTransaction } from "../registry/migration.ts";
import type { AccountingContext } from "../reconciliation/accounting.ts";
import { openSettlementTables, postSettlements, requireReconciled, storedMoves } from "./register.ts";
import { advanceOffsetsTable, legacyUnlinksTable, paymentUnlinksTable, settlementPaymentsTable } from "./schema.ts";
import { legacyUnlinked } from "./legacy.ts";
import { randomUUID } from "node:crypto";
import { openInvoiceDocuments } from "../invoices/documents.ts";
/** Invoice numbers in their natural order (2 before 10); one collator, not one per comparison. */
const byNumber = new Intl.Collator("ru", { numeric: true }).compare;

type Actor = { id: string };
type Scope = { clientId: string; contractId: string };
type OperationKey = { account: string; id: string };

export function openSettlementPayments(db: ImportDatabase, accounting: Pick<AccountingContext, "contract" | "current" | "ownAccount">,
  now: () => string) {
  openSettlementTables(db);
  const documents = openInvoiceDocuments(db, now);

  function settlementOf(scope: Scope) {
    if (accounting.contract(scope.contractId)?.clientId !== scope.clientId) {
      throw new SettlementError("invalid", "Договор не относится к выбранному клиенту.");
    }
    const settlement = accounting.current(scope);
    if (!settlement) throw new SettlementError("invalid", "У договора нет расчётов: задайте счёт и валюту в реестре.");
    return settlement;
  }

  /**
   * The contract's issued invoices with a rest in the register; `currency` — only those in it (an invoice keeps the
   * currency it was issued in when the contract's settlement moves to another one: a payment never crosses it).
   */
  function openInvoices(scope: Scope, currency?: string): (OpenInvoice & { totalMinor: string })[] {
    // Each invoice's rest in one pass over the contract's moves (tech audit 23: not a pass per invoice).
    const rests = new Map<string, bigint>();
    for (const move of storedMoves(db, scope)) if (move.invoiceId) rests.set(move.invoiceId, (rests.get(move.invoiceId) ?? 0n) + BigInt(move.minor));
    return readInvoiceCatalog(db).invoices.filter(row => row.clientId === scope.clientId && row.contractId === scope.contractId && row.state === "issued"
      && (currency === undefined || row.currency === currency))
      // The number as the owner reads it: the series number when the contract has one (K1b).
      .map(row => ({ invoiceId: row.id, number: row.reference ?? row.number, date: row.issuedOn, totalMinor: row.totalMinor,
        restMinor: (rests.get(row.id) ?? 0n).toString() }))
      .filter(row => BigInt(row.restMinor) > 0n)
      .sort((a, b) => a.date.localeCompare(b.date) || byNumber(a.number, b.number));
  }

  const activePayment = db.prepare(`SELECT p.id FROM ${settlementPaymentsTable} p
    WHERE p.account=? AND p.operation_id=? AND NOT EXISTS (SELECT 1 FROM ${paymentUnlinksTable} u WHERE u.payment_id=p.id)`);

  /** A receipt on the contract's account (or an owner account settling no contract), linked nowhere yet. */
  function receipt(key: OperationKey, scope: Scope) {
    const settlement = settlementOf(scope);
    const row = db.prepare("SELECT account, id, date, minor, currency FROM ledger_bank_operations WHERE account=? AND id=?").get(key.account, key.id);
    if (!row) throw new SettlementError("not_found", "Банковская операция не найдена.");
    const operation = { account: String(row.account), id: String(row.id), date: String(row.date), minor: String(row.minor), currency: String(row.currency) };
    if (BigInt(operation.minor) <= 0n) throw new SettlementError("invalid", "Со счётом можно связать только поступление.");
    if (operation.account !== settlement.accountId && !accounting.ownAccount(operation.account)) {
      throw new SettlementError("invalid", "Расчётный счёт не относится к выбранному договору клиента.");
    }
    // A receipt in EUR may pay a contract in another currency, by the amount it covered (receiptTerms).
    if (operation.currency !== settlement.currency && (operation.currency !== "EUR" || settlement.contour !== "autonomo")) {
      throw new SettlementError("invalid", "Валюта поступления отличается от валюты договора.");
    }
    if (db.prepare("SELECT 1 FROM ledger_bank_payments WHERE account=? AND id=?").get(key.account, key.id) && !legacyUnlinked(db, key.account, key.id)) {
      throw new SettlementError("conflict", "Операция уже сверена со счётом.");
    }
    if (db.prepare("SELECT 1 FROM ledger_bank_non_invoice WHERE account=? AND id=?").get(key.account, key.id)) {
      throw new SettlementError("conflict", "Поступление уже учтено без счёта.");
    }
    if (db.prepare(`SELECT 1 FROM ledger_account_transfers WHERE state='confirmed'
      AND ((from_account=? AND from_id=?) OR (to_account=? AND to_id=?))`).get(key.account, key.id, key.account, key.id)) {
      throw new SettlementError("conflict", "Операция — перевод между своими счетами.");
    }
    return { operation, settlement };
  }

  function planOf(key: OperationKey, scope: Scope, feeMinor: string, allocations: readonly Allocation[], coveredMinor?: string) {
    const { operation, settlement } = receipt(key, scope);
    if (activePayment.get(key.account, key.id)) throw new SettlementError("conflict", "Поступление уже связано со счетами.");
    const terms = receiptTerms({ operation, currency: settlement.currency, feeMinor, coveredMinor });
    const open = openInvoices(scope, settlement.currency);
    const foreign = allocations.find(row => !open.some(item => item.invoiceId === row.invoiceId)
      && readInvoiceCatalog(db).invoices.some(item => item.id === row.invoiceId && item.currency !== settlement.currency));
    if (foreign) throw new SettlementError("invalid", "Счёт в другой валюте: поступление в одной валюте не оплачивает счёт в другой.");
    const plan = planPayment({ netMinor: terms.netMinor, feeMinor: terms.feeMinor, open, allocations });
    const rests = new Map(open.map(row => [row.invoiceId, BigInt(row.restMinor)]));
    const token = sha256(JSON.stringify(terms.bank
      ? ["settlement-payment-fx-v1", operation, scope, settlement.currency, coveredMinor, terms.bank, plan, open.map(row => [row.invoiceId, row.restMinor])]
      : ["settlement-payment-v1", operation, scope, settlement.currency, feeMinor, plan, open.map(row => [row.invoiceId, row.restMinor])]));
    // A receipt dated before an invoice it pays is a prepayment: the owner is told before confirming (K1 audit).
    const day = (date: string) => date.split("-").reverse().join(".");
    const warnings = plan.allocations.flatMap(row => {
      const invoice = open.find(item => item.invoiceId === row.invoiceId);
      return invoice && operation.date < invoice.date ? [`Поступление ${day(operation.date)} раньше счёта ${invoice.number} от ${day(invoice.date)}: `
        + "это предоплата — квитанция будет датирована днём поступления."] : [];
    });
    return { operation, clientId: scope.clientId, contractId: scope.contractId, currency: settlement.currency, feeMinor: terms.feeMinor,
      allocations: plan.allocations.map(row => ({ ...row, restAfterMinor: (rests.get(row.invoiceId)! - BigInt(row.minor)).toString() })),
      advanceMinor: plan.advanceMinor, token, warnings, netMinor: terms.netMinor,
      ...terms.bank ? { bank: terms.bank, rate: bankRate(terms.bank, terms.netMinor) } : {} };
  }

  function payment(id: string): SettlementPayment | null {
    const row = db.prepare(`SELECT body FROM ${settlementPaymentsTable} WHERE id=?`).get(id);
    return row ? settlementPayment.parse(JSON.parse(String(row.body))) : null;
  }
  function unlinkOf(paymentId: string): PaymentUnlink | null {
    const row = db.prepare(`SELECT body FROM ${paymentUnlinksTable} WHERE payment_id=?`).get(paymentId);
    return row ? paymentUnlink.parse(JSON.parse(String(row.body))) : null;
  }

  function planUnlink(paymentId: string, on: string, reason: string) {
    const saved = payment(paymentId);
    if (!saved) throw new SettlementError("not_found", "Платёж не найден.");
    if (unlinkOf(paymentId)) throw new SettlementError("conflict", "Платёж уже отвязан.");
    if (on < saved.date) throw new SettlementError("invalid", "Дата отвязки раньше даты поступления.");
    const scope = { clientId: saved.clientId, contractId: saved.contractId, currency: saved.currency };
    if (advanceOf(storedMoves(db, scope), scope) < BigInt(saved.advanceMinor)) {
      throw new SettlementError("conflict", "Аванс этого платежа уже зачтён в счёт.");
    }
    const moves = storedMoves(db).filter(move => move.document === saved.id && move.reverses === null).map(({ base: _base, ...move }) => move);
    return { payment: saved, moves, token: sha256(JSON.stringify(["settlement-unlink-v1", saved.id, on, reason.trim()])) };
  }

  function planOffset(scope: Scope, invoiceId: string, minor: string, on: string) {
    const settlement = settlementOf(scope);
    const invoice = openInvoices(scope, settlement.currency).find(row => row.invoiceId === invoiceId);
    if (!invoice) throw new SettlementError("invalid", "Счёт не открыт у этого договора в валюте его аванса.");
    if (on < invoice.date) throw new SettlementError("invalid", "Дата зачёта раньше даты счёта.");
    const register = { ...scope, currency: settlement.currency };
    const advance = advanceOf(storedMoves(db, register), register);
    if (BigInt(minor) > advance) throw new SettlementError("invalid", "Зачёт больше доступного аванса.");
    if (BigInt(minor) > BigInt(invoice.restMinor)) throw new SettlementError("invalid", "Зачёт больше остатка счёта.");
    return { currency: settlement.currency, advanceMinor: advance.toString(), restMinor: invoice.restMinor,
      token: sha256(JSON.stringify(["settlement-offset-v1", scope, invoiceId, minor, on, advance.toString(), invoice.restMinor])) };
  }

  /** A link of the earlier reconciliation the register holds; unlinked by reversal like any payment. */
  function planBankUnlink(account: string, id: string, on: string, reason: string) {
    const row = db.prepare(`SELECT p.account, p.id, b.date FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id)
      WHERE p.account=? AND p.id=?`).get(account, id);
    if (!row) throw new SettlementError("not_found", "Связь банковской сверки не найдена.");
    if (legacyUnlinked(db, account, id)) throw new SettlementError("conflict", "Поступление уже отвязано.");
    const document = JSON.stringify(["bank", account, id]);
    const moves = storedMoves(db).filter(move => move.document === document && move.reverses === null);
    if (!moves.length) throw new SettlementError("conflict", "Связь не проведена в регистре: сначала исправьте расхождение.");
    if (on < String(row.date)) throw new SettlementError("invalid", "Дата отвязки раньше даты поступления.");
    const advance = -moves.filter(move => move.kind === "advance").reduce((sum, move) => sum + BigInt(move.minor), 0n);
    if (advance > 0n) {
      const scope = { clientId: moves[0].clientId, contractId: moves[0].contractId, currency: moves[0].currency };
      if (advanceOf(storedMoves(db, scope), scope) < advance) throw new SettlementError("conflict", "Аванс этого поступления уже зачтён в счёт.");
    }
    return { moves: moves.map(({ base: _base, ...move }) => move), token: sha256(JSON.stringify(["settlement-bank-unlink-v1", account, id, on, reason.trim()])) };
  }

  return {
    openInvoices,
    previewBankUnlink: planBankUnlink,
    unlinkBank(actor: Actor, requestId: string, account: string, id: string, on: string, reason: string, token: string): LegacyUnlink {
      return registryTransaction(db, () => {
        const done = db.prepare(`SELECT body FROM ${legacyUnlinksTable} WHERE account=? AND id=?`).get(account, id);
        if (done) {
          const saved = legacyUnlink.parse(JSON.parse(String(done.body)));
          if (saved.id === requestId && saved.on === on && saved.reason === reason.trim() && saved.token === token) return saved;
          throw new SettlementError("conflict", "Поступление уже отвязано другим запросом.");
        }
        const plan = planBankUnlink(account, id, on, reason);
        const moved = plan.moves[0] as { clientId?: string; contractId?: string } | undefined;
        if (moved) requireReconciled(db, { clientId: moved.clientId ?? null, contractId: moved.contractId ?? null }, now());
        if (plan.token !== token) throw new SettlementError("conflict", "Предпросмотр отвязки устарел.");
        const record = legacyUnlink.parse({ id: requestId, on, reason: reason.trim(), token, recordedAt: now(), recordedBy: actor.id });
        db.prepare(`INSERT INTO ${legacyUnlinksTable} (account, id, body) VALUES (?, ?, ?)`).run(account, id, JSON.stringify(record));
        noteGate(db, "payment.date", `bank:${account}:${id}`, [on]);
        postSettlements(db, now());
        return record;
      });
    },
    proposeAllocation(key: OperationKey, scope: Scope, feeMinor: string, coveredMinor?: string) {
      const { operation, settlement } = receipt(key, scope);
      const terms = receiptTerms({ operation, currency: settlement.currency, feeMinor, coveredMinor });
      return proposeAllocation(openInvoices(scope, settlement.currency), BigInt(terms.netMinor) + BigInt(terms.feeMinor));
    },
    previewPayment: (key: OperationKey, scope: Scope, feeMinor: string, allocations: readonly Allocation[], coveredMinor?: string) => {
      const { netMinor: _, ...plan } = planOf(key, scope, feeMinor, allocations, coveredMinor);
      return plan;
    },
    applyPayment(actor: Actor, requestId: string, key: OperationKey, scope: Scope, feeMinor: string, allocations: readonly Allocation[], token: string,
      coveredMinor?: string) {
      return registryTransaction(db, () => {
        const saved = payment(requestId);
        if (saved) {
          if (saved.account === key.account && saved.operationId === key.id && saved.clientId === scope.clientId && saved.contractId === scope.contractId
            && (saved.bank?.feeMinor ?? saved.feeMinor) === feeMinor && saved.token === token
            && isDeepStrictEqual(saved.allocations, allocations.map(row => ({ invoiceId: row.invoiceId, minor: row.minor })))) return saved;
          throw new SettlementError("conflict", "Этот запрос уже связал другое поступление.");
        }
        requireReconciled(db, scope, now());
        const plan = planOf(key, scope, feeMinor, allocations, coveredMinor);
        if (plan.token !== token) throw new SettlementError("conflict", "Предпросмотр распределения устарел: посмотрите его снова.");
        const record = settlementPayment.parse({ id: requestId, account: key.account, operationId: key.id, clientId: scope.clientId,
          contractId: scope.contractId, currency: plan.currency, date: plan.operation.date, netMinor: plan.netMinor, feeMinor: plan.feeMinor,
          allocations: plan.allocations.map(({ invoiceId, minor }) => ({ invoiceId, minor })), advanceMinor: plan.advanceMinor,
          ...plan.bank ? { bank: plan.bank } : {}, token, recordedAt: now(), recordedBy: actor.id });
        db.prepare(`INSERT INTO ${settlementPaymentsTable} (id, account, operation_id, body) VALUES (?, ?, ?, ?)`)
          .run(record.id, record.account, record.operationId, JSON.stringify(record));
        // K3c-1, dry mode: a receipt of a closed period bound now — K3c's late entry or refusal by its day.
        noteGate(db, "payment.bind", `payment:${record.id}`, [record.date], { fxIncome: fxIncome(db, record.clientId, record.currency, record.allocations.map(row => row.invoiceId)) });
        postSettlements(db, now());
        // K1b: a receipt at each invoice it pays (`<invoice>/<k>`), with the invoice's rest after it.
        documents.receipts(actor, record.id, invoiceId => invoiceRestOf(storedMoves(db, { invoiceId }), invoiceId).toString(), randomUUID);
        return record;
      });
    },
    previewUnlink: planUnlink,
    unlink(actor: Actor, requestId: string, paymentId: string, on: string, reason: string, token: string) {
      return registryTransaction(db, () => {
        const done = db.prepare(`SELECT body FROM ${paymentUnlinksTable} WHERE id=?`).get(requestId);
        if (done) {
          const saved = paymentUnlink.parse(JSON.parse(String(done.body)));
          if (saved.paymentId === paymentId && saved.on === on && saved.reason === reason.trim() && saved.token === token) return saved;
          throw new SettlementError("conflict", "Этот запрос уже отвязал другой платёж.");
        }
        const linked = payment(paymentId);
        if (linked) requireReconciled(db, { clientId: linked.clientId, contractId: linked.contractId }, now());
        const plan = planUnlink(paymentId, on, reason);
        if (plan.token !== token) throw new SettlementError("conflict", "Предпросмотр отвязки устарел.");
        const record = paymentUnlink.parse({ id: requestId, paymentId, on, reason: reason.trim(), token, recordedAt: now(), recordedBy: actor.id });
        db.prepare(`INSERT INTO ${paymentUnlinksTable} (id, payment_id, body) VALUES (?, ?, ?)`).run(record.id, record.paymentId, JSON.stringify(record));
        noteGate(db, "payment.date", `payment:${record.paymentId}`, [on], { fxIncome: Boolean(linked && fxIncome(db, linked.clientId, linked.currency, linked.allocations.map(row => row.invoiceId))) });
        postSettlements(db, now());
        return record;
      });
    },
    previewOffset(scope: Scope, invoiceId: string, minor: string, on: string) {
      const { currency: _currency, ...preview } = planOffset(scope, invoiceId, minor, on);
      return preview;
    },
    offset(actor: Actor, requestId: string, scope: Scope, invoiceId: string, minor: string, on: string, token: string): AdvanceOffset {
      return registryTransaction(db, () => {
        const done = db.prepare(`SELECT body FROM ${advanceOffsetsTable} WHERE id=?`).get(requestId);
        if (done) {
          const saved = advanceOffset.parse(JSON.parse(String(done.body)));
          if (saved.clientId === scope.clientId && saved.contractId === scope.contractId && saved.invoiceId === invoiceId && saved.minor === minor
            && saved.on === on && saved.token === token) return saved;
          throw new SettlementError("conflict", "Этот запрос уже зачёл другой аванс.");
        }
        requireReconciled(db, scope, now());
        const plan = planOffset(scope, invoiceId, minor, on);
        if (plan.token !== token) throw new SettlementError("conflict", "Предпросмотр зачёта устарел.");
        const record = advanceOffset.parse({ id: requestId, ...scope, currency: plan.currency, invoiceId, minor, on, token,
          recordedAt: now(), recordedBy: actor.id });
        db.prepare(`INSERT INTO ${advanceOffsetsTable} (id, body) VALUES (?, ?)`).run(record.id, JSON.stringify(record));
        noteGate(db, "payment.date", `invoice:${invoiceId}`, [on], { fxIncome: fxIncome(db, record.clientId, record.currency, [invoiceId]) });
        postSettlements(db, now());
        return record;
      });
    },
  };
}
