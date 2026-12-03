import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  documentFields, documentType, maxDocumentBytes, type ArchivedDocument,
  type DocumentFilter, type DocumentInput, type DocumentPage,
} from "../../core/documents/model.ts";
import { readBase64 } from "../billing-archive/controls.ts";
import { recordId } from "../work/registry-forms/ids.ts";
import "./documents.css";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { FileField } from "../kit/file-field.tsx";
import { Notice } from "../kit/notice.tsx";

const types: Record<ArchivedDocument["type"], string> = {
  contract: "Договор", registration: "Постановка на учёт", certificate: "Справка",
  letter: "Письмо", reminder: "Напоминание", other: "Другое",
};

export interface DocumentActions {
  list(filter: DocumentFilter): Promise<DocumentPage>;
  add(input: DocumentInput): Promise<void>;
  download(item: ArchivedDocument): Promise<void>;
  close(id: string): Promise<void>;
}

export class DocumentFileError extends Error {}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Операция с документом не выполнена.";
}

const columns = [
  { key: "date", label: "Дата" }, { key: "title", label: "Название" }, { key: "type", label: "Тип" },
  { key: "counterparty", label: "Контрагент" }, { key: "action", label: "Действия", align: "end" as const },
];

/** «Документы»: one table with a type filter; upload opens a form; removed documents only on request. */
export function Documents({ actions }: { actions: DocumentActions }) {
  const [query, setQuery] = useState("");
  const [type, setType] = useState<ArchivedDocument["type"] | "">("");
  const [includeClosed, setIncludeClosed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<DocumentPage>();
  const [listError, setListError] = useState("");
  const [actionError, setActionError] = useState("");
  const [upload, setUpload] = useState(false);
  const uploadButton = useRef<HTMLButtonElement>(null);
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  const listGeneration = useRef(0);

  useEffect(() => {
    const generation = ++listGeneration.current;
    setPage(undefined);
    setListError("");
    void actions.list({ query, includeClosed }).then(
      result => { if (listGeneration.current === generation) setPage(result); },
      error => { if (listGeneration.current === generation) setListError(errorMessage(error)); },
    );
    return () => { listGeneration.current++; };
  }, [actions, query, includeClosed, revision]);

  // documents.list has no type: with a type chosen, the remaining pages are read so no document of it stays unseen.
  const reading = useRef<string>(undefined);
  useEffect(() => {
    const next = page?.next;
    if (!type || !next || reading.current === next) return;
    reading.current = next;
    void more(next);
  }, [type, page?.next]);

  async function more(after: string) {
    const generation = listGeneration.current;
    await run(async () => {
      const result = await actions.list({ query, includeClosed, after });
      if (listGeneration.current === generation) {
        setPage(previous => ({ items: [...(previous?.items ?? []), ...result.items], next: result.next }));
      }
    });
  }

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setActionError("");
    try {
      await operation();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function endUpload() {
    setUpload(false);
    uploadButton.current?.focus();
  }

  // The type filter applies to the documents read; with a type chosen every page is read (above).
  const items = page?.items.filter(item => !type || item.type === type) ?? [];
  const rows: TableRow[] = items.map(item => ({
    id: item.id,
    muted: !!item.closedAt,
    cells: {
      date: formatDay(item.date),
      title: <span className="ledger-document-title"><strong>{item.title}</strong>
        {item.closedAt && <span className="ledger-badge">Убран</span>}
        {item.note && <small>{item.note}</small>}</span>,
      type: types[item.type],
      counterparty: item.counterparty ?? "—",
      action: <span className="ledger-cell-actions">
        <Button rank="quiet" disabled={busy} aria-label={`Открыть документ «${item.title}»`}
          onClick={() => void run(() => actions.download(item))}>Открыть</Button>
        {!item.closedAt && <Button rank="quiet" disabled={busy} aria-expanded={confirm === item.id}
          onClick={() => setConfirm(current => current === item.id ? undefined : item.id)}>Убрать из списка</Button>}
      </span>,
    },
    detail: confirm === item.id ? <div className="ledger-documents-confirm" role="group" aria-label="Подтверждение">
      <p>Убрать документ «{item.title}» из списка?</p>
      <Button disabled={busy} onClick={() => void run(async () => {
        await actions.close(item.id);
        setConfirm(undefined);
        setRevision(value => value + 1);
      })}>Подтвердить</Button>
      <Button rank="quiet" disabled={busy} onClick={() => setConfirm(undefined)}>Отмена</Button>
    </div> : undefined,
  }));

  return <section className="ledger-documents" aria-label="Архив документов">
    <div className="ledger-documents-toolbar">
      <Field label="Поиск документов">{control => <input {...control} type="search" maxLength={2000} value={query}
        onChange={event => setQuery(event.target.value)} />}</Field>
      <Field label="Тип документов">{control => <select {...control} value={type}
        onChange={event => setType(event.target.value as ArchivedDocument["type"] | "")}>
        <option value="">Все типы</option>
        {documentType.options.map(option => <option key={option} value={option}>{types[option]}</option>)}
      </select>}</Field>
      <label className="ledger-documents-closed"><input type="checkbox" checked={includeClosed}
        onChange={event => setIncludeClosed(event.target.checked)} /> Показывать убранные</label>
      <Button ref={uploadButton} rank="primary" aria-expanded={upload} onClick={() => setUpload(true)}>Загрузить документ</Button>
    </div>
    {upload && <UploadForm actions={actions} onCancel={endUpload} onSaved={() => {
      endUpload();
      setRevision(value => value + 1);
    }} />}
    {listError && <Notice tone="error">{listError}</Notice>}
    {actionError && <Notice tone="error">{actionError}</Notice>}
    {!page && !listError && <p role="status">Загрузка документов…</p>}
    {page && !items.length && (type && page.next ? <p role="status">Загрузка документов…</p>
      : <EmptyState>{type ? "Документов этого типа нет." : "Документы не найдены."}</EmptyState>)}
    {rows.length > 0 && <DataTable label="Документы" columns={columns} groups={[{ id: "documents", rows }]} />}
    {page?.next && <div><Button rank="quiet" disabled={busy} onClick={() => void more(page.next!)}>Показать ещё</Button></div>}
  </section>;
}

function UploadForm({ actions, onCancel, onSaved }: { actions: DocumentActions; onCancel(): void; onSaved(): void }) {
  const fileIssue = useId();
  const titleField = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => { titleField.current?.focus(); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const file = data.get("file");
    const title = String(data.get("title") ?? "").trim();
    setError("");
    setFileError("");
    if (!(file instanceof File) || !file.name) return setFileError("Выберите файл.");
    if (!file.size) return setFileError("Файл пуст.");
    if (file.size > maxDocumentBytes) return setFileError("Файл должен быть не больше 5 МиБ.");

    const fields = documentFields.safeParse({
      title, type: data.get("type"), date: data.get("date"),
      counterparty: String(data.get("counterparty") ?? "").trim() || undefined,
      note: String(data.get("note") ?? "").trim() || undefined, name: file.name,
    });
    if (!fields.success) {
      if (fields.error.issues.some(issue => issue.path[0] === "name")) return setFileError("Недопустимое имя файла.");
      return setError("Проверьте название и дату документа.");
    }
    setPending(true);
    try {
      const contentBase64 = await readBase64(file).catch(() => { throw new DocumentFileError("Не удалось прочитать файл."); });
      const taken = new Set<string>();
      let after: string | null = null;
      do {
        const result = await actions.list({ includeClosed: true, ...(after ? { after } : {}) });
        for (const item of result.items) taken.add(item.id);
        after = result.next;
      } while (after);
      await actions.add({ ...fields.data, id: recordId(title, taken), contentBase64 });
      onSaved();
    } catch (failure) {
      if (failure instanceof DocumentFileError) setFileError(failure.message);
      else setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return <form className="ledger-documents-form" aria-label="Загрузка документа" onSubmit={submit}>
    <fieldset disabled={pending}>
      <FieldGrid>
        <Field label="Название" wide>{control => <input {...control} ref={titleField} name="title" required maxLength={500} />}</Field>
        <Field label="Тип">{control => <select {...control} name="type" defaultValue="other">
          {documentType.options.map(option => <option key={option} value={option}>{types[option]}</option>)}
        </select>}</Field>
        <Field label="Дата">{control => <DateField {...control} name="date" min="0001-01-01" max="9999-12-31" required />}</Field>
        <Field label="Контрагент">{control => <input {...control} name="counterparty" maxLength={500} />}</Field>
        <Field label="Заметка" wide>{control => <textarea {...control} name="note" maxLength={2000} rows={3} />}</Field>
        <Field label="Файл" wide hint="PDF, JPEG, PNG, WebP или DOCX. До 5 МиБ.">{control => <FileField {...control}
          name="file" accept=".pdf,.jpeg,.jpg,.png,.webp,.docx" aria-invalid={Boolean(fileError)}
          aria-describedby={[control["aria-describedby"], fileError ? fileIssue : ""].filter(Boolean).join(" ")}
          onChange={() => setFileError("")} />}</Field>
      </FieldGrid>
      {fileError && <p id={fileIssue} className="ledger-field-error" role="alert">{fileError}</p>}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="ledger-documents-actions">
        <Button rank="secondary" type="submit">{pending ? "Сохранение…" : "Сохранить документ"}</Button>
        <Button rank="quiet" onClick={onCancel}>Отмена</Button>
      </div>
    </fieldset>
  </form>;
}
