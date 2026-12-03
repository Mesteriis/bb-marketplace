import { useEffect, useRef, useState } from "react";
import { Button } from "../../kit/button.tsx";
import {
  employmentDocument, employmentPage, employmentUpload, originalResponse,
  type EmploymentDocument,
} from "../../../core/registry/model.ts";
import { Card, describeIssue, Empty, Feedback, Form, Row, useMutation, value } from "../primitives.tsx";
import { FileField } from "../../kit/file-field.tsx";

export type EmploymentMethod = "registry.employment.upload" | "registry.employment.list" | "registry.employment.file";
export type EmploymentDocumentsProps = {
  clientId: string;
  contracts: readonly { id: string; reference: string }[];
  call(method: EmploymentMethod, input: object, signal: AbortSignal): Promise<unknown>;
};

const types = { payslip: "Расчётный листок", taxCertificate: "Справка 2‑НДФЛ" } as const;
const months = Array.from({ length: 12 }, (_, index) =>
  new Intl.DateTimeFormat("ru", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2000, index, 1))));

function TypeOptions() {
  return Object.entries(types).map(([id, label]) => <option key={id} value={id}>{label}</option>);
}

function encodeFile(file: File): Promise<string> {
  if (!file.size || file.size > 3 * 1024 * 1024) throw new Error("Выберите непустой файл размером до 3 МиБ.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Не удалось прочитать файл."));
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.readAsDataURL(file);
  });
}

function downloadOriginal(name: string, contentBase64: string) {
  const blob = new Blob([Uint8Array.from(atob(contentBase64), char => char.charCodeAt(0))],
    { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Filter = { type?: EmploymentDocument["type"]; year?: number };
type Listing = { items: EmploymentDocument[]; next: number | null };
type ListState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; page: Listing };

function ClientDocuments({ clientId, contracts, call }: EmploymentDocumentsProps) {
  const [filter, setFilter] = useState<Filter>({});
  const [after, setAfter] = useState<number>();
  const [revision, revise] = useState(0);
  const [type, setType] = useState<EmploymentDocument["type"]>("payslip");
  const [list, setList] = useState<ListState>({ status: "loading" });
  const lifetime = useRef<AbortController | null>(null);
  const upload = useMutation(() => { setType("payslip"); setAfter(undefined); revise(count => count + 1); });
  const download = useMutation();

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [call]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setList({ status: "loading" });
    async function load() {
      try {
        const { type, year } = filter;
        const input = {
          clientId,
          ...(type === undefined ? {} : { type }),
          ...(year === undefined ? {} : { year }),
          ...(after === undefined ? {} : { after }),
        };
        const page = employmentPage.parse(await call("registry.employment.list", input, signal));
        if (!signal.aborted) setList({ status: "ready", page });
      } catch (issue) {
        if (!signal.aborted) setList({ status: "error", message: describeIssue(issue) });
      }
    }
    void load();
    return () => controller.abort();
  }, [call, clientId, filter, after, revision]);

  async function submit(data: FormData) {
    return upload.run(async () => {
      const file = data.get("file");
      if (!(file instanceof File)) throw new Error("Выберите оригинал документа.");
      const signal = lifetime.current?.signal;
      if (!signal) throw new Error("Сеанс документов недоступен.");
      signal.throwIfAborted();
      const contentBase64 = await encodeFile(file);
      signal.throwIfAborted();
      const result = employmentUpload.safeParse({
        clientId, contractId: value(data, "contract"), id: crypto.randomUUID(), type, year: Number(value(data, "year")),
        ...(type === "payslip" ? { month: Number(value(data, "month")) } : {}),
        name: file.name, contentType: file.type || "application/octet-stream", contentBase64,
      });
      if (!result.success) throw new Error("Проверьте договор, период и имя файла.");
      employmentDocument.parse(await call("registry.employment.upload", result.data, signal));
      signal.throwIfAborted();
    }, "Документ загружен.");
  }

  async function getFile(record: EmploymentDocument) {
    const signal = lifetime.current?.signal;
    if (!signal) throw new Error("Сеанс документов недоступен.");
    signal.throwIfAborted();
    const { contentBase64 } = originalResponse.parse(await call("registry.employment.file",
      { clientId, contractId: record.contractId, id: record.id }, signal));
    signal.throwIfAborted();
    downloadOriginal(record.name, contentBase64);
  }

  return <Card title="Документы по трудовому договору">
    {contracts.length > 0 ? <details className="lw-details">
      <summary>Добавить документ</summary>
      <Form label="Загрузить" pending={upload.pending} submit={submit}>
        <label>Трудовой договор<select name="contract" defaultValue="" required>
          <option value="">Выберите договор</option>
          {contracts.map(contract => <option key={contract.id} value={contract.id}>{contract.reference}</option>)}
        </select></label>
        <label>Вид документа<select value={type} onChange={event => setType(event.target.value as typeof type)}>
          <TypeOptions />
        </select></label>
        <label>Год документа<input name="year" type="number" min="1" max="9999" required /></label>
        {type === "payslip" && <label>Месяц документа<select name="month" defaultValue="" required>
          <option value="">Выберите месяц</option>
          {months.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}
        </select></label>}
        <FileField label="Оригинал документа" name="file" required />
      </Form>
    </details> : <Empty>Для клиента нет договоров в трудовом контуре.</Empty>}
    <Feedback mutation={upload} />
    <div className="lw-fields">
      <label>Вид для фильтра<select value={filter.type ?? ""} onChange={event => {
        setAfter(undefined);
        setFilter({ ...filter, type: (event.target.value || undefined) as Filter["type"] });
      }}>
        <option value="">Все виды</option>
        <TypeOptions />
      </select></label>
      <label>Год для фильтра<input type="number" min="1" max="9999" value={filter.year ?? ""} onChange={event => {
        const { value, validity } = event.target;
        if (!validity.valid) return;
        setAfter(undefined);
        setFilter({ ...filter, year: value ? Number(value) : undefined });
      }} /></label>
    </div>
    {list.status === "loading" && <p role="status">Загрузка документов…</p>}
    {list.status === "error" && <>
      <p className="lw-notice" role="alert">{list.message}</p>
      <Button onClick={() => revise(count => count + 1)}>Повторить загрузку списка</Button>
    </>}
    {list.status === "ready" && <>
      {!list.page.items.length && <Empty>{filter.type || filter.year
        ? "По выбранным фильтрам документов нет." : "Документов пока нет."}</Empty>}
      {list.page.items.map(record => <Row key={record.id} title={<span style={{ overflowWrap: "anywhere" }}>{record.name}</span>} detail={[
        types[record.type], record.month === undefined ? record.year : `${months[record.month - 1]} ${record.year}`,
        contracts.find(contract => contract.id === record.contractId)?.reference ?? record.contractId,
      ].join(" · ")}>
        <Button rank="quiet" disabled={download.pending} aria-label={`Скачать ${record.name}`}
          onClick={() => void download.run(() => getFile(record), "Файл получен.")}>Скачать</Button>
      </Row>)}
      {after !== undefined && <Button rank="quiet" onClick={() => setAfter(undefined)}>К началу списка</Button>}
      {list.page.next !== null && <Button rank="quiet" onClick={() => setAfter(list.page.next ?? undefined)}>Следующая страница</Button>}
    </>}
    <Feedback mutation={download} />
  </Card>;
}

export function EmploymentDocuments(props: EmploymentDocumentsProps) {
  return <ClientDocuments key={props.clientId} {...props} />;
}
