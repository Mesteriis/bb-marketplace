// Payroll reconciliation of an employment contract: statement import, payslips, matching and the owner's marks.
import type { z } from "zod";
import type { payrollRpcSchemas, PayrollAction, PayrollView } from "../../../core/payroll/contract.ts";
import { paymentKey, reconcilePayroll } from "../../../core/payroll/matching.ts";
import { payrollPending } from "../../../core/payroll/overview.ts";
import { parseTbankStatement, statementOperations } from "../../../core/payroll/statement.ts";
import { parseStatement, type BankOperation } from "../../../core/reconciliation/csv.ts";
import { ReconciliationError } from "../../../core/reconciliation/payment.ts";
import type { Actor, Settlement } from "../../../core/registry/model.ts";
import { DocumentError, openDocumentStore } from "../documents/store.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import type { AccountingContext } from "../reconciliation/accounting.ts";
import type { createReconciliation } from "../reconciliation/service.ts";
import type { createRegistryStore } from "../registry/store.ts";
import { openPayrollMarks } from "./marks.ts";
import { openPayslips } from "./payslips.ts";
import { pdfLines } from "./pdf-text.ts";

type Selection = { clientId: string; contractId: string };
type Statement = z.output<typeof payrollRpcSchemas["payroll.previewImport"]["input"]>;
const dotted = (date: string) => date.split("-").reverse().join(".");

export function createPayroll(deps: {
  db: ImportDatabase;
  registry: ReturnType<typeof createRegistryStore>;
  accounting: AccountingContext;
  bank: ReturnType<typeof createReconciliation>;
  today(): string;
}) {
  const { db, accounting, bank } = deps;
  const payslips = openPayslips(db, deps.registry);
  const marks = openPayrollMarks(db);
  const documents = openDocumentStore(db);
  const incoming = db.prepare(`SELECT id, date, minor, description FROM ledger_bank_operations
    WHERE account=? AND currency=? ORDER BY date, id`);
  const accountedWithoutInvoice = db.prepare(`SELECT o.id, o.date, o.minor FROM ledger_bank_non_invoice n
    JOIN ledger_bank_operations o USING (account, id) WHERE o.account=? AND o.currency=?`);

  function settlement(selection: Selection): Settlement {
    const owned = accounting.contract(selection.contractId);
    const current = owned?.clientId === selection.clientId ? accounting.current(selection) : null;
    if (current?.contour !== "employment") {
      throw new ReconciliationError("Сверка зарплаты доступна трудовому договору с настроенным счётом.");
    }
    return current;
  }

  async function read(input: Statement) {
    const binding = settlement(input);
    const scope = { clientId: input.clientId, contractId: input.contractId };
    if (input.format === "csv") return { binding, scope, operations: parseStatement(binding.accountId, input.content) };
    const bytes = Buffer.from(input.content, "base64");
    const operations = statementOperations(binding.accountId, parseTbankStatement(await pdfLines(bytes)));
    return { binding, scope, operations, pdf: bytes };
  }

  /** The statement PDF goes to the owner's document archive under a title made from its dates only. */
  function keep(pdf: Buffer, operations: BankOperation[]) {
    const dates = operations.map(row => row.date).sort();
    const [from, to] = [dates[0], dates[dates.length - 1]];
    const id = `statement-${sha256(pdf).slice(0, 24)}`;
    try {
      documents.add({ id, title: `Выписка трудового счёта · ${dotted(from)}–${dotted(to)}`, type: "certificate", date: to,
        counterparty: "Т-Банк", name: `tbank-statement-${from}-${to}.pdf`, contentBase64: pdf.toString("base64") });
    } catch (error) {
      if (!(error instanceof DocumentError)) throw error;
      if (error.code !== "conflict") throw new ReconciliationError(error.message);
    }
    return id;
  }

  async function view(selection: Selection, actor: Actor): Promise<PayrollView> {
    const binding = settlement(selection);
    const slips = await payslips.forContract(actor, selection);
    const operations = incoming.all(binding.accountId, binding.currency).map(row => ({
      id: String(row.id), date: String(row.date), minor: String(row.minor), description: String(row.description),
    }));
    const today = deps.today();
    return { ...reconcilePayroll({ payslips: slips, operations, marks: marks.forAccount(binding.accountId), today }), today };
  }

  /** The first month of employment over the contracts (their first versions); `null` — a contract without one. */
  function startMonth(actor: Actor, contracts: readonly string[]) {
    const first = new Map<string, string>();
    let after: number | undefined;
    do {
      const page = deps.registry.list(actor, "contractVersion", { after, limit: 100 });
      for (const record of page.items) {
        if (record.kind !== "contractVersion" || !contracts.includes(record.contractId)) continue;
        const known = first.get(record.contractId);
        if (!known || record.startsOn < known) first.set(record.contractId, record.startsOn);
      }
      after = page.next ?? undefined;
    } while (after !== undefined);
    const each = contracts.map(id => ({ id, startMonth: first.get(id)?.slice(0, 7) ?? null }));
    if (!contracts.length || contracts.some(id => !first.has(id))) return { first: null, each };
    return { first: [...first.values()].sort()[0].slice(0, 7), each };
  }

  return {
    view,
    /** Parses and keeps the payslips not kept yet: the upload's and the start's step. */
    rememberPayslips: (actor: Actor) => payslips.remember(actor),
    /** «К выплате» by month over every payslip, parsed as a read parses (no write). */
    payslipPayable: (actor: Actor) => payslips.payable(actor),
    /** The statement key of the contract's current employment settlement. */
    account: (selection: Selection) => settlement(selection).accountId,
    async previewImport(input: Statement) {
      const { binding, scope, operations } = await read(input);
      return { ...bank.previewOperations(binding.accountId, operations, scope), operations: operations.length };
    },
    async applyImport(input: Statement & { confirmation: string }) {
      const { binding, scope, operations, pdf } = await read(input);
      const { alongside, ...preview } = bank.applyOperations(binding.accountId, operations, input.confirmation, scope,
        () => pdf ? keep(pdf, operations) : null);
      return { ...preview, operations: operations.length, document: alongside ?? null };
    },
    async mark(selection: Selection, operation: string, action: PayrollAction, actor: Actor) {
      const binding = settlement(selection);
      const row = db.prepare("SELECT minor FROM ledger_bank_operations WHERE account=? AND id=? AND currency=?")
        .get(binding.accountId, operation, binding.currency);
      if (!row || BigInt(String(row.minor)) <= 0n) throw new ReconciliationError("Поступление не найдено на счёте договора.");
      if (action.kind === "link" || action.kind === "unlink") {
        const known = (await payslips.forContract(actor, selection)).some(slip => slip.payments?.some(payment => paymentKey(payment) === action.payment));
        if (!known) throw new ReconciliationError("Выплата не найдена в листках договора.");
      }
      marks.apply(binding.accountId, operation, action, { selection: { clientId: selection.clientId, contractId: selection.contractId }, author: actor.id });
      return view(selection, actor);
    },
    /**
     * Received salary by month and what waits for the owner, for the overview; null for other contours. Incoming
     * operations the owner accounted without an invoice before this reconciliation existed still count, once.
     */
    /**
     * The payslip figures of a year over every employment contract, by month: accrued, НДФЛ and the day of the month's
     * last payroll payment (the rate day of the Spanish return). For the taxes of Russia; nothing else reads them.
     */
    async taxMonths(actor: Actor, year: number) {
      const rows: { month: string; contractId: string; document: string; accruedMinor: string | null; ndflMinor: string | null;
        taxableYtdMinor: string | null; paidOn: string | null }[] = [];
      const contracts: string[] = [];
      let after: number | undefined;
      do {
        const page = deps.registry.list(actor, "contract", { after, limit: 100 });
        for (const record of page.items) {
          if (record.kind !== "contract") continue;
          const selection = { clientId: record.clientId, contractId: record.id };
          if (accounting.current(selection)?.contour !== "employment") continue;
          contracts.push(record.id);
          for (const row of await payslips.figuresForContract(actor, selection)) {
            if (!row.month.startsWith(`${year}-`)) continue;
            rows.push({ month: row.month, contractId: record.id, document: row.document, accruedMinor: row.payslip?.accruedMinor ?? null,
              ndflMinor: row.payslip?.ndflMinor ?? null, taxableYtdMinor: row.payslip?.taxableYtdMinor ?? null,
              paidOn: row.payslip?.payments.map(payment => payment.date).sort().at(-1) ?? null });
          }
        }
        after = page.next ?? undefined;
      } while (after !== undefined);
      const starts = startMonth(actor, contracts);
      return { months: rows, startMonth: starts.first, contracts: starts.each };
    },
    async overview(selection: Selection, actor: Actor, month: string) {
      const owned = accounting.contract(selection.contractId);
      const current = owned?.clientId === selection.clientId ? accounting.current(selection) : null;
      if (current?.contour !== "employment") return null;
      const reconciled = await view(selection, actor);
      const salary = new Set([
        ...reconciled.months.flatMap(row => row.payments.flatMap(payment => payment.operation ? [payment.operation.id] : [])),
        ...reconciled.unmatched.flatMap(row => row.mark?.kind === "salary" ? [row.id] : []),
      ]);
      const received = new Map(reconciled.received.map(row => [row.month, BigInt(row.minor)]));
      // Receipts the owner said are not salary stay out, even when accounted without an invoice before.
      const notSalary = new Set(reconciled.unmatched.flatMap(row => row.mark?.kind === "notSalary" ? [row.id] : []));
      for (const row of accountedWithoutInvoice.all(current.accountId, current.currency)) {
        if (salary.has(String(row.id)) || notSalary.has(String(row.id))) continue;
        const period = String(row.date).slice(0, 7);
        received.set(period, (received.get(period) ?? 0n) + BigInt(String(row.minor)));
      }
      return { pending: payrollPending(reconciled, month), received };
    },
  };
}

export type Payroll = ReturnType<typeof createPayroll>;
