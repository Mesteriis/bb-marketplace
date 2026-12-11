import { nonInvoiceReceipt, nonInvoiceReason } from "../../../core/reconciliation/non-invoice.ts";
import type { AccountingContext, AccountingSelection } from "./accounting.ts";
import { registryTransaction } from "../registry/migration.ts";
import { importedInvoice, reconciliationInvoiceCatalog, resolveInvoice, resolvedIssuedInvoice, type InvoiceSource } from "./invoices.ts";
import { invoiceIndex, migratePaymentNumbers, paymentTable, usesLegacyPaymentNumbers } from "./schema.ts";
import { payrollMarksDdl } from "../payroll/marks.ts";
import { accountTablesDdl } from "../accounts/schema.ts";
import { personalTablesDdl } from "../personal/schema.ts";
import { subscriptionTablesDdl } from "../subscriptions/schema.ts";
import { spainTaxTablesDdl } from "../spain-tax/schema.ts";
import { irpfTablesDdl } from "../irpf/schema.ts";
import { zenmoneyOutsideDdl, zenmoneyTablesDdl } from "../zenmoney/schema.ts";
import { cashTablesDdl } from "../accounts/cash-schema.ts";
import { budgetTablesDdl } from "../budget/schema.ts";
import { exchangeTablesDdl } from "../personal/exchange.ts";
import { goalTablesDdl } from "../goals/schema.ts";
import { familyTablesDdl } from "../irpf/family.ts";
import { closedYearsDdl } from "../irpf/closed-years.ts";
import { filedPeriodsDdl } from "../spain-tax/filed-periods.ts";
import { journalFieldsDdl } from "../registry/journal-privacy.ts";
import { taxLinksDdl } from "../taxes/links.ts";
import { radarTablesDdl } from "../radar/schema.ts";
import { contractReviewTablesDdl } from "../contract-review/schema.ts";
import { invoiceTablesDdl } from "../invoices/schema.ts";
import { settlementTablesDdl } from "../settlements/schema.ts";
import { booksDdl } from "../books/store.ts";
import { contractActionTablesDdl } from "../contract-actions/schema.ts";
import { saleRatesDdl } from "../spain-tax/sale-rates.ts";
import { clientTerritoryDdl } from "../spain-tax/client-territory.ts";
import { ecbRatesDdl, ecbRunsDdl } from "../spain-tax/ecb-rates.ts";
import { cbrHistoryDdl } from "../russia-tax/cbr-history.ts";
import { periodJournalDdl } from "../periods/journal.ts";
import { periodDryDdl } from "../periods/dry.ts";
import { closeSnapshotsDdl } from "../periods/close-snapshots.ts";
import { exchangeDealTablesDdl } from "../personal/exchange-deals.ts";
import { cbrEurTablesDdl } from "../russia-tax/cbr-store.ts";
import { settlementLinked, settlementLinkedSql } from "../settlements/linked.ts";
import { legacyInvoiceId, legacySplit, legacyStandingSql, legacyUnlinked, registerInvoice, writeLegacyTerms } from "../settlements/legacy.ts";
import { postSettlements, requireReconciled, storedMoves } from "../settlements/register.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import { randomUUID } from "node:crypto";
import { openInvoiceDocuments } from "../invoices/documents.ts";
import type { LegacyTerms } from "../../../core/settlements/contract.ts";
import { maskCards } from "../../../core/accounts/statement.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { parseStatement, validateBankKey, type BankOperation, type OperationKey } from "../../../core/reconciliation/csv.ts";
import {
  invoiceBalance, paymentFor, paymentReason, ReconciliationError,
  type InvoiceKey, type IssuedInvoiceSource, type Payment, type ReconciliationReason,
} from "../../../core/reconciliation/payment.ts";

type Row = Record<string, unknown>;

function bankOperation(row: Row): BankOperation {
  return {
    account: row.account as string,
    id: row.id as string,
    date: row.date as string,
    minor: row.minor as string,
    currency: row.currency as string,
    description: row.description as string,
  };
}

/** A description as compared: card numbers masked (an earlier import kept them full), spaces collapsed. */
const comparable = (description: string) => maskCards(description).replace(/\s+/gu, " ").trim();

/**
 * The same bank operation: the named fields equal — the amount as a number, the description once normalized. Field by
 * field, not as JSON: a parser that builds the object in another order (Revolut) is the same operation.
 */
/**
 * An operation the contract's account takes: in the contract's currency, or — `converted`, an autónomo's contract settled
 * in another currency — in EUR: the bank credits euros, which pay the contract by the amount they covered (spec
 * 2026-12-08-fx-income-design.md §3.2). Other contours (a salary in RUB) keep their one currency.
 */
const payable = (operation: string, contract: string, converted: boolean) =>
  operation === contract || (converted && contract !== "EUR" && operation === "EUR");

function sameOperation(stored: BankOperation, incoming: BankOperation) {
  return stored.account === incoming.account && stored.id === incoming.id && stored.date === incoming.date
    && stored.currency === incoming.currency && BigInt(stored.minor) === BigInt(incoming.minor)
    && comparable(stored.description) === comparable(incoming.description);
}

/**
 * `stored` runs after an import that saved new operations has committed, e.g. to label them with the owner's rules. Its
 * failure leaves the import as it is: `warn` tells the plugin log, the operations stay unlabelled until the next read.
 */
type TwinHook = { same: ReadonlyMap<string, string>; pending: ReadonlySet<string>; doubts: ReadonlyMap<string, unknown> };

/**
 * `twins` names statement rows that are operations ZenMoney already brought (statement id → that operation's id): the
 * import counts them `same` and `recordTwins` keeps the pairs in the import's transaction.
 */
export function createReconciliation(db: ImportDatabase, context?: { accounting: AccountingContext; issuedArchive: string },
  hooks?: { stored?(): void; warn?(message: string): void;
    twins?(account: string, incoming: BankOperation[]): TwinHook;
    recordTwins?(account: string, twins: TwinHook, incoming: BankOperation[]): void }) {
  const accounting = context?.accounting;
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_bank_operations (
      account TEXT NOT NULL, id TEXT NOT NULL, date TEXT NOT NULL,
      minor TEXT NOT NULL, currency TEXT NOT NULL, description TEXT NOT NULL,
      PRIMARY KEY (account, id)
    ) STRICT;
    ${paymentTable}
    CREATE TABLE IF NOT EXISTS ledger_bank_non_invoice (
      account TEXT NOT NULL, id TEXT NOT NULL, receipt TEXT NOT NULL CHECK(json_valid(receipt)),
      PRIMARY KEY (account, id),
      FOREIGN KEY (account, id) REFERENCES ledger_bank_operations (account, id)
    ) STRICT;
    ${invoiceIndex}
    ${payrollMarksDdl}
    ${accountTablesDdl}
    ${personalTablesDdl}
    ${zenmoneyTablesDdl}
    ${zenmoneyOutsideDdl}
    ${subscriptionTablesDdl}
    ${spainTaxTablesDdl}
    ${irpfTablesDdl}
    ${cashTablesDdl}
    ${budgetTablesDdl}
    ${exchangeTablesDdl}
    ${goalTablesDdl}
    ${familyTablesDdl}
    ${radarTablesDdl}
    ${contractReviewTablesDdl}
    ${invoiceTablesDdl}
    ${settlementTablesDdl}
    ${booksDdl}
    ${contractActionTablesDdl}
    ${saleRatesDdl}
    ${clientTerritoryDdl}
    ${ecbRatesDdl}
    ${ecbRunsDdl}
    ${cbrHistoryDdl}
    ${periodJournalDdl}
    ${periodDryDdl}
    ${closeSnapshotsDdl}
    ${exchangeDealTablesDdl}
    ${cbrEurTablesDdl}
    ${closedYearsDdl}
    ${filedPeriodsDdl}
    ${journalFieldsDdl}
    ${taxLinksDdl}
  `);
  if (usesLegacyPaymentNumbers(db)) registryTransaction(db, () => {
    if (usesLegacyPaymentNumbers(db)) migratePaymentNumbers(db);
  });

  const findOperation = db.prepare("SELECT * FROM ledger_bank_operations WHERE account=? AND id=?");
  const storeOperation = db.prepare("INSERT INTO ledger_bank_operations VALUES (?, ?, ?, ?, ?, ?)");
  const findPayment = db.prepare("SELECT * FROM ledger_bank_payments WHERE account=? AND id=?");
  const findNonInvoice = db.prepare("SELECT receipt FROM ledger_bank_non_invoice WHERE account=? AND id=?");
  const storeNonInvoice = db.prepare("INSERT INTO ledger_bank_non_invoice VALUES (?, ?, ?)");
  const storePayment = db.prepare("INSERT INTO ledger_bank_payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const listPayments = db.prepare(`SELECT p.account, p.net_minor, p.fee_minor, p.receipt, b.currency
    FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id)
    WHERE p.archive=? AND p.year=? AND p.number=?`);
  const listUnmatched = db.prepare(`
    SELECT operation.* FROM ledger_bank_operations AS operation
    LEFT JOIN ledger_bank_payments AS payment USING (account, id)
    LEFT JOIN ledger_bank_non_invoice AS non_invoice USING (account, id)
    WHERE operation.account=? AND (payment.id IS NULL OR NOT ${legacyStandingSql(db, "payment")}) AND non_invoice.id IS NULL
      AND NOT ${settlementLinkedSql("operation")}
      AND NOT EXISTS (SELECT 1 FROM ledger_account_transfers transfer WHERE transfer.state='confirmed'
        AND ((transfer.from_account=operation.account AND transfer.from_id=operation.id)
          OR (transfer.to_account=operation.account AND transfer.to_id=operation.id)))
    ORDER BY operation.date, operation.id
  `);

  function inTransaction<T>(mode: "BEGIN" | "BEGIN IMMEDIATE", run: () => T): T {
    db.exec(mode);
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function accountCurrency(account: string, scope?: AccountingSelection): string | undefined {
    if (!accounting) return undefined;
    if (!scope && (accounting.legacy(account) || accounting.ownAccount(account))) return undefined;
    const context = scope && accounting.current(scope);
    // A client may pay into the contract's own account or any account the owner added that settles no contract.
    if (!context || (context.accountId !== account && !accounting.ownAccount(account))) {
      throw new ReconciliationError("Расчётный счёт не относится к выбранному договору клиента.");
    }
    return context.currency;
  }

  /** The contract of `scope` is an autónomo's: its account may take EUR for another currency (payable). */
  const converted = (scope?: AccountingSelection) => Boolean(scope && accounting?.current(scope)?.contour === "autonomo");

  function checkCurrency(operations: BankOperation[], currency?: string, fx = false) {
    if (currency && operations.some(operation => !payable(operation.currency, currency, fx))) {
      throw new ReconciliationError("Валюта операции не соответствует расчётному счёту.");
    }
  }

  function planImport(account: string, operations: BankOperation[], scope?: AccountingSelection) {
    // An account the autónomo's several contracts share: the statement belongs to none of them yet — each operation has to
    // be payable by at least one; the owner picks the contract when linking a receipt (slice 2b of fx income).
    const shared = !scope && accounting ? accounting.onAccount(account) : [];
    const currency = shared.length > 1 ? undefined : accountCurrency(account, scope);
    if (shared.length > 1 && operations.some(operation => !shared.some(bound => payable(operation.currency, bound.currency, bound.contour === "autonomo")))) {
      throw new ReconciliationError("Валюта операции не соответствует расчётному счёту.");
    }
    checkCurrency(operations, currency, converted(scope));
    const inserted = new Map<string, BankOperation>();
    const counts: { insert: number; same: number; conflict: number; pending?: number } = { insert: 0, same: 0, conflict: 0 };
    const conflicts: string[] = [];
    const twins = hooks?.twins?.(account, operations.filter(row => !findOperation.get(row.account, row.id)))
      ?? { same: new Map<string, string>(), pending: new Set<string>(), doubts: new Map<string, unknown>() };
    for (const operation of operations) {
      const stored = findOperation.get(operation.account, operation.id);
      const current = inserted.get(operation.id) ?? (stored && bankOperation(stored));
      if (!current && twins.same.has(operation.id)) {
        counts.same++;
      } else if (!current && twins.pending.has(operation.id)) {
        // Waits for the owner's decision on a ZenMoney operation: out of the ledger until then.
        counts.pending = (counts.pending ?? 0) + 1;
      } else if (!current) {
        counts.insert++;
        inserted.set(operation.id, operation);
      } else if (sameOperation(current, operation)) {
        counts.same++;
      } else {
        counts.conflict++;
        conflicts.push(operation.id);
      }
    }
    const token = sha256(JSON.stringify(["ledger-bank-csv-v1", operations, ...(scope ? [scope, currency] : []),
      ...(twins.same.size || twins.pending.size ? [[...twins.same], [...twins.pending]] : [])]));
    return { inserted, twins, preview: { counts, conflicts, token } };
  }

  function readInvoice(key: InvoiceKey, scope?: AccountingSelection, account?: string,
    writing = false, replay?: { issued?: IssuedInvoiceSource }): { invoice: InvoiceSource; payments: Payment[] } {
    const settlement = (scope && accounting?.current(scope)) ?? undefined;
    const allowImported = !accounting || (scope ? accounting.invoiceArchive(scope) === key.archive
      : !accounting.reservedArchives().includes(key.archive));
    const issuedContract = settlement?.contour === "autonomo" && context?.issuedArchive === key.archive
      ? settlement.contractId : undefined;
    if (!allowImported && !issuedContract) {
      throw new ReconciliationError("Счёт для сверки не относится к выбранному контуру.");
    }
    if (replay?.issued && replay.issued.contractId !== issuedContract) {
      throw new ReconciliationError("Выданный счёт не относится к выбранному договору.");
    }
    const saved = replay
      ? (replay.issued ? resolvedIssuedInvoice(db, key, replay.issued) : allowImported ? importedInvoice(db, key) : null)
      : resolveInvoice(db, key, allowImported, issuedContract);
    if (!saved) throw new ReconciliationError("Счёт для сверки не найден.");
    const receivable = (value: unknown) => settlement !== undefined &&
      (value === settlement.accountId || Boolean(accounting?.ownAccount(String(value))));
    if (settlement && (settlement.currency !== saved.currency || (account && !receivable(account)))) {
      throw new ReconciliationError("Расчётный счёт или валюта не соответствует счёту для сверки.");
    }
    const rows = listPayments.all(key.archive, key.year, key.number);
    const wantedAccount = account ?? settlement?.accountId;
    const sameSource = (row: Row) => JSON.stringify(JSON.parse(String(row.receipt)).issued) === JSON.stringify(saved.issued);
    if (writing && rows.some(row => !sameSource(row))) {
      throw new ReconciliationError("Под этим номером уже сверялся другой счёт.");
    }
    if (accounting && writing && rows.some(row => (settlement ? !receivable(row.account) : row.account !== wantedAccount)
      || row.currency !== saved.currency)) {
      throw new ReconciliationError("Счёт уже сверялся с другим расчётным счётом или валютой.");
    }
    if (accounting && wantedAccount === undefined && new Set(rows.map(row => row.account)).size > 1) {
      throw new ReconciliationError("Для остатка нужен один расчётный счёт.");
    }
    const payments = rows.filter(row => sameSource(row) && (!accounting || (
      row.currency === saved.currency &&
      (settlement ? receivable(row.account) : wantedAccount === undefined || row.account === wantedAccount) &&
      (settlement !== undefined || accounting.legacy(String(row.account)))
    ))).map(row => ({ netMinor: row.net_minor as string, feeMinor: row.fee_minor as string }));
    return { invoice: saved, payments };
  }

  /** The invoice by the settlements register when it holds it: one rest for every path that pays it. */
  function registered(invoice: InvoiceSource, invoiceKey: InvoiceKey) {
    return registerInvoice(db, legacyInvoiceId(invoice.issued, invoiceKey));
  }

  function balanceOf(invoice: InvoiceSource, invoiceKey: InvoiceKey, payments: Payment[]) {
    const state = registered(invoice, invoiceKey);
    if (!state) return invoiceBalance(invoice, payments);
    const rest = state.restMinor > 0n ? state.restMinor : 0n;
    // The register's amount: with Spanish IVA it is the base and the IVA.
    return { currency: invoice.currency, totalMinor: state.totalMinor.toString(), paidMinor: (state.totalMinor - rest).toString(),
      netMinor: state.netMinor.toString(), feeMinor: state.feeMinor.toString(), remainingMinor: state.restMinor.toString() };
  }

  function planPayment(key: OperationKey, invoiceKey: InvoiceKey, feeMinor: string, scope?: AccountingSelection) {
    const currency = accountCurrency(key.account, scope);
    if (findPayment.get(key.account, key.id)) {
      throw new ReconciliationError(legacyUnlinked(db, key.account, key.id)
        ? "Поступление отвязано: свяжите его со счетами через распределение." : "Операция уже сверена.");
    }
    if (findNonInvoice.get(key.account, key.id)) throw new ReconciliationError("Поступление уже учтено без счёта.");
    if (settlementLinked(db, key.account, key.id)) throw new ReconciliationError("Поступление уже связано со счетами.");
    const saved = findOperation.get(key.account, key.id);
    if (!saved) throw new ReconciliationError("Банковская операция не найдена.");
    const operation = bankOperation(saved);
    checkCurrency([operation], currency);
    const { invoice, payments } = readInvoice(invoiceKey, scope, key.account, true);
    const state = registered(invoice, invoiceKey);
    let terms: LegacyTerms | undefined;
    let payment: Payment;
    let balance: ReturnType<typeof invoiceBalance>;
    if (state) {
      // The register's rest, whichever path paid: a receipt above it becomes the client's advance, a paid invoice takes none.
      if (typeof feeMinor !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(feeMinor)) {
        throw new ReconciliationError("Укажите сумму комиссии в минорных единицах.");
      }
      if (BigInt(operation.minor) <= 0n) throw new ReconciliationError("Со счётом можно сверить только поступление.");
      if (operation.currency !== invoice.currency) throw new ReconciliationError("Валюта поступления отличается от валюты счёта.");
      if (state.closed) throw new ReconciliationError("Счёт аннулирован или заменён: сверьте поступление с действующим счётом.");
      if (state.restMinor <= 0n) {
        throw new ReconciliationError("Счёт уже оплачен: свяжите поступление через распределение — оно станет авансом клиента.");
      }
      payment = { netMinor: operation.minor, feeMinor };
      terms = legacySplit(state.invoiceId, state.restMinor, BigInt(operation.minor) + BigInt(feeMinor));
      if (BigInt(feeMinor) > BigInt(terms.allocatedMinor)) throw new ReconciliationError("Комиссия больше суммы, которую берёт счёт.");
      const remaining = state.restMinor - BigInt(terms.allocatedMinor);
      balance = { currency: invoice.currency, totalMinor: state.totalMinor.toString(), paidMinor: (state.totalMinor - remaining).toString(),
        netMinor: (state.netMinor + BigInt(terms.allocatedMinor) - BigInt(feeMinor)).toString(),
        feeMinor: (state.feeMinor + BigInt(feeMinor)).toString(), remainingMinor: remaining.toString() };
    } else {
      ({ payment, balance } = paymentFor(operation, invoice, payments, feeMinor));
    }
    const { archive, year, number } = invoiceKey;
    const token = sha256(JSON.stringify(["ledger-bank-payment-v1", operation, archive, year, number, payment, balance,
      ...(scope ? [scope.clientId, scope.contractId] : []),
      ...(invoice.issued ? [invoice.issued] : []),
    ]));
    const receipt = { operation, invoice: { archive, year, number }, payment, balance, token,
      ...(scope ? { selection: scope } : {}),
      ...(invoice.issued ? { issued: invoice.issued } : {}),
    };
    return { receipt, terms };
  }

  return {
    invoiceCatalog(scope?: AccountingSelection) {
      const binding = scope && accounting?.current(scope);
      return reconciliationInvoiceCatalog(db, {
        importedArchive: scope ? accounting?.invoiceArchive(scope) ?? null : undefined,
        excludedArchives: scope ? undefined : accounting?.reservedArchives(),
        currency: binding?.currency,
        issued: binding?.contour === "autonomo" && context
          ? { archive: context.issuedArchive, contractId: binding.contractId } : undefined,
      });
    },
    previewImport(account: string, csv: string, scope?: AccountingSelection) {
      return this.previewOperations(account, parseStatement(account, csv), scope);
    },
    applyImport(account: string, csv: string, token: string, scope?: AccountingSelection) {
      const { alongside: _, ...preview } = this.applyOperations(account, parseStatement(account, csv), token, scope);
      return preview;
    },
    /** A statement already read into operations (CSV or another bank format). */
    previewOperations(account: string, operations: BankOperation[], scope?: AccountingSelection) {
      return inTransaction("BEGIN", () => planImport(account, operations, scope).preview);
    },
    /** `alongside` runs in the same transaction after the operations are stored, e.g. to keep the source file. */
    applyOperations<T = undefined>(account: string, operations: BankOperation[], token: string, scope?: AccountingSelection,
      alongside?: () => T) {
      const { saved, ...result } = inTransaction("BEGIN IMMEDIATE", () => {
        const { inserted, twins, preview } = planImport(account, operations, scope);
        if (preview.token !== token) throw new ReconciliationError("Предпросмотр импорта устарел.");
        if (preview.counts.conflict) throw new ReconciliationError("В выписке есть конфликт идентификаторов.");
        for (const row of inserted.values()) {
          storeOperation.run(row.account, row.id, row.date, row.minor, row.currency, row.description);
        }
        hooks?.recordTwins?.(account, twins, operations);
        return { ...preview, alongside: alongside?.(), saved: inserted.size };
      });
      if (saved && hooks?.stored) {
        try {
          hooks.stored();
        } catch (error) {
          hooks.warn?.(`Операции импортированы, но не размечены правилами: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return result;
    },
    unmatched(account: string, scope?: AccountingSelection) {
      validateBankKey(account);
      const currency = accountCurrency(account, scope);
      const fx = converted(scope);
      return listUnmatched.all(account).map(bankOperation).filter(row => !currency || payable(row.currency, currency, fx));
    },
    accountNonInvoice(key: OperationKey, reason: string, author: string, scope?: AccountingSelection) {
      return inTransaction("BEGIN IMMEDIATE", () => {
        const currency = accountCurrency(key.account, scope);
        const explanation = nonInvoiceReason.safeParse(reason);
        if (!explanation.success) throw new ReconciliationError("Укажите причину учёта поступления без счёта.");
        const saved = findOperation.get(key.account, key.id);
        if (!saved || BigInt(String(saved.minor)) <= 0n) {
          throw new ReconciliationError("Учесть без счёта можно только банковское поступление.");
        }
        checkCurrency([bankOperation(saved)], currency, converted(scope));
        if (findPayment.get(key.account, key.id) || settlementLinked(db, key.account, key.id)) {
          throw new ReconciliationError("Операция уже сопоставлена со счётом.");
        }
        const previous = findNonInvoice.get(key.account, key.id);
        if (previous) {
          const receipt = nonInvoiceReceipt.parse(JSON.parse(String(previous.receipt)));
          if (receipt.reason !== explanation.data || receipt.selection?.clientId !== scope?.clientId ||
            receipt.selection?.contractId !== scope?.contractId) {
            throw new ReconciliationError("Операция уже учтена без счёта с другой причиной или принадлежностью.");
          }
          return receipt;
        }
        const receipt = nonInvoiceReceipt.parse({
          operation: key, reason: explanation.data, author, recordedAt: new Date().toISOString(),
          ...(scope ? { selection: scope } : {}),
        });
        storeNonInvoice.run(key.account, key.id, JSON.stringify(receipt));
        return receipt;
      });
    },
    balance(key: InvoiceKey, scope?: AccountingSelection) {
      return inTransaction("BEGIN", () => {
        const { invoice, payments } = readInvoice(key, scope);
        return balanceOf(invoice, key, payments);
      });
    },
    propose(key: OperationKey, invoice: InvoiceKey, feeMinor: string, scope?: AccountingSelection) {
      return inTransaction("BEGIN", () => planPayment(key, invoice, feeMinor, scope).receipt);
    },
    confirm(key: OperationKey, invoice: InvoiceKey, feeMinor: string, token: string, reason?: ReconciliationReason, scope?: AccountingSelection) {
      return inTransaction("BEGIN IMMEDIATE", () => {
        const currency = accountCurrency(key.account, scope);
        const prior = findPayment.get(key.account, key.id);
        if (prior) {
          if (prior.token !== token || prior.archive !== invoice.archive || prior.year !== invoice.year
            || prior.number !== invoice.number || prior.fee_minor !== feeMinor) {
            throw new ReconciliationError("Операция уже сверена.");
          }
          const receipt = JSON.parse(prior.receipt as string) as ReturnType<typeof planPayment>["receipt"] & { reason?: ReconciliationReason };
          readInvoice(invoice, scope, key.account, false, receipt);
          checkCurrency([receipt.operation], currency);
          const savedReason = receipt.reason === undefined ? paymentReason(receipt.payment, receipt.balance) : receipt.reason;
          if (reason !== undefined && reason !== savedReason) {
            throw new ReconciliationError("Причина расхождения отличается от подтверждённой.");
          }
          return { ...receipt, reason: savedReason };
        }
        // The one guard of the register (settlements/register.ts) when the link names its client and contract.
        if (scope?.clientId && scope.contractId) {
          try {
            requireReconciled(db, { clientId: scope.clientId, contractId: scope.contractId }, new Date().toISOString());
          } catch (error) {
            if (error instanceof SettlementError) throw new ReconciliationError(error.message);
            throw error;
          }
        }
        const { receipt: proposal, terms } = planPayment(key, invoice, feeMinor, scope);
        if (proposal.token !== token) throw new ReconciliationError("Предложение сверки устарело.");
        const expected = paymentReason(proposal.payment, proposal.balance);
        if (reason !== undefined && reason !== expected) {
          throw new ReconciliationError("Причина не соответствует расхождению.");
        }
        const receipt = { ...proposal, reason: expected };
        storePayment.run(key.account, key.id, invoice.archive, invoice.year, invoice.number,
          proposal.payment.netMinor, feeMinor, token, JSON.stringify(receipt));
        if (terms) {
          writeLegacyTerms(db, key.account, key.id, terms);
          postSettlements(db, new Date().toISOString());
        }
        // K1c: the link's receipt at its invoice when the invoice has a series number; the register is posted first only
        // when a receipt is due, so the rest after the payment counts it.
        openInvoiceDocuments(db, () => new Date().toISOString()).legacyReceipts({ id: "ledger" }, () => {
          postSettlements(db, new Date().toISOString());
          return storedMoves(db);
        }, randomUUID);
        return receipt;
      });
    },
  };
}
