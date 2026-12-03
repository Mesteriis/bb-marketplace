import { useContext, useId, useRef, useState } from "react";
import { quarterRequest, quarterScope, quarterVersion, quarterWindow, type QuarterRequest, type QuarterVersion } from "../../core/export/model.ts";
import { accessStatus, resourceStatus, useScreenAction, type Access, type Resource } from "../billing-archive/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Notice } from "../kit/notice.tsx";
import { Steps, type StepItem } from "../kit/steps.tsx";
import { LedgerContentHeading } from "../shell/content-heading.ts";
import "./screen.css";

const quarters = ["I", "II", "III", "IV"];
const issueTime = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const formats = ["xlsx", "zip"] as const;
type Download = { id: QuarterVersion["id"]; format: typeof formats[number] };

export interface QuarterExportEntry {
  id: string;
  /** Для выпуска нужен выставленный счёт. Записи остальных типов показывают готовность материалов. */
  kind: "invoice" | "supporting";
  title: string;
  detail?: string;
  status: { tone: "ready" | "pending"; label: string };
}

export interface QuarterExportProps {
  access: Access;
  request: QuarterRequest;
  data: Resource<{
    entries: readonly QuarterExportEntry[];
    versions: readonly QuarterVersion[];
    warnings: readonly string[];
  }>;
  /** Для выпуска новой версии передайте новый request.id. При повторе запроса идентификатор сохраняется. */
  onIssue: (input: QuarterRequest) => Promise<QuarterVersion>;
  /** Скачивает сохранённый файл по ID версии и формату. Отклоняет промис, если файл недоступен. */
  onDownload: (input: Download) => Promise<void>;
  onArchive?: (id: string) => Promise<void>;
  archivedIds?: readonly string[];
  archiveError?: string;
  openArchive?: () => void;
}

function scopeKey(input: QuarterRequest | QuarterVersion) {
  const { projectId, taxpayerId, year, quarter } = input;
  return JSON.stringify([projectId, taxpayerId, year, quarter]);
}

export function QuarterExport(props: QuarterExportProps) {
  const { access, data, request } = props;
  if (access !== "allowed") return accessStatus(access);
  if (!quarterScope.safeParse(request).success) return <Notice tone="error">Проверьте параметры квартала.</Notice>;
  return <QuarterPackage key={scopeKey(request)} {...props} data={data} />;
}

function EntryTable({ label, entries }: { label: string; entries: readonly QuarterExportEntry[] }) {
  return <DataTable label={label} columns={[
    { key: "title", label: "Запись" }, { key: "detail", label: "Подробности" }, { key: "status", label: "Состояние" },
  ]} groups={[{ id: "entries", rows: entries.map(entry => ({ id: entry.id, cells: {
    title: entry.title, detail: entry.detail ?? "—",
    status: <span className="ledger-badge" data-tone={entry.status.tone === "ready" ? "success" : "warning"}>{entry.status.label}</span>,
  } })) }]} />;
}

function QuarterPackage({ data, request, onIssue, onDownload, onArchive, archivedIds, archiveError, openArchive }: Omit<QuarterExportProps, "access">) {
  const action = useScreenAction();
  const [issued, setIssued] = useState<QuarterVersion[]>([]);
  const [confirmation, setConfirmation] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useId();
  const titleTag = useContext(LedgerContentHeading);
  if (action.denied) return accessStatus("denied");
  const period = `${quarters[request.quarter - 1]} квартал ${request.year}`;
  const { from, until } = quarterWindow(request);
  const through = new Date(Date.parse(until) - 86_400_000).toISOString().slice(0, 10);
  const date = (value: string) => value.split("-").reverse().join(".");
  const validated = quarterRequest.safeParse(request);
  const requestKey = validated.success ? JSON.stringify(validated.data) : undefined;
  const entries = data.status === "ready" ? data.value.entries : [];
  const invoices = entries.filter(entry => entry.kind === "invoice");
  const supporting = entries.filter(entry => entry.kind === "supporting");
  const invoicesReady = invoices.length > 0 && invoices.every(entry => entry.status.tone === "ready");
  const confirming = confirmation !== undefined && requestKey === confirmation && invoicesReady;
  if (confirmation !== undefined && !confirming) setConfirmation(undefined);
  const versions = new Map(
    (data.status === "ready" ? data.value.versions : []).filter(version => scopeKey(version) === scopeKey(request))
      .map(version => [version.id, version] as const),
  );
  for (const version of issued) versions.set(version.id, version);
  const history = [...versions.values()].sort((a, b) => b.version - a.version);
  const alreadyIssued = versions.has(request.id);
  const warnings = data.status === "ready" ? data.value.warnings : [];

  function closeConfirmation() {
    setConfirmation(undefined);
    action.clear();
    trigger.current?.focus();
  }

  const pendingInvoices = invoices.filter(entry => entry.status.tone !== "ready").length;
  const steps: StepItem[] = [
    { id: "invoices", label: "Счета квартала", state: invoicesReady ? "done" : invoices.length ? "blocked" : "waiting",
      detail: invoicesReady ? "Все счета выставлены." : invoices.length
        ? `Ожидается счетов: ${pendingInvoices}. Пакет можно собрать после выставления счетов за квартал.`
        : "За этот квартал пока нет счетов для пакета.",
      content: invoices.length > 0 && <EntryTable label="Счета квартала" entries={invoices} /> },
    { id: "materials", label: "Материалы и проверка данных",
      state: !invoicesReady ? "waiting" : warnings.length || supporting.some(entry => entry.status.tone !== "ready") ? "active" : "done",
      detail: warnings.length ? `Предупреждений: ${warnings.length}. Вопросы по результатам проверки попадут в таблицу при выпуске.`
        : "Предварительных предупреждений нет.",
      content: <>
        {supporting.length > 0 && <EntryTable label="Материалы квартала" entries={supporting} />}
        {warnings.length > 0 && <Notice tone="warning" label="Предупреждения"><ul>{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></Notice>}
        {validated.success && validated.data.questions.length > 0 && <ul>{validated.data.questions.map((question, index) => <li key={index}>{question}</li>)}</ul>}
      </> },
    { id: "issue", label: "Выпуск пакета", state: alreadyIssued ? "done" : invoicesReady ? "active" : "waiting",
      detail: validated.success
        ? `XLSX: счета, расходы, основные средства, платежи AEAT, сверка и вопросы для gestoría. ZIP: таблица, оригиналы и реестр файлов с контрольными суммами. ${validated.data.accounts.length
          ? `Банковские счета: ${validated.data.accounts.join(", ")}.` : "Банковские счета не выбраны."}`
        : "Проверьте параметры выпуска.",
      action: <Button ref={trigger} rank="primary" disabled={!requestKey || !invoicesReady || alreadyIssued || action.busy}
        onClick={() => { action.clear(); setConfirmation(requestKey); }}>Собрать пакет</Button> },
  ];

  const TitleTag = titleTag;
  return <section className="ledger-quarter" aria-labelledby={title}>
    <header>
      <p className="ledger-quarter-period">Отчётность · {period}</p>
      <TitleTag id={title}>Квартальный пакет</TitleTag>
      <p>{date(from)} — {date(through)}</p>
    </header>
    {data.status === "ready" ? <Steps label="Готовность пакета" steps={steps} /> : resourceStatus(data)}
    <section className="ledger-quarter-versions" aria-label="Сохранённые версии">
      <h2>Сохранённые версии</h2>
      {data.status === "ready" && (history.length ? <DataTable label="Сохранённые версии" columns={[
        { key: "version", label: "Версия" }, { key: "issued", label: "Выпущена" }, { key: "action", label: "Действия", align: "end" },
      ]} groups={[{ id: "versions", rows: history.map(version => ({ id: version.id, cells: {
        version: `Версия ${version.version}`,
        issued: <time dateTime={version.issuedAt}>{issueTime.format(new Date(version.issuedAt))} UTC</time>,
        action: <span className="ledger-cell-actions" role="group" aria-label={`Версия ${version.version}`}>
          {formats.map(format => <Button key={format} rank="quiet" disabled={action.busy}
            onClick={() => void action.run(() => onDownload({ id: version.id, format }))}>Скачать {format.toUpperCase()}</Button>)}
          {onArchive && (archivedIds?.includes(version.id)
            ? <Button rank="quiet" onClick={openArchive}>Открыть архив</Button>
            : <Button rank="quiet" disabled={!archivedIds || action.busy} onClick={() => void action.run(async () => {
              await onArchive(version.id);
              return `Версия ${version.version} сохранена в архив AEAT.`;
            })}>Сохранить в архив AEAT</Button>)}
        </span>,
      } })) }]} /> : <EmptyState>За этот квартал пока нет выпущенных пакетов.</EmptyState>)}
      {archiveError && <Notice tone="error">{archiveError}</Notice>}
      {!confirming && action.feedback}
    </section>
    {confirming && validated.success && <ConfirmDialog key={confirmation} title="Выпустить квартальный пакет?" confirm={action.busy ? "Выпуск…" : "Подтвердить выпуск"}
      busy={action.busy} onCancel={closeConfirmation}
      onConfirm={() => void action.run(async () => {
        const saved = quarterVersion.parse(await onIssue(validated.data));
        if (saved.id !== validated.data.id || scopeKey(saved) !== scopeKey(validated.data)) {
          throw new Error("Сервис вернул другую версию квартального пакета.");
        }
        setIssued(previous => [...previous, saved]);
        setConfirmation(undefined);
        return `Версия ${saved.version} выпущена.`;
      })}>
      <p>{period}. Пакет сохранится как отдельная версия с файлами XLSX и ZIP.</p>
      {action.feedback}
    </ConfirmDialog>}
  </section>;
}
