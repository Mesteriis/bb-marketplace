import { useState } from "react";
import { Button } from "../kit/button.tsx";
import { rateAt, recordInput, validateRatePeriod, type RegistryRecord } from "../../core/registry/model.ts";
import { Card, DateLabel, Empty, Feedback, Form, Row, useMutation, useRequestId, value } from "./primitives.tsx";
import { ContractForm } from "./registry-forms/index.tsx";
import type { WorkScreensProps } from "./types.ts";
import { DateField } from "../kit/date-field.tsx";
import { FileField } from "../kit/file-field.tsx";

type RecordOf<K extends RegistryRecord["kind"]> = Extract<RegistryRecord, { kind: K }>;

function formatRate(rate: RecordOf<"rate">) {
  const format = new Intl.NumberFormat("ru", { style: "currency", currency: rate.currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  const minor = BigInt(rate.minor);
  const divisor = 10n ** BigInt(digits);
  return format.formatToParts(minor / divisor).map(part => part.type === "fraction"
    ? (minor % divisor).toString().padStart(digits, "0") : part.value).join("") + "/ч";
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
  return <details>
    <summary>Проверить ставку на дату</summary>
    <Form rank="secondary" label="Найти ставку" pending={mutation.pending} submit={data => mutation.run(async () => {
      const query = rateAt.parse({ contractId, projectId: value(data, "rateProject"), on: value(data, "rateDate") });
      const project = choices.find(row => row.id === query.projectId);
      if (!project) throw new Error("Выберите проект договора.");
      setResult(undefined);
      setResult({ on: query.on, project: project.name, rate: await lookup(query) });
    }, "Проверка ставки завершена.")}>
      <label>Проект для проверки ставки<select name="rateProject" required defaultValue={projectId ?? ""}>
        <option value="">Выберите проект</option>
        {choices.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select></label>
      <DateField label="Дата проверки ставки" name="rateDate" required />
    </Form>
    {result && <p role="status">{result.project} · {result.on} · {result.rate ? formatRate(result.rate) : "Ставка не найдена"}</p>}
    <Feedback mutation={mutation} />
  </details>;
}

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
  const { operations, canEdit, canAccessSignedFiles } = registry;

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
  return <Card title={contract.reference} badge={edit && <Button rank="quiet" aria-expanded={editing}
    onClick={() => setEditing(previous => !previous)}>Изменить договор</Button>}>
    {edit && editing && <ContractForm value={contract} operations={operations} records={registry.records}
      onDone={() => setEditing(false)} />}
    <details className="lw-details">
      <summary>Открыть {contract.reference}</summary>
      <Feedback mutation={mutation} />
      <div className="lw-grid">
        <Card title="Версии договора">
          {!versions.length && <Empty>Версий пока нет.</Empty>}
          {versions.map(version => <div className="lw-record" key={version.id}>
            <Row title={`Версия ${version.version}`} detail={<><DateLabel date={version.startsOn} /> · {version.source}</>} />
            {canAccessSignedFiles && files.filter(file => file.versionId === version.id).map(file =>
              <Row key={file.id} title={file.name} detail={<>Подписан <DateLabel date={file.signedOn} /></>}>
                <Button rank="quiet" disabled={mutation.pending} onClick={() => void mutation.run(() => download(file), "Файл получен.")}>
                  Скачать
                </Button>
              </Row>)}
            {canEdit && canAccessSignedFiles && <details>
              <summary>Приложить подписанный файл</summary>
              <Form rank="secondary" label="Загрузить файл" pending={mutation.pending} submit={data => mutation.run(async () => {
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
              }, "Подписанный файл добавлен.")}>
                <FileField label="Подписанный файл" name="file" required />
                <DateField label="Дата подписания" name="signedOn" required />
              </Form>
            </details>}
          </div>)}
          {!canAccessSignedFiles && <p>Подписанные файлы доступны владельцу.</p>}
          {canEdit && <details>
            <summary>Добавить версию</summary>
            <Form rank="secondary" label="Сохранить версию" pending={mutation.pending} submit={data => add({
              kind: "contractVersion", contractId: contract.id, version: Number(value(data, "version")),
              startsOn: value(data, "startsOn"), source: value(data, "source"),
            }, "Версия добавлена.")}>
              <label>Номер версии<input name="version" type="number" min="1" step="1" required /></label>
              <DateField label="Дата начала версии" name="startsOn" required />
              <label>Источник версии<input name="source" maxLength={500} required /></label>
            </Form>
          </details>}
        </Card>
        <Card title="Ставки по проектам">
          {!rates.length && <Empty>Для выбранных проектов ставок пока нет.</Empty>}
          {operations.rateOn && !!projects.length && <RateLookup key={`rate-lookup:${projectId ?? ""}`} contractId={contract.id}
            projectId={projectId} projects={projects} lookup={operations.rateOn} />}
          {!!rates.length && <table className="lw-rates">
            <thead><tr><th scope="col">Проект</th><th scope="col">Период ставки</th><th scope="col">Тариф за час</th></tr></thead>
            <tbody>{rates.map(rate => <tr key={rate.id}>
              <td>{projects.find(project => project.id === rate.projectId)?.name ?? rate.projectId}</td>
              <td>
                {rate.startsOn ? <>с <DateLabel date={rate.startsOn} /></> : "Начало неизвестно"}
                {rate.endsBefore && <> до <DateLabel date={rate.endsBefore} /> (исключая)</>}
                {canEdit && rate.startsOn && !rate.endsBefore && <details>
                  <summary>Закрыть ставку</summary>
                  <Form rank="secondary" label="Сохранить окончание" pending={mutation.pending} submit={data =>
                    mutation.run(() => operations.closeRate({ id: rate.id, endsBefore: value(data, "endsBefore") }),
                      "Период ставки закрыт.")}>
                    <DateField label="Действует до (исключая)" name="endsBefore" min={rate.startsOn} required />
                  </Form>
                </details>}
              </td>
              <td>{formatRate(rate)}</td>
            </tr>)}</tbody>
          </table>}
          {canEdit && !!projects.length && <details key={`rate-add:${projectId ?? ""}`}>
            <summary>Добавить ставку</summary>
            <Form rank="secondary" label="Сохранить ставку" pending={mutation.pending} submit={data => add({
              kind: "rate", contractId: contract.id, projectId: value(data, "projectId"), minor: value(data, "minor"),
              currency: value(data, "currency").toUpperCase(), unit: "hour", source: value(data, "source"),
              startsOn: value(data, "startsOn"), endsBefore: value(data, "endsBefore") || null,
            }, "Ставка добавлена.")}>
              <label>Проект ставки<select name="projectId" required defaultValue={projectId ?? ""}>
                <option value="">Выберите проект</option>
                {projects.filter(project => !projectId || project.id === projectId).map(project =>
                  <option key={project.id} value={project.id}>{project.name}</option>)}
              </select></label>
              <label>Тариф в минимальных единицах валюты<input name="minor" inputMode="numeric" pattern="[1-9][0-9]{0,29}" required /></label>
              <label>Код валюты<input name="currency" pattern="[A-Za-z]{3}" required /></label>
              <DateField label="Действует с" name="startsOn" required />
              <DateField label="Действует до (исключая)" name="endsBefore" />
              <label>Источник ставки<input name="source" maxLength={500} required /></label>
            </Form>
          </details>}
        </Card>
      </div>
    </details>
  </Card>;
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
      <ContractForm clientId={client.id} operations={registry.operations} records={registry.records}
        onDone={() => setCreating(false)} />
    </Card>}
    {contracts.map(contract => <ContractDetails key={contract.id} {...{ contract, registry, projects, projectId }} />)}
  </div>;
}
