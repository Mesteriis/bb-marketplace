import { useState } from "react";
import { Button } from "../kit/button.tsx";
import { rateAt, recordInput, validateRatePeriod, type RegistryRecord } from "../../core/registry/model.ts";
import { currencyPlaces } from "../../core/money.ts";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { formatDay } from "../kit/dates.ts";
import { Field } from "../kit/field.tsx";
import { Disclosure } from "../disclosure/index.ts";
import { amount } from "../kit/money.ts";
import { Card, Empty, Feedback, Form, useMutation, useRequestId, value } from "./primitives.tsx";
import { ContractForm } from "./registry-forms/index.tsx";
import type { WorkScreensProps } from "./types.ts";
import { DateField } from "../kit/date-field.tsx";
import { FileField } from "../kit/file-field.tsx";
import { useContext } from "react";
import { ContractSeries } from "./contract-series.tsx";
import { WorkSelection } from "./index.tsx";
import { Tabs } from "../kit/tabs.tsx";
import { ContractReview } from "../contract-review/index.tsx";

type RecordOf<K extends RegistryRecord["kind"]> = Extract<RegistryRecord, { kind: K }>;

function formatRate(rate: RecordOf<"rate">) {
  return `${amount(rate.minor, rate.currency, currencyPlaces(rate.currency))}/ч`;
}

async function encodeFile(file: File) {
  if (!file.size || file.size > 3 * 1024 * 1024) throw new Error("Выберите непустой файл размером до 3 МиБ.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function RateLookup({ contractId, projectId, projects, lookup }: {
  contractId: string; projectId?: string; projects: readonly RecordOf<"project">[];
  lookup: NonNullable<WorkScreensProps["registry"]["operations"]["rateOn"]>;
}) {
  const mutation = useMutation();
  const [result, setResult] = useState<{ on: string; project: string; rate: RecordOf<"rate"> | null }>();
  const choices = projects.filter(project => !projectId || project.id === projectId);
  return <Disclosure label="Проверить ставку на дату">
    <Form rank="secondary" label="Найти ставку" pending={mutation.pending} submit={data => mutation.run(async () => {
      const query = rateAt.parse({ contractId, projectId: value(data, "rateProject"), on: value(data, "rateDate") });
      const project = choices.find(row => row.id === query.projectId);
      if (!project) throw new Error("Выберите проект договора.");
      setResult(undefined);
      setResult({ on: query.on, project: project.name, rate: await lookup(query) });
    }, "Проверка ставки завершена.")}>
      <Field label="Проект для проверки ставки">{control => <select {...control} name="rateProject" required defaultValue={projectId ?? ""}>
        <option value="">Выберите проект</option>
        {choices.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select>}</Field>
      <Field label="Дата проверки ставки">{control => <DateField {...control} name="rateDate" required />}</Field>
    </Form>
    {result && <p role="status">{result.project} · {formatDay(result.on)} · {result.rate ? formatRate(result.rate) : "Ставка не найдена"}</p>}
    <Feedback mutation={mutation} />
  </Disclosure>;
}

function conversionText(contract: RecordOf<"contract">) {
  const rule = contract.conversion;
  if (!rule || rule.kind === "none") return { rule: "Без пересчёта", source: "—" };
  return { rule: `Курс ЦБ РФ с надбавкой ${rule.surcharge} ₽ за евро`, source: rule.source };
}

type Opened = { what: "version" | "rate" | "file" | "close"; id?: string };

function ContractDetails({ contract, registry, projects, projectId }: {
  contract: RecordOf<"contract">;
  registry: WorkScreensProps["registry"];
  projects: readonly RecordOf<"project">[];
  projectId?: string;
}) {
  const versions = registry.records.filter(item => item.kind === "contractVersion").filter(item => item.contractId === contract.id)
    .sort((a, b) => b.version - a.version);
  const rates = registry.records.filter(item => item.kind === "rate").filter(item => item.contractId === contract.id &&
    (!projectId || item.projectId === projectId)).sort((a, b) => (b.startsOn ?? "").localeCompare(a.startsOn ?? ""));
  const files = registry.records.filter(item => item.kind === "signedFile");
  const mutation = useMutation();
  const request = useRequestId();
  const [editing, setEditing] = useState(false);
  const [opened, setOpened] = useState<Opened>();
  const { operations, canEdit, canAccessSignedFiles } = registry;
  const workspace = useContext(WorkSelection);
  const seriesPort = workspace?.invoiceSeries;
  const reviewPort = workspace?.contractReview;
  const [tab, setTab] = useState(workspace?.reviewTab && workspace.contractId === contract.id ? "review" : "contract");
  const toggle = (next: Opened) => setOpened(current => current?.what === next.what && current.id === next.id ? undefined : next);
  const isOpen = (what: Opened["what"], id?: string) => opened?.what === what && opened.id === id;

  async function add(fields: object, success: string) {
    const saved = await mutation.run(async () => {
      const result = recordInput.safeParse({ ...fields, id: request.identify(fields) });
      if (!result.success) throw new Error("Проверьте значения полей.");
      if (result.data.kind === "rate") validateRatePeriod(result.data);
      await operations.add(result.data);
    }, success);
    if (saved) request.clear();
    return saved;
  }

  async function download(file: RecordOf<"signedFile">) {
    const { contentBase64 } = await operations.file({ id: file.id });
    const blob = new Blob([Uint8Array.from(atob(contentBase64), char => char.charCodeAt(0))],
      { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const edit = canEdit && operations.update;
  const conversion = conversionText(contract);
  const projectName = (id: string) => projects.find(project => project.id === id)?.name ?? id;
  const versionRows: TableRow[] = versions.map(version => {
    const signed = files.filter(file => file.versionId === version.id);
    return {
      id: version.id,
      cells: {
        number: `Версия ${version.version}`, startsOn: formatDay(version.startsOn), source: version.source,
        file: !canAccessSignedFiles ? "—" : signed.length ? <span className="ledger-cell-actions">{signed.map(file =>
          <Button key={file.id} rank="quiet" disabled={mutation.pending} aria-label={`Открыть ${file.name}`}
            onClick={() => void mutation.run(() => download(file), "Файл получен.")}>Открыть</Button>)}</span> : "—",
        action: canEdit && canAccessSignedFiles ? <Button rank="quiet" aria-expanded={isOpen("file", version.id)}
          onClick={() => toggle({ what: "file", id: version.id })}>Приложить подписанный файл</Button> : null,
      },
      detail: canEdit && canAccessSignedFiles && isOpen("file", version.id) ? <Form rank="secondary" label="Загрузить файл" pending={mutation.pending} submit={data => mutation.run(async () => {
        const file = data.get("file");
        if (!(file instanceof File)) throw new Error("Выберите подписанный файл.");
        const fields = {
          kind: "signedFile", versionId: version.id, name: file.name,
          signedOn: value(data, "signedOn"), contentType: file.type || "application/octet-stream",
          contentBase64: await encodeFile(file),
        };
        const result = recordInput.safeParse({ ...fields, id: request.identify(fields) });
        if (!result.success) throw new Error("Проверьте дату подписания, имя и тип файла.");
        await operations.add(result.data);
        request.clear();
        setOpened(undefined);
      }, "Подписанный файл добавлен.")}>
        <Field label="Подписанный файл" wide>{control => <FileField {...control} name="file" required />}</Field>
        <Field label="Дата подписания">{control => <DateField {...control} name="signedOn" required />}</Field>
      </Form> : undefined,
    };
  });
  const rateRows: TableRow[] = rates.map(rate => ({
    id: rate.id,
    cells: {
      project: projectName(rate.projectId), rate: formatRate(rate),
      startsOn: rate.startsOn ? formatDay(rate.startsOn) : "Неизвестно",
      endsBefore: rate.endsBefore ? formatDay(rate.endsBefore) : "—", source: rate.source,
      action: canEdit && rate.startsOn && !rate.endsBefore ? <Button rank="quiet" aria-expanded={isOpen("close", rate.id)}
        onClick={() => toggle({ what: "close", id: rate.id })}>Закрыть ставку</Button> : null,
    },
    detail: canEdit && isOpen("close", rate.id) && rate.startsOn ? <Form rank="secondary" label="Сохранить окончание" pending={mutation.pending} submit={data =>
      mutation.run(async () => {
        await operations.closeRate({ id: rate.id, endsBefore: value(data, "endsBefore") });
        setOpened(undefined);
      }, "Период ставки закрыт.")}>
      <Field label="Действует до (исключая)">{control => <DateField {...control} name="endsBefore" min={rate.startsOn!} required />}</Field>
    </Form> : undefined,
  }));

  // The wide dashboard, W3b: the contract's terms and its records (versions, rates) stand side by side on a wide page.
  const details = <div className="ledger-contract-body">
    <div className="ledger-contract-terms">
    {edit && editing ? <ContractForm rank="secondary" value={contract} operations={operations} records={registry.records} onDone={() => setEditing(false)} />
      : <dl className="ledger-contract-facts">
        <div><dt>Номер</dt><dd>{contract.reference}</dd></div>
        <div><dt>Срок оплаты</dt><dd>{contract.paymentTermDays === undefined ? "Не указан" : `${contract.paymentTermDays} дн.`}</dd></div>
        <div><dt>Удержание IRPF</dt><dd>{contract.irpfRetention ? `${contract.irpfRetention} %` : "Не задано"}</dd></div>
        <div><dt>Язык счетов</dt><dd>{contract.documentLanguage === "es" ? "Испанский" : contract.documentLanguage === "en" ? "Английский" : "По клиенту"}</dd></div>
        <div><dt>Правило пересчёта</dt><dd>{conversion.rule}</dd></div>
        <div><dt>Основание правила</dt><dd className="ledger-contract-source">{conversion.source}</dd></div>
      </dl>}
    <Feedback mutation={mutation} />
    {seriesPort && <ContractSeries contractId={contract.id} port={seriesPort} canEdit={canEdit} />}
    </div>
    <div className="ledger-contract-records">
    <div className="ledger-contract-head"><h3>Версии договора</h3>
      {canEdit && <Button aria-expanded={isOpen("version")} onClick={() => toggle({ what: "version" })}>Новая версия</Button>}</div>
    {canEdit && isOpen("version") && <Form rank="secondary" label="Сохранить версию" pending={mutation.pending} submit={async data => {
      const saved = await add({
        kind: "contractVersion", contractId: contract.id, version: Number(value(data, "version")),
        startsOn: value(data, "startsOn"), source: value(data, "source"),
      }, "Версия добавлена.");
      if (saved) setOpened(undefined);
      return saved;
    }}>
      <Field label="Номер версии">{control => <input {...control} name="version" type="number" min="1" step="1" required />}</Field>
      <Field label="Дата начала версии">{control => <DateField {...control} name="startsOn" required />}</Field>
      <Field label="Источник версии" wide>{control => <input {...control} name="source" maxLength={500} required />}</Field>
    </Form>}
    {versionRows.length ? <DataTable label="Версии договора" columns={[
      { key: "number", label: "Номер" }, { key: "startsOn", label: "Дата начала" }, { key: "source", label: "Основание" },
      { key: "file", label: "Подписанный файл" }, { key: "action", label: "Действия", align: "end" },
    ]} groups={[{ id: "versions", rows: versionRows }]} /> : <Empty>Версий пока нет.</Empty>}
    {!canAccessSignedFiles && <p>Подписанные файлы доступны владельцу.</p>}

    <div className="ledger-contract-head"><h3>Ставки по проектам</h3>
      {canEdit && !!projects.length && <Button aria-expanded={isOpen("rate")} onClick={() => toggle({ what: "rate" })}>Новая ставка</Button>}</div>
    {canEdit && isOpen("rate") && <Form rank="secondary" label="Сохранить ставку" pending={mutation.pending} submit={async data => {
      const saved = await add({
        kind: "rate", contractId: contract.id, projectId: value(data, "projectId"), minor: value(data, "minor"),
        currency: value(data, "currency").toUpperCase(), unit: "hour", source: value(data, "source"),
        startsOn: value(data, "startsOn"), endsBefore: value(data, "endsBefore") || null,
      }, "Ставка добавлена.");
      if (saved) setOpened(undefined);
      return saved;
    }}>
      <Field label="Проект ставки">{control => <select {...control} name="projectId" required defaultValue={projectId ?? ""}>
        <option value="">Выберите проект</option>
        {projects.filter(project => !projectId || project.id === projectId).map(project =>
          <option key={project.id} value={project.id}>{project.name}</option>)}
      </select>}</Field>
      <Field label="Тариф в минимальных единицах валюты">{control => <input {...control} name="minor" inputMode="numeric" pattern="[1-9][0-9]{0,29}" required />}</Field>
      <Field label="Код валюты">{control => <input {...control} name="currency" pattern="[A-Za-z]{3}" required />}</Field>
      <Field label="Действует с">{control => <DateField {...control} name="startsOn" required />}</Field>
      <Field label="Действует до (исключая)">{control => <DateField {...control} name="endsBefore" />}</Field>
      <Field label="Источник ставки" wide>{control => <input {...control} name="source" maxLength={500} required />}</Field>
    </Form>}
    {rateRows.length ? <DataTable label="Ставки договора" columns={[
      { key: "project", label: "Проект" }, { key: "rate", label: "Ставка", align: "end" }, { key: "startsOn", label: "С" },
      { key: "endsBefore", label: "До (исключая)" }, { key: "source", label: "Основание" }, { key: "action", label: "Действия", align: "end" },
    ]} groups={[{ id: "rates", rows: rateRows }]} /> : <Empty>Для выбранных проектов ставок пока нет.</Empty>}
    {operations.rateOn && !!projects.length && <RateLookup key={`rate-lookup:${projectId ?? ""}`} contractId={contract.id}
      projectId={projectId} projects={projects} lookup={operations.rateOn} />}
    </div>
  </div>;
  return <section className="lw-card ledger-contract" aria-label={`Договор ${contract.reference}`}>
    <div className="lw-card-head"><h2>{contract.reference}</h2>
      {edit && <Button rank="quiet" aria-expanded={editing} onClick={() => setEditing(previous => !previous)}>Изменить договор</Button>}</div>
    {reviewPort ? <Tabs label={`Разделы договора ${contract.reference}`} active={tab} onChange={setTab}
      tabs={[{ id: "contract", label: "Договор" }, { id: "review", label: "Юридическая оценка" }]}>
      {tab === "review" ? <ContractReview contractId={contract.id} port={reviewPort} canEdit={canEdit && canAccessSignedFiles} /> : details}
    </Tabs> : details}
  </section>;
}

export function Contracts({ client, registry, projects, projectId }: {
  client: RecordOf<"client">;
  registry: WorkScreensProps["registry"];
  projects: readonly RecordOf<"project">[];
  projectId?: string;
}) {
  const contracts = registry.records.filter(item => item.kind === "contract").filter(item => item.clientId === client.id);
  const [creating, setCreating] = useState(false);
  return <div className="lw-stack">
    {!contracts.length && <Empty>Для выбранного клиента договоров пока нет.</Empty>}
    {registry.canEdit && <div className="lw-actions">
      <Button rank="primary" aria-expanded={creating} onClick={() => setCreating(previous => !previous)}>Новый договор</Button>
    </div>}
    {registry.canEdit && creating && <Card title="Новый договор">
      <ContractForm rank="secondary" clientId={client.id} operations={registry.operations} records={registry.records}
        onDone={() => setCreating(false)} />
    </Card>}
    {contracts.map(contract => <ContractDetails key={contract.id} {...{ contract, registry, projects, projectId }} />)}
  </div>;
}
