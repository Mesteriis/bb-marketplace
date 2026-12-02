import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  documentFields, documentType, maxDocumentBytes, type ArchivedDocument,
  type DocumentFilter, type DocumentInput, type DocumentPage,
} from "../../core/documents/model.ts";
import { readBase64 } from "../billing-archive/controls.ts";
import { recordId } from "../work/registry-forms/ids.ts";
import "./documents.css";
import { DateField } from "../kit/date-field.tsx";
import { FileField } from "../kit/file-field.tsx";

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

export function Documents({ actions }: { actions: DocumentActions }) {
  const [query, setQuery] = useState("");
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

  return <section className="ledger-records ledger-documents" aria-label="Архив документов">
    <div className="ledger-record-card">
      <div className="ledger-documents-toolbar">
        <label className="ledger-record-field">Поиск документов
          <input type="search" maxLength={2000} value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <label><input type="checkbox" checked={includeClosed} onChange={event => setIncludeClosed(event.target.checked)} /> Показывать убранные</label>
        <button ref={uploadButton} type="button" className="ledger-record-primary" aria-expanded={upload}
          onClick={() => setUpload(true)}>Загрузить документ</button>
      </div>
      {upload && <UploadForm actions={actions} onCancel={endUpload} onSaved={() => {
        endUpload();
        setRevision(value => value + 1);
      }} />}
      {listError && <p role="alert">{listError}</p>}
      {actionError && <p role="alert">{actionError}</p>}
      {!page && !listError && <p role="status">Загрузка документов…</p>}
      {page?.items.length === 0 && <p role="status">Документы не найдены.</p>}
      {page && page.items.length > 0 && <ul className="ledger-documents-list">
        {page.items.map(item => <li className="ledger-record-row" key={item.id}>
          <div>
            <strong>{item.title}</strong>
            <small>{[types[item.type], item.date, item.counterparty, item.closedAt ? "Убран" : undefined].filter(Boolean).join(" · ")}</small>
            {item.note && <p>{item.note}</p>}
          </div>
          {confirm === item.id ? <div className="ledger-documents-actions" role="group" aria-label="Подтверждение">
            <p>Убрать документ «{item.title}» из списка?</p>
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              await actions.close(item.id);
              setConfirm(undefined);
              setRevision(value => value + 1);
            })}>Подтвердить</button>
            <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>Отмена</button>
          </div> : <div className="ledger-documents-actions">
            <button type="button" disabled={busy} onClick={() => void run(() => actions.download(item))}>Скачать</button>
            {!item.closedAt && <button type="button" disabled={busy} onClick={() => setConfirm(item.id)}>Убрать из списка</button>}
          </div>}
        </li>)}
      </ul>}
      {page?.next && <button type="button" disabled={busy} onClick={() => void more(page.next!)}>Показать ещё</button>}
    </div>
  </section>;
}

function UploadForm({ actions, onCancel, onSaved }: { actions: DocumentActions; onCancel(): void; onSaved(): void }) {
  const typeId = useId();
  const fileHelp = useId();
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

  return <form aria-label="Загрузка документа" onSubmit={submit}>
    <fieldset disabled={pending}>
      <div className="ledger-record-fields">
        <label className="ledger-record-field">Название <input ref={titleField} name="title" required maxLength={500} /></label>
        <div className="ledger-record-field">
          <label htmlFor={typeId}>Тип</label>
          <select id={typeId} name="type" defaultValue="other">
            {documentType.options.map(type => <option key={type} value={type}>{types[type]}</option>)}
          </select>
        </div>
        <label className="ledger-record-field">Дата <DateField name="date" min="0001-01-01" max="9999-12-31" required /></label>
        <label className="ledger-record-field">Контрагент <input name="counterparty" maxLength={500} /></label>
      </div>
      <label className="ledger-record-field">Заметка <textarea name="note" maxLength={2000} rows={3} /></label>
      <FileField label="Файл" name="file" accept=".pdf,.jpeg,.jpg,.png,.webp,.docx"
        aria-invalid={Boolean(fileError)} aria-describedby={fileError ? `${fileHelp} ${fileIssue}` : fileHelp}
        onChange={() => setFileError("")} />
      <small id={fileHelp}>PDF, JPEG, PNG, WebP или DOCX. До 5 МиБ.</small>
      {fileError && <p id={fileIssue} role="alert">{fileError}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="ledger-documents-actions">
        <button type="submit" className="ledger-record-primary">{pending ? "Сохранение…" : "Сохранить документ"}</button>
        <button type="button" onClick={onCancel}>Отмена</button>
      </div>
    </fieldset>
  </form>;
}
