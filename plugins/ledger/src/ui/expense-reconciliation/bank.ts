import { PaymentDisclosure } from "../disclosure/index.ts";
import { createElement as h, useState, type ChangeEvent, type SyntheticEvent } from "react";
import { validateBankKey, type BankOperation, type OperationKey } from "../../core/reconciliation/csv.ts";
import type { invoiceBalance, InvoiceAmount, InvoiceKey, Payment } from "../../core/reconciliation/payment.ts";
import { card, field, listState, minorUnits, money, rows, useAction, type Rows } from "./controls.ts";
import { FileField } from "../kit/file-field.tsx";

export type BankImportPreview = {
  counts: { insert: number; same: number; conflict: number };
  conflicts: readonly string[];
  token: string;
};

export type PaymentProposal = {
  operation: BankOperation;
  invoice: InvoiceKey;
  payment: Payment;
  balance: ReturnType<typeof invoiceBalance>;
  token: string;
};

export type ReconciliationReason = "bank_fee" | "partial_payment" | "partial_payment_with_fee";

const reasonLabels: Record<ReconciliationReason, string> = {
  bank_fee: "Комиссия банка",
  partial_payment: "Частичная оплата",
  partial_payment_with_fee: "Частичная оплата и комиссия банка",
};

export type ReconciliationInvoice = InvoiceKey & InvoiceAmount & { label: string };

export interface BankReconciliationProps {
  defaultAccount?: string;
  invoices: Rows<ReconciliationInvoice>;
  operations: Rows<BankOperation>;
  loadOperations: (account: string) => Promise<void>;
  previewImport: (account: string, csv: string) => Promise<BankImportPreview>;
  applyImport: (account: string, csv: string, token: string) => Promise<BankImportPreview>;
  propose: (operation: OperationKey, invoice: InvoiceKey, feeMinor: string) => Promise<PaymentProposal>;
  accountNonInvoice?: (operation: OperationKey, reason: string) => Promise<void>;
  confirm: (
    operation: OperationKey,
    invoice: InvoiceKey,
    feeMinor: string,
    token: string,
    reason: ReconciliationReason | null,
  ) => Promise<PaymentProposal>;
}

export function BankReconciliation(props: BankReconciliationProps) {
  const [account, setAccount] = useState(props.defaultAccount ?? "");
  const action = useAction();
  const key = account.trim();
  return h("div", { className: "ledger-records" },
    card("Банковская сверка",
      h("form", { onSubmit: (event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        void action.run(async () => {
          validateBankKey(key);
          await props.loadOperations(key);
          return "Операции выписки загружены.";
        });
      } },
        h("fieldset", { disabled: action.busy },
          field("Банковский счёт", id => h("input", { id,
            value: account, readOnly: props.defaultAccount !== undefined, required: true, maxLength: 256,
            onChange: event => { setAccount(event.currentTarget.value); action.clear(); },
          })),
          h("button", { type: "submit" }, "Загрузить операции")),
        action.feedback)),
    h(StatementImport, { ...props, account: key, key }),
    h(PaymentMatch, { ...props, account: key, key: "payment-" + key }));
}

function StatementImport({ account, previewImport, applyImport }: Pick<BankReconciliationProps, "previewImport" | "applyImport"> & { account: string }) {
  const action = useAction();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<{ csv: string; result: BankImportPreview }>();
  return card("Импорт выписки",
    h("form", { onSubmit: (event: SyntheticEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!file) return;
      setPreview(undefined);
      void action.run(async () => {
        validateBankKey(account);
        if (!file.size || file.size > 40_000_000) throw new Error("Проверьте размер CSV.");
        const csv = await file.text();
        const result = await previewImport(account, csv);
        setPreview({ csv, result });
      });
    } },
      h("fieldset", { disabled: action.busy || !account },
        field("Выписка CSV", id => h(FileField, { id,
          accept: ".csv,text/csv", required: true,
          onChange: event => { setFile(event.currentTarget.files?.[0]); setPreview(undefined); action.clear(); },
        })),
        h("button", { type: "submit", disabled: !file }, "Просмотреть выписку"))),
    !account && h("p", null, "Укажите банковский счёт для импорта."),
    preview && h("div", { className: "ledger-search-results" },
      h("div", { className: "ledger-record-row", role: "status" },
        h("span", null, `Новые: ${preview.result.counts.insert}`),
        h("span", null, `Повторы: ${preview.result.counts.same}`)),
      preview.result.counts.conflict > 0 && h("p", { role: "alert", className: "ledger-conflict" },
        `Конфликт идентификаторов: ${preview.result.conflicts.join(", ")}`),
      h("button", {
        type: "button", className: "ledger-record-primary",
        disabled: action.busy || preview.result.counts.conflict > 0 || !preview.result.counts.insert,
        onClick: () => void action.run(async () => {
          await applyImport(account, preview.csv, preview.result.token);
          setPreview(undefined);
          return "Выписка импортирована.";
        }),
      }, "Импортировать выписку")),
    action.busy && h("p", { role: "status" }, "Выполняется запрос…"),
    action.feedback);
}

function invoiceKey({ archive, year, number }: InvoiceKey): InvoiceKey {
  return { archive, year, number };
}

function PaymentMatch({ account, invoices, operations, propose, confirm, accountNonInvoice }:
  Pick<BankReconciliationProps, "invoices" | "operations" | "propose" | "confirm" | "accountNonInvoice"> & { account: string }) {
  const action = useAction();
  const [operationId, setOperationId] = useState("");
  const [explanation, setExplanation] = useState("");
  const [selectedInvoice, setSelectedInvoice] = useState("");
  const [fee, setFee] = useState("0");
  const [proposal, setProposal] = useState<PaymentProposal>();
  const [reason, setReason] = useState<ReconciliationReason | null>(null);
  const incoming = rows(operations).filter(item => item.account === account && BigInt(item.minor) > 0n);
  const operation = incoming.find(item => item.id === operationId);
  const candidates = rows(invoices).filter(item => item.currency === operation?.currency);
  const invoice = candidates.find(item => JSON.stringify(invoiceKey(item)) === selectedInvoice);
  const visibleProposal = operation && invoice ? proposal : undefined;

  // The difference is measured against the balance before applying this operation.
  const feeMinor = BigInt(visibleProposal?.payment.feeMinor ?? "0");
  const remainingMinor = BigInt(visibleProposal?.balance.remainingMinor ?? "0");
  const difference = feeMinor + remainingMinor;
  const matchingReason = remainingMinor > 0n
    ? (feeMinor > 0n ? "partial_payment_with_fee" : "partial_payment")
    : (feeMinor > 0n ? "bank_fee" : null);
  const canConfirm = matchingReason === null || reason === matchingReason;

  function reset() {
    setProposal(undefined);
    setReason(null);
    action.clear();
  }

  return card("Сопоставление операции",
    listState(operations, "Нет операций для сверки."),
    listState(invoices, "Нет счетов для сверки."),
    operations.status === "ready" && operations.rows.length > 0 && !incoming.length &&
      h("p", { className: "ledger-empty" }, "Нет несверенных поступлений по выбранному счёту."),
    h("form", { onSubmit: (event: SyntheticEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!operation || !invoice) return;
      reset();
      void action.run(async () => {
        const feeMinor = minorUnits(fee, 2, 20);
        const result = await propose({ account, id: operation.id }, invoiceKey(invoice), feeMinor);
        setProposal(result);
      });
    } },
      h("fieldset", { disabled: action.busy || !incoming.length },
        h("div", { className: "ledger-record-fields" },
          field("Операция выписки", id => h("select", { id,
            value: operation?.id ?? "", required: true,
            onChange: (event: ChangeEvent<HTMLSelectElement>) => {
              setOperationId(event.currentTarget.value);
              setSelectedInvoice("");
              setExplanation("");
              reset();
            },
          }, h("option", { value: "" }, "Выберите поступление"),
          incoming.map(item => h("option", { value: item.id, key: item.id },
            `${item.date} · ${item.description || item.id} · ${money(item.minor, item.currency)}`)))),
          field("Счёт к оплате", id => h("select", { id,
            value: invoice ? selectedInvoice : "", required: true, disabled: !candidates.length,
            onChange: (event: ChangeEvent<HTMLSelectElement>) => { setSelectedInvoice(event.currentTarget.value); reset(); },
          }, h("option", { value: "" }, "Выберите счёт"),
          candidates.map(item => {
            const key = JSON.stringify(invoiceKey(item));
            return h("option", { value: key, key }, item.label);
          }))),
          field("Комиссия банка", id => h("input", { id,
            value: fee, inputMode: "decimal", required: true, maxLength: 24,
            onChange: event => { setFee(event.currentTarget.value); reset(); },
          }))),
        operation && invoices.status === "ready" && !candidates.length &&
          h("p", { className: "ledger-empty" }, "Нет счетов в валюте поступления."),
        h("button", { type: "submit", disabled: !operation || !invoice }, "Просмотреть связь"))),
    operation && accountNonInvoice && h("form", { onSubmit: (event: SyntheticEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!explanation.trim()) return;
      void action.run(async () => {
        await accountNonInvoice({ account, id: operation.id }, explanation.trim());
        setOperationId("");
        setSelectedInvoice("");
        setProposal(undefined);
        setExplanation("");
        return "Поступление учтено без выставленного счёта.";
      });
    } },
      h("fieldset", { disabled: action.busy },
        field("Причина учёта без счёта", id => h("input", { id, required: true, maxLength: 500, value: explanation,
          onChange: event => { setExplanation(event.currentTarget.value); action.clear(); },
        })),
        h("button", { type: "submit", disabled: !explanation.trim() }, "Учесть без выставленного счёта"))),
    visibleProposal && h("div", { className: "ledger-search-results" },
      h("strong", null, visibleProposal.balance.remainingMinor === "0" ? "Полная оплата" : "Частичная оплата"),
      h(PaymentDisclosure, { proposal: visibleProposal }),
      matchingReason && h("div", { className: "ledger-search-results" },
        h("p", { role: "alert" }, `Расхождение: ${money(difference.toString(), visibleProposal.balance.currency)}`),
        field("Причина расхождения", id => h("select", { id, value: reason ?? "", disabled: action.busy, required: true,
          onChange: (event: ChangeEvent<HTMLSelectElement>) => {
            setReason(event.currentTarget.value === matchingReason ? matchingReason : null);
          },
        },
        h("option", { value: "" }, "Выберите причину"),
        h("option", { value: matchingReason }, reasonLabels[matchingReason])))),
      h("button", { type: "button", className: "ledger-record-primary", disabled: action.busy || !canConfirm,
        onClick: () => {
          if (!canConfirm) return;
          void action.run(async () => {
            const { operation: { account, id }, invoice, payment, token } = visibleProposal;
            await confirm({ account, id }, invoice, payment.feeMinor, token, reason);
            setProposal(undefined);
            setReason(null);
            setOperationId("");
            setSelectedInvoice("");
            setFee("0");
            return "Операция сверена.";
          });
        },
      }, "Подтвердить связь")),
    action.busy && h("p", { role: "status" }, "Выполняется запрос…"),
    action.feedback);
}
