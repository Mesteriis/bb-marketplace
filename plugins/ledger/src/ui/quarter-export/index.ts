import { useContext } from "react";
import { LedgerContentHeading } from "../shell/content-heading.ts";
import { createElement as h, useEffect, useId, useRef, useState } from "react";
import { quarterRequest, quarterScope, quarterVersion, quarterWindow, type QuarterRequest, type QuarterVersion } from "../../core/export/model.ts";
import { accessStatus, resourceStatus, useScreenAction, type Access, type Resource } from "../billing-archive/controls.ts";
import { card } from "../expense-reconciliation/controls.ts";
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
  if (!quarterScope.safeParse(request).success) return h("p", { role: "alert" }, "Проверьте параметры квартала.");
  return h(QuarterPackage, { ...props, key: scopeKey(request), data });
}

function QuarterPackage({ data, request, onIssue, onDownload, onArchive, archivedIds, archiveError, openArchive }: Omit<QuarterExportProps, "access">) {
  const action = useScreenAction();
  const [issued, setIssued] = useState<QuarterVersion[]>([]);
  const [confirmation, setConfirmation] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useId();
  const titleTag = useContext(LedgerContentHeading);
  const issueHint = useId();
  if (action.denied) return accessStatus("denied");
  const period = `${quarters[request.quarter - 1]} квартал ${request.year}`;
  const { from, until } = quarterWindow(request);
  const through = new Date(Date.parse(until) - 86_400_000).toISOString().slice(0, 10);
  const date = (value: string) => value.split("-").reverse().join(".");
  const validated = quarterRequest.safeParse(request);
  const requestKey = validated.success ? JSON.stringify(validated.data) : undefined;
  const invoices = data.status === "ready" ? data.value.entries.filter(entry => entry.kind === "invoice") : [];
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

  function closeConfirmation() {
    setConfirmation(undefined);
    action.clear();
    trigger.current?.focus();
  }

  return h("section", { className: "ledger-records ledger-quarter", "aria-labelledby": title },
    h("header", null,
      h("p", { className: "ledger-quarter-period" }, `Отчётность · ${period}`),
      h(titleTag, { id: title }, "Квартальный пакет"),
      h("p", null, `${date(from)} — ${date(through)}`)),
    card("Состав пакета",
      data.status === "ready" && (data.value.entries.length
        ? h("ul", { className: "ledger-quarter-entries" }, data.value.entries.map(entry =>
          h("li", { key: entry.id, className: "ledger-record-row" },
            h("div", null, h("strong", null, entry.title), entry.detail && h("small", null, entry.detail)),
            h("span", { className: "ledger-quarter-entry-status", "data-tone": entry.status.tone },
              entry.status.label))))
        : h("p", { className: "ledger-empty" }, "За этот квартал пока нет записей для пакета.")),
      h("div", { className: "ledger-record-row" }, h("div", null, h("strong", null, "Таблица XLSX"),
        h("small", null, "Счета, расходы, основные средства, платежи AEAT, банковская сверка и вопросы для gestoría."))),
      h("div", { className: "ledger-record-row" }, h("div", null, h("strong", null, "Архив ZIP"),
        h("small", null, "Таблица XLSX, доступные оригиналы и реестр файлов с контрольными суммами."))),
      validated.success
        ? h("p", null, validated.data.accounts.length
          ? `Банковские счета: ${validated.data.accounts.join(", ")}`
          : "Банковские счета не выбраны.")
        : h("p", { role: "alert" }, "Проверьте параметры выпуска."),
      data.status === "ready" && !invoicesReady && h("p", { id: issueHint },
        "Пакет можно собрать после выставления счетов за квартал."),
      h("button", { className: "ledger-record-primary", type: "button", ref: trigger,
        "aria-describedby": data.status === "ready" && !invoicesReady ? issueHint : undefined,
        disabled: !requestKey || !invoicesReady || alreadyIssued || action.busy,
        onClick: () => { action.clear(); setConfirmation(requestKey); } }, "Собрать пакет")),
    data.status === "ready" && card("Предупреждения",
      data.value.warnings.length
        ? h("ul", { className: "ledger-quarter-warnings" }, data.value.warnings.map((warning, index) => h("li", { key: index }, warning)))
        : h("p", null, "Предварительных предупреждений нет."),
      h("p", null, "В таблицу попадут вопросы по результатам проверки данных при выпуске."),
      validated.success && validated.data.questions.length > 0 && h("ul", null,
        validated.data.questions.map((question, index) => h("li", { key: index }, question)))),
    card("Сохранённые версии",
      data.status !== "ready" && resourceStatus(data),
      data.status === "ready" && !history.length && h("p", { className: "ledger-empty" }, "За этот квартал пока нет выпущенных пакетов."),
      history.map(version => h("div", { key: version.id, className: "ledger-record-row", role: "group", "aria-label": `Версия ${version.version}` },
        h("div", null, h("strong", null, `Версия ${version.version}`),
          h("small", null, h("time", { dateTime: version.issuedAt }, `${issueTime.format(new Date(version.issuedAt))} UTC`))),
        h("div", { className: "ledger-quarter-actions" }, formats.map(format => h("button", {
          key: format, type: "button", disabled: data.status !== "ready" || action.busy,
          onClick: () => void action.run(() => onDownload({ id: version.id, format })),
        }, `Скачать ${format.toUpperCase()}`)),
        onArchive && (archivedIds?.includes(version.id)
          ? h("button", { type: "button", onClick: openArchive }, "Открыть архив")
          : h("button", { type: "button", disabled: !archivedIds || action.busy,
            onClick: () => void action.run(async () => {
              await onArchive(version.id);
              return `Версия ${version.version} сохранена в архив AEAT.`;
            }) }, "Сохранить в архив AEAT"))))),
      archiveError && h("p", { role: "alert" }, archiveError),
      !confirming && action.feedback),
    confirming && validated.success && h(ConfirmIssue, {
      key: confirmation, period, busy: action.busy, feedback: action.feedback, onClose: closeConfirmation,
      onConfirm: close => void action.run(async () => {
        const saved = quarterVersion.parse(await onIssue(validated.data));
        if (saved.id !== validated.data.id || scopeKey(saved) !== scopeKey(validated.data)) {
          throw new Error("Сервис вернул другую версию квартального пакета.");
        }
        setIssued(previous => [...previous, saved]);
        close();
        setConfirmation(undefined);
        return `Версия ${saved.version} выпущена.`;
      }),
    }));
}

function ConfirmIssue({ period, busy, feedback, onClose, onConfirm }: {
  period: string;
  busy: boolean;
  feedback: ReturnType<typeof useScreenAction>["feedback"];
  onClose: () => void;
  onConfirm: (close: () => void) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const close = () => dialog.current?.close();
  const cancel = () => {
    if (busy) return;
    close();
    onClose();
  };
  return h("dialog", {
    ref: dialog, className: "ledger-record-card ledger-quarter-dialog",
    "aria-labelledby": title, "aria-describedby": description,
    onCancel: (event: Event) => { event.preventDefault(); cancel(); },
  },
    h("h2", { id: title }, "Выпустить квартальный пакет?"),
    h("p", { id: description }, `${period}. Пакет сохранится как отдельная версия с файлами XLSX и ZIP.`),
    feedback,
    h("div", { className: "ledger-quarter-actions" },
      h("button", { type: "button", autoFocus: true, disabled: busy, onClick: cancel }, "Отмена"),
      h("button", { type: "button", className: "ledger-record-primary", disabled: busy,
        onClick: () => onConfirm(close) }, busy ? "Выпуск…" : "Подтвердить выпуск")));
}
