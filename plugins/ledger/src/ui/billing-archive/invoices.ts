import { createElement as h, useState, type FormEvent } from "react";
import type { z } from "zod";
import { billingSchemas, type BillingKey } from "../../core/billing/contracts.ts";
import { maxOriginalBytes } from "../../core/expenses/contracts.ts";
import { InvoiceDisclosure } from "../disclosure/index.ts";
import { card, field, money } from "../expense-reconciliation/controls.ts";
import { accessStatus, button, grid, readBase64, resourceStatus, useScreenAction, type Access, type Resource } from "./controls.ts";

type Saved = z.infer<(typeof billingSchemas)["billing.version"]["output"]>;
type Document = z.infer<(typeof billingSchemas)["billing.documents"]["output"]>[number];
type VersionKey = z.infer<(typeof billingSchemas)["billing.preparePdf"]["input"]>;
type DocumentKey = z.infer<(typeof billingSchemas)["billing.file"]["input"]>;
type Upload = z.input<(typeof billingSchemas)["billing.attach"]["input"]>;
type Historical = Omit<z.infer<(typeof billingSchemas)["billing.historical"]["output"]>, "contentBase64"> & BillingKey;

export interface OutgoingInvoicesProps {
  access: Access;
  data: Resource<{
    versions: readonly { close: Saved; documents: Resource<readonly Document[]> }[];
    historical: readonly Historical[];
  }>;
  onAttach?: (input: Upload) => Promise<void>;
  onOpenDraft: (input: VersionKey) => Promise<void>;
  onOpenOriginal: (input: DocumentKey) => Promise<void>;
  onOpenHistorical: (input: BillingKey) => Promise<void>;
}

export function OutgoingInvoices({ access, data, ...props }: OutgoingInvoicesProps) {
  if (access !== "allowed") return accessStatus(access);
  if (data.status !== "ready") return resourceStatus(data);
  return h(InvoiceList, { ...data.value, ...props });
}

function InvoiceList({ versions, historical, onAttach, onOpenDraft, onOpenOriginal, onOpenHistorical }:
  Extract<OutgoingInvoicesProps["data"], { status: "ready" }>["value"] & Omit<OutgoingInvoicesProps, "data" | "access">) {
  const action = useScreenAction();
  const [editing, edit] = useState<string>();
  if (action.denied) return accessStatus("denied");
  return h("div", null, grid(
    card("Исходящие счета",
      !versions.length && h("p", null, "Нет закрытых расчётов для исходящих счетов."),
      versions.map(({ close, documents }) => {
        const { contractId, month, version } = close;
        const key = { contractId, month, version };
        return h("article", { key: JSON.stringify(key), className: "ledger-billing-record" },
          h("h3", null, `${month} · версия расчёта ${version}`),
          h("p", null, money(close.calculation.totalEurMinor, "EUR")),
          button("Открыть черновик", () => void action.run(() => onOpenDraft(key)), action.busy),
          documents.status === "ready" ? documents.value.map(document =>
            h("div", { key: document.revision, className: "ledger-billing-record" },
              h(InvoiceDisclosure, { document }),
              button(document.kind === "signed" ? "Открыть подписанный оригинал" : "Открыть выпущенный оригинал",
                () => void action.run(() => onOpenOriginal({ ...key, revision: document.revision })), action.busy)))
            : resourceStatus(documents),
          documents.status === "ready" && !documents.value.length && h("p", null, "Выпущенных оригиналов пока нет."),
          documents.status === "ready" && onAttach && (() => {
            const issued = documents.value.find(item => item.kind === "issued");
            const id = JSON.stringify(key);
            const newest = versions.find(row => row.close.contractId === contractId && row.close.month === month)?.close.version === version;
            if (!issued && !newest) return null;
            return editing === id ? h(InvoiceAttachment, {
              version: key, channel: close.calculation.contract.issuanceChannel, issued, busy: action.busy,
              cancel: () => edit(undefined),
              submit: (makeUpload: () => Promise<Upload>) => void action.run(async () => {
                await onAttach(await makeUpload());
                edit(undefined);
                return issued ? "Подписанный оригинал сохранён." : "Выставленный счёт сохранён.";
              }),
            }) : button(issued ? "Приложить подписанный PDF" : "Выставить счёт ITQ", () => edit(id), action.busy);
          })());
      })),
    card("Архив исходящих счетов",
      !historical.length && h("p", null, "Архивных счетов пока нет."),
      historical.map(({ contractId, month, archive, number, totalEurMinor }) =>
        h("article", { key: JSON.stringify([contractId, month, archive, number]), className: "ledger-billing-record" },
          h("h3", null, `${month} · счёт № ${number}`),
          h("p", null, money(totalEurMinor, "EUR")),
          button("Открыть архивный оригинал",
            () => void action.run(() => onOpenHistorical({ contractId, month })), action.busy)))),
  ), action.feedback);
}

function InvoiceAttachment({ version, channel, issued, busy, cancel, submit }: {
  version: VersionKey; channel: string; issued?: Document; busy: boolean;
  cancel(): void; submit(makeUpload: () => Promise<Upload>): void;
}) {
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    submit(async () => {
      const file = fields.get("file");
      if (!(file instanceof File) || !file.size || file.size > maxOriginalBytes) {
        throw new Error("Выберите непустой PDF размером до 5 МиБ.");
      }
      const parsed = billingSchemas["billing.attach"].input.safeParse({
        ...version, channel, kind: issued ? "signed" : "issued",
        number: issued?.number ?? fields.get("number"), issuedOn: issued?.issuedOn ?? fields.get("issuedOn"),
        reference: issued?.reference ?? fields.get("reference"), name: file.name, contentBase64: await readBase64(file),
      });
      if (!parsed.success) throw new Error("Проверьте реквизиты счёта и имя PDF.");
      return parsed.data;
    });
  }

  return h("form", { className: "ledger-billing-form", onSubmit: save },
    h("fieldset", { disabled: busy },
      h("legend", null, issued ? "Подписанный оригинал" : "Регистрация выставленного счёта"),
      h("p", null, `Канал выпуска по договору — ${channel}`),
      !issued && h("p", null, "Приложите PDF, выданный в канале выпуска по договору."),
      !issued && field("Номер счёта", id => h("input", { id, name: "number", required: true, maxLength: 2000 })),
      !issued && field("Дата выставления", id => h("input", { id, name: "issuedOn", type: "date", required: true })),
      !issued && field("Подтверждение выпуска", id => h("input", { id, name: "reference", required: true, maxLength: 2000 })),
      field("Оригинал счёта PDF", id => h("input", { id, name: "file", type: "file", accept: "application/pdf,.pdf", required: true })),
      h("button", { type: "submit" }, issued ? "Сохранить подписанный оригинал" : "Сохранить выставленный счёт"),
      button("Отменить", cancel, busy)));
}
