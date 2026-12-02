import { createElement as h } from "react";
import type { FormEvent } from "react";
import { archiveInput, contentBase64, type ArchiveInput, type ArchiveRecord } from "../../core/tax-archive/model.ts";
import { card, field, money } from "../expense-reconciliation/controls.ts";
import { accessStatus, button, details, grid, readBase64, resourceStatus, useScreenAction, type Access, type Resource } from "./controls.ts";
import { ArchiveForm } from "./archive-form.ts";
import { FileField } from "../kit/file-field.tsx";

type Period = Extract<ArchiveRecord, { kind: "period" }>;

export interface TaxArchiveProps {
  access: Access;
  data: Resource<{ period: Period; records: readonly ArchiveRecord[] } | null>;
  newRecordId: () => string;
  /** Обновляет записи периода после сохранения. */
  onArchive: (input: ArchiveInput) => Promise<ArchiveRecord>;
  onOpenPackage?: (id: string) => Promise<void>;
  onOpenFile: (id: string) => Promise<void>;
}

export function TaxArchive({ access, data, ...props }: TaxArchiveProps) {
  if (access !== "allowed") return accessStatus(access);
  if (data.status !== "ready") return resourceStatus(data);
  if (data.value === null) return card("Архив AEAT", h("p", null, "Выберите налоговый период."));
  return h(PeriodArchive, { key: data.value.period.id, ...data.value, ...props });
}

function PeriodArchive({ period, records, newRecordId, onArchive, onOpenFile, onOpenPackage }: {
  period: Period;
  records: readonly ArchiveRecord[];
} & Omit<TaxArchiveProps, "data" | "access">) {
  const action = useScreenAction();
  if (action.denied) return accessStatus("denied");
  const scoped = records.filter(record => "periodId" in record && record.periodId === period.id);
  const documents = scoped.filter(record => record.kind === "document");
  const packages = scoped.filter(record => record.kind === "package");
  const declarations = scoped.filter(record => record.kind === "declaration");
  const subject = (id: string) => declarations.find(item => item.id === id)?.model ?? id;
  function save(form: HTMLFormElement, makeInput: () => ArchiveInput | Promise<ArchiveInput>, onSaved?: () => void) {
    void action.run(async () => {
      await onArchive(await makeInput());
      form.reset();
      onSaved?.();
      return "Запись сохранена";
    });
  }
  return grid(
    card(`Архив AEAT · ${period.year} / ${period.code}`,
      !scoped.length && h("p", null, "В архиве пока нет записей за этот период."),
      scoped.map(record => {
        switch (record.kind) {
          case "declaration": return entry(record.id, `Декларация Modelo ${record.model}`, record.documentId, [
            ["Версия формы", record.formVersion],
            ["Год подачи", record.filingYear],
            ["Срок подачи", record.filingDueOn ?? "Не указан"],
            ["Срок domiciliación", record.directDebitDueOn ?? "Не указан"],
            ["Источник сроков", record.deadlineSource ?? "Не указан"],
          ]);
          case "package": return entry(record.id, `Пакет Modelo ${subject(record.declarationId)} · версия ${record.version}`, record.id, [
            ["Файл", record.name], ["Экспортирован", record.exportedAt], ["SHA-256", record.sha256],
          ]);
          case "submission": {
            const linked = packages.find(item => item.id === record.packageId && item.declarationId === record.declarationId);
            return entry(record.id, "Квитанция о подаче", record.documentId, [
              ["Номер подтверждения", record.reference], ["Подача", `${record.submittedAt} · ${record.channel}`],
              ["Декларация", subject(record.declarationId)],
              ["Версия пакета", linked ? `${linked.version} · ${linked.name}` : record.packageId ?? "Локальный пакет не указан"],
            ]);
          }
          case "payment": return entry(record.id, "Квитанция об оплате", record.documentId, [
            ["Декларация", subject(record.declarationId)], ["Дата оплаты", record.paidOn],
            ["Сумма", money(record.minor, "EUR")], ["Номер подтверждения", record.reference],
          ]);
          case "request": return entry(record.id, "Запрос налоговой", record.documentId, [
            ["Номер запроса", record.reference], ["Получен", record.receivedOn], ["Срок ответа", record.dueOn ?? "Не указан"],
          ]);
          case "answer": return entry(record.id, "Ответ на запрос", record.documentId, [
            ["Отправлен", record.sentOn], ["Номер подтверждения", record.reference], ["Запрос", record.requestId],
          ]);
          case "document": return entry(record.id, record.name, record.id, [["Дата документа", record.issuedOn ?? "Не указана"]]);
          case "period": return null;
        }
      })),
    card("Добавить в архив AEAT",
      h("form", { className: "ledger-billing-form ledger-billing-upload", onSubmit: addDocument },
        h("fieldset", { disabled: action.busy },
          field("Файл AEAT", id => h(FileField, { id, name: "file", required: true })),
          h("button", { type: "submit" }, "Добавить файл"))),
      h(ArchiveForm, {
        periodId: period.id, documents, declarations, packages, busy: action.busy, newRecordId,
        onSave: (event, input, onSaved) => save(event.currentTarget, () => input, onSaved),
      }),
      action.feedback),
  );

  function addDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("file");
    if (!(file instanceof File)) return;
    save(form, async () => {
      const encodedLength = 4 * Math.ceil(file.size / 3);
      if (encodedLength < 4 || encodedLength > (contentBase64.maxLength ?? 0)) {
        throw new Error("Выберите непустой файл допустимого размера.");
      }
      const result = archiveInput.safeParse({
        kind: "document", id: newRecordId(), periodId: period.id, name: file.name,
        contentType: file.type || "application/octet-stream", issuedOn: null, contentBase64: await readBase64(file),
      });
      if (!result.success) throw new Error("Проверьте имя и формат файла AEAT.");
      return result.data;
    });
  }

  function entry(id: string, title: string, fileId: string, items: Parameters<typeof details>[0]) {
    return h("article", { key: id, className: "ledger-billing-record" },
      h("h3", null, title), details(items),
      button("Открыть файл", () => void action.run(() => onOpenFile(fileId)), action.busy),
      onOpenPackage && packages.some(item => item.id === id) &&
        button("Скачать данные подачи", () => void action.run(() => onOpenPackage(id)), action.busy));
  }
}
