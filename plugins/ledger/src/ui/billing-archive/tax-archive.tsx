import { useState, type FormEvent, type ReactNode } from "react";
import { archiveInput, closingModels, contentBase64, type ArchiveInput, type ArchiveRecord, type DeclarationPreview } from "../../core/tax-archive/model.ts";
import { Button } from "../kit/button.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { Notice } from "../kit/notice.tsx";
import { RowList } from "../kit/row-list.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { FileField } from "../kit/file-field.tsx";
import { amount } from "../kit/money.ts";
import { ArchiveForm } from "./archive-form.ts";
import { accessStatus, readBase64, resourceStatus, useScreenAction, type Access, type Resource } from "./controls.ts";

type Period = Extract<ArchiveRecord, { kind: "period" }>;

export interface TaxArchiveProps {
  access: Access;
  data: Resource<{ period: Period; records: readonly ArchiveRecord[] } | null>;
  newRecordId: () => string;
  /** Обновляет записи периода после сохранения. */
  onArchive: (input: ArchiveInput) => Promise<ArchiveRecord>;
  onOpenPackage?: (id: string) => Promise<void>;
  onOpenFile: (id: string) => Promise<void>;
  /** K3d-6b: a declaration of 130, 303, 349 or 100 — its preview first, then the load with the preview's token. */
  onPreviewDeclaration?: (input: Extract<ArchiveInput, { kind: "declaration" }>) => Promise<DeclarationPreview>;
  onArchiveDeclaration?: (input: Extract<ArchiveInput, { kind: "declaration" }>, confirmation: string) => Promise<ArchiveRecord>;
}

export function TaxArchive({ access, data, ...props }: TaxArchiveProps) {
  if (access !== "allowed") return accessStatus(access);
  if (data.status !== "ready") return resourceStatus(data);
  if (data.value === null) return <EmptyState>Выберите налоговый период.</EmptyState>;
  return <PeriodArchive key={data.value.period.id} {...data.value} {...props} />;
}

const day = (value: string | null | undefined) => value ? value.slice(0, 10).split("-").reverse().join(".") : "—";

/** One period of the AEAT archive: its records as a table, a file or a record added behind a button. */
function PeriodArchive({ period, records, newRecordId, onArchive, onOpenFile, onOpenPackage, onPreviewDeclaration, onArchiveDeclaration }: {
  period: Period;
  records: readonly ArchiveRecord[];
} & Omit<TaxArchiveProps, "data" | "access">) {
  const action = useScreenAction();
  const [adding, setAdding] = useState<"file" | "record">();
  type Pending = { input: Extract<ArchiveInput, { kind: "declaration" }>; preview: DeclarationPreview; form: HTMLFormElement; onSaved?: () => void };
  const [pending, setPending] = useState<Pending | null>(null);
  if (action.denied) return accessStatus("denied");
  const scoped = records.filter(record => "periodId" in record && record.periodId === period.id);
  const documents = scoped.filter(record => record.kind === "document");
  const packages = scoped.filter(record => record.kind === "package");
  const declarations = scoped.filter(record => record.kind === "declaration");
  const subject = (id: string) => declarations.find(item => item.id === id)?.model ?? id;
  function save(form: HTMLFormElement, makeInput: () => ArchiveInput | Promise<ArchiveInput>, onSaved?: () => void) {
    void action.run(async () => {
      const input = await makeInput();
      // K3d-6b: a declaration that closes a period is shown first — what it fixes, what close it takes off, the findings.
      if (input.kind === "declaration" && closingModels.has(input.model) && onPreviewDeclaration && onArchiveDeclaration) {
        setPending({ input, preview: await onPreviewDeclaration(input), form, onSaved });
        return "Посмотрите, что зафиксирует декларация";
      }
      await onArchive(input);
      form.reset();
      onSaved?.();
      setAdding(undefined);
      return "Запись сохранена";
    });
  }

  function row(record: ArchiveRecord): { title: string; date: string; facts: string; file: string } | null {
    switch (record.kind) {
      case "declaration": return { title: `Декларация Modelo ${record.model}`, date: day(record.filingDueOn), file: record.documentId,
        facts: [`версия формы ${record.formVersion}`, `год подачи ${record.filingYear}`,
          `domiciliación ${day(record.directDebitDueOn)}`, record.deadlineSource ? `источник: ${record.deadlineSource}` : ""].filter(Boolean).join(" · ") };
      case "package": return { title: `Пакет Modelo ${subject(record.declarationId)} · версия ${record.version}`, date: day(record.exportedAt),
        file: record.id, facts: `${record.name} · SHA-256 ${record.sha256.slice(0, 12)}…` };
      case "submission": {
        const linked = packages.find(item => item.id === record.packageId && item.declarationId === record.declarationId);
        return { title: "Квитанция о подаче", date: day(record.submittedAt), file: record.documentId,
          facts: [`№ ${record.reference}`, record.channel, `Modelo ${subject(record.declarationId)}`,
            linked ? `пакет версии ${linked.version}` : record.packageId ?? "без локального пакета"].join(" · ") };
      }
      case "payment": return { title: "Квитанция об оплате", date: day(record.paidOn), file: record.documentId,
        facts: `${amount(record.minor, "EUR")} · № ${record.reference} · Modelo ${subject(record.declarationId)}` };
      case "request": return { title: "Запрос налоговой", date: day(record.receivedOn), file: record.documentId,
        facts: `№ ${record.reference} · срок ответа ${day(record.dueOn)}` };
      case "answer": return { title: "Ответ на запрос", date: day(record.sentOn), file: record.documentId,
        facts: `№ ${record.reference} · запрос ${record.requestId}` };
      case "document": return { title: record.name, date: day(record.issuedOn), file: record.id, facts: "Документ" };
      case "period": return null;
    }
    return null;
  }

  const tableRows = scoped.flatMap(record => {
    const value = row(record);
    if (!value) return [];
    const actions: ReactNode = <span className="ledger-cell-actions">
      <Button rank="quiet" disabled={action.busy} aria-label={`Открыть файл: ${value.title}`}
        onClick={() => void action.run(() => onOpenFile(value.file))}>Открыть файл</Button>
      {onOpenPackage && record.kind === "package" && <Button rank="quiet" disabled={action.busy}
        onClick={() => void action.run(() => onOpenPackage(record.id))}>Скачать данные подачи</Button>}
    </span>;
    return [{ id: record.id, cells: { title: value.title, date: value.date, facts: value.facts, action: actions } }];
  });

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

  const load = (own: Pending) => {
    setPending(null);
    void action.run(async () => {
      await onArchiveDeclaration!(own.input, own.preview.token);
      own.form.reset();
      own.onSaved?.();
      setAdding(undefined);
      return "Декларация загружена";
    });
  };

  return <section className="ledger-tax-archive" aria-label={`Архив AEAT · ${period.year} / ${period.code}`}>
    {pending && <ConfirmDialog title={pending.preview.title} confirm="Загрузить декларацию" busy={action.busy}
      onCancel={() => setPending(null)} onConfirm={() => load(pending)}>
      <div className="ledger-tax-archive-preview" role="region" aria-label={pending.preview.title} tabIndex={0} data-dialog-scroll>
        <p>Декларация закрывает период: состав фиксируется на сегодня — сверьте его с поданной формой.</p>
        {pending.preview.fixed.length > 0 && <RowList label="Будет зафиксировано" items={pending.preview.fixed.map((row, index) => ({ id: String(index), title: row }))} />}
        {pending.preview.superseded && <Notice tone="info">{pending.preview.superseded}</Notice>}
        {pending.preview.findings.length > 0 && <Notice tone="warning" label={`Находки: ${pending.preview.findings.length}`}>
          <ul>{pending.preview.findings.map((row, index) => <li key={index}>{row}</li>)}</ul>
        </Notice>}
      </div>
    </ConfirmDialog>}
    <div className="ledger-tax-archive-head">
      <h2>Архив AEAT · {period.year} / {period.code}</h2>
      <span className="ledger-cell-actions">
        <Button rank="secondary" aria-expanded={adding === "file"} onClick={() => setAdding(current => current === "file" ? undefined : "file")}>Добавить файл</Button>
        <Button rank="secondary" aria-expanded={adding === "record"} onClick={() => setAdding(current => current === "record" ? undefined : "record")}>Новая запись</Button>
      </span>
    </div>
    {adding === "file" && <form className="ledger-tax-archive-form" aria-label="Новый файл AEAT" onSubmit={addDocument}>
      <fieldset disabled={action.busy}>
        <FieldGrid>
          <Field label="Файл AEAT" wide>{control => <FileField {...control} name="file" required />}</Field>
        </FieldGrid>
        <div><Button rank="secondary" type="submit">Сохранить файл</Button></div>
      </fieldset>
    </form>}
    {adding === "record" && <ArchiveForm periodId={period.id} documents={documents} declarations={declarations} packages={packages}
      busy={action.busy} newRecordId={newRecordId} onSave={(event, input, onSaved) => save(event.currentTarget, () => input, onSaved)} />}
    {tableRows.length ? <DataTable label="Записи периода" columns={[
      { key: "title", label: "Запись" }, { key: "date", label: "Дата" }, { key: "facts", label: "Подробности" },
      { key: "action", label: "Действия", align: "end" },
    ]} groups={[{ id: "records", rows: tableRows }]} /> : <EmptyState>В архиве пока нет записей за этот период.</EmptyState>}
    {action.feedback}
  </section>;
}
