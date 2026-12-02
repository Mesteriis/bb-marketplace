import { DocumentArchive } from "../documents/panel.tsx";
import { useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { generalExpenseProject } from "../../../core/expenses/contracts.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { quarterRpcSchemas, type QuarterRequest } from "../../../core/export/model.ts";
import { downloadFinanceFile } from "../finance-screens/resource.ts";
import { registryRecord, settlement, type RegistryRecord } from "../../../core/registry/model.ts";
import { reportingSchema } from "./reporting-contract.ts";
import { OverviewInsights } from "../../../ui/insights/overview.ts";
import { validateBankKey } from "../../../core/reconciliation/csv.ts";
import { ImportedInvoicesPanel } from "../finance-screens/billing.ts";
import { OutgoingInvoicesPanel, TaxArchivePanel, TaxPlanningPanel, QuarterExportPanel } from "../finance-screens/index.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import { LedgerOperationScreen } from "../operation-screens/index.ts";
import { ExpenseScopePicker } from "../../../ui/expense-reconciliation/expenses.ts";
import { DocumentSources } from "./document-sources.tsx";
import { CloseWithCompensations } from "./compensations.tsx";
import { WorkspaceSummary, MonthChecks, ActivityHistory } from "./activity.tsx";
import { OverviewReconciliation } from "./overview-reconciliation.tsx";
import { RegistryHistory } from "./registry-history.tsx";
import { BackupPanel } from "./backup.tsx";
import type { ConnectedSection, LedgerAppShellProps, LedgerClient, LedgerScreenProps } from "./index.ts";

const registrySchema = z.object({
  timeZone: z.string(), businesses: z.array(registryRecord), clients: z.array(registryRecord), contracts: z.array(registryRecord),
  projects: z.array(registryRecord),
});

type Screens = LedgerAppShellProps["screens"];
type Section = Exclude<ConnectedSection, "backup" | "migration">;
const sections: Section[] = ["overview", "history", "close", "invoices", "documents", "expenses", "bank", "tax", "quarter", "archive"];

export function ledgerScreens(client: LedgerClient): Screens {
  const screens: Screens = { backup: BackupPanel };
  for (const section of sections) {
    screens[section] = props => <ConnectedScreen key={props.context.client?.id ?? ""} {...props} client={client} section={section} />;
  }
  return screens;
}

type ConnectedProps = LedgerScreenProps & { client: LedgerClient; section: Section };
type Registry = z.output<typeof registrySchema>;
type Contract = Extract<RegistryRecord, { kind: "contract" }>;

function ConnectedScreen(props: ConnectedProps) {
  const { call, session, context, section } = props;
  if (section === "documents") {
    if (!session.scopes.includes("archive")) return <p role="status">Архив документов недоступен.</p>;
    if (!context.client) return <DocumentArchive call={call} />;
  }
  return <ConnectedContractScreen {...props} />;
}

function ConnectedContractScreen(props: ConnectedProps) {
  const { call, session, context } = props;
  const { data: registry } = useFinanceData(async () => session.scopes.includes("registry")
    ? registrySchema.parse(await call("workspace.registry", {})) : undefined);
  if (registry.status === "loading") return <p role="status">Загрузка данных Ledger…</p>;
  if (registry.status === "error") return <p role="alert">Не удалось загрузить данные Ledger.</p>;

  const records = registry.value;
  const choices = records?.contracts.filter(row => row.kind === "contract").filter(row => row.clientId === context.client?.id) ?? [];
  const selected = choices.find(row => row.id === context.contract?.id)
    ?? (choices.length === 1 ? choices[0] : undefined);
  return <ReportingScreen key={selected?.id ?? ""} {...props} records={records} selected={selected} choices={choices} />;
}

function ReportingScreen(props: ConnectedProps & { records?: Registry; selected?: Contract; choices: readonly Contract[] }) {
  const { call, session, section, client, navigate, context, setContext, records, selected, choices } = props;
  const scope = selected && { clientId: selected.clientId, contractId: selected.id };
  const { data: reporting, refresh } = useFinanceData(async () => session.scopes.includes("archive") && (!context.client || scope)
    ? reportingSchema.parse(await call("workspace.reporting", scope ?? {})) : undefined);
  const { data: registrySettlement } = useFinanceData(async () => scope && !session.scopes.includes("archive") &&
    session.scopes.includes("registry")
    ? settlement.nullable().parse(await call("registry.settlementForContract", scope)) : undefined);
  const [account, setAccount] = useState("");
  const [taxpayer, setTaxpayer] = useState("");
  const [periodId, setPeriodId] = useState("");
  const [documents, setDocuments] = useState(false);
  const [general, setGeneral] = useState(false);
  const [formError, setFormError] = useState("");
  const month = context.period?.id ?? civilDay(new Date(), records?.timeZone ?? "Europe/Moscow").slice(0, 7);
  const catalog = reporting.status === "ready" ? reporting.value : undefined;
  const binding = catalog?.settlement ?? (registrySettlement.status === "ready" ? registrySettlement.value : undefined);
  const contract = binding?.contour === "autonomo" ? selected : undefined;
  const projects = useMemo(() => records?.projects.filter(row => row.kind === "project").filter(row => !context.client || row.clientId === context.client.id) ?? [],
    [records, context.client?.id]);
  const projectIds = useMemo(() => projects.map(row => row.id), [projects]);
  const project = projects.find(row => row.id === context.project?.id)
    ?? (context.client ? projects.find(row => row.clientId === context.client?.id) : projects[0]);
  const period = useMemo(() => contract ? { contractId: contract.id, month } : undefined, [contract, month]);
  const bankAccounts = useMemo(() => [...new Set([...(catalog?.accounts ?? []), ...(account ? [account] : [])])], [account, catalog]);
  const invoiceKeys = useMemo(() => catalog?.invoices ?? [], [catalog]);
  const periods = catalog?.periods.filter(row => row.kind === "period") ?? [];
  const selectedPeriod = periods.find(row => row.id === periodId) ?? periods[0];
  const businesses = records?.businesses.filter(row => row.kind === "business") ?? [];
  const quarterClient = records?.clients.find(row => row.kind === "client" && row.id === (selected?.clientId ?? project?.clientId));
  const quarterTaxpayer = businesses.find(row => row.id === taxpayer)?.id
    ?? (quarterClient?.kind === "client" ? quarterClient.businessId : "");
  const taxpayerId = taxpayer || selectedPeriod?.taxpayerId || catalog?.taxDates[0]?.taxpayerId || "";
  const taxDates = [...new Set(catalog?.taxDates.filter(row => row.taxpayerId === taxpayerId).map(row => row.on))].sort();
  const closeMonth = section === "close" || section === "invoices" || section === "quarter" || section === "overview";
  const needsProject = section === "expenses" || section === "quarter";
  const clientById = (id: string) => records?.clients.find(row => row.kind === "client" && row.id === id);
  const unavailable = (message: string) => <p role="status">{message}</p>;

  function chooseProject(id: string) {
    const selected = projects.find(row => row.id === id);
    const party = selected && clientById(selected.clientId);
    if (selected && party?.kind === "client") setContext({ ...context,
      contract: party.id === context.client?.id ? context.contract : undefined,
      client: { id: party.id, label: party.name }, project: { id: selected.id, label: selected.name },
    });
  }

  async function addPeriod(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const id = crypto.randomUUID();
    try {
      await call("taxArchive.add", { kind: "period", id, taxpayerId: values.get("taxpayer"),
        year: Number(values.get("year")), code: values.get("code") });
      setFormError("");
      setPeriodId(id);
      await refresh();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Не удалось создать период AEAT.");
    }
  }

  if (reporting.status === "loading" || registrySettlement.status === "loading") return unavailable("Загрузка данных Ledger…");
  if (reporting.status === "error" || registrySettlement.status === "error") return <p role="alert">Не удалось загрузить данные Ledger.</p>;

  const billingUnavailable = () => unavailable(!selected
    ? "Выберите клиента и договор."
    : binding?.contour === "employment" ? "Расчёт месяца доступен договорам autónomo."
      : "Сначала выберите контур и расчётный счёт договора.");
  const common = { client, period, projectIds, projectId: project?.id, bankAccounts, invoiceKeys };
  let panel;
  switch (section) {
    case "overview":
      panel = <>
        {!context.client && <section className="ledger-record-card" aria-label="Контекст обзора">
          <h2>Расчёты по договору</h2>
          <p>Выберите клиента и договор, чтобы увидеть подтверждённые операции по его счёту.</p>
          <div className="ledger-context-actions">
            <button type="button" className="ledger-record-primary" onClick={() => navigate("clients")}>К клиентам</button>
          </div>
        </section>}
        {selected && !binding && billingUnavailable()}
        <OverviewInsights month={month} state={catalog?.insights?.length
          ? { status: "ready", data: catalog.insights.map(row => ({
            ...row, periods: row.periods.filter(period => period.id <= month),
          })) } : { status: "empty" }} />
        {scope && catalog?.settlement && <OverviewReconciliation key={JSON.stringify([catalog.settlement.accountId, month])}
          call={call} navigate={navigate} account={catalog.settlement.accountId} {...scope} month={month} />}
        {(!context.client || selected) &&
          <WorkspaceSummary key={month} {...props} month={month} contractId={binding?.contractId} showHistory={!context.client}>
            {summary => <LedgerOperationScreen {...common} screen="overview" summary={summary}
              navigation={{ openClose: () => navigate("close"), openTask: id => {
                if (id === "time" || id === "expenses" || id === "bank") navigate(id);
              }, openHistory: () => navigate("history") }} />}
          </WorkspaceSummary>}
      </>;
      break;
    case "documents":
      panel = contract
        ? <DocumentArchive call={call} />
        : unavailable(binding?.contour === "employment" ? "Архив относится к деятельности autónomo."
          : !selected ? "Выберите договор autónomo." : "Сначала настройте расчётный контур договора.");
      break;
    case "history":
      panel = <>
        <ActivityHistory {...props} />
        {session.scopes.includes("archive") && <details>
          <summary>Журнал переноса MacTower</summary>
          <LedgerOperationScreen {...common} screen="import-journal" />
        </details>}
        {session.scopes.includes("registry") && <RegistryHistory call={call} />}
      </>;
      break;
    case "expenses": {
      const allowGeneral = session.scopes.includes("expenses") && (!context.client || binding?.contour === "autonomo");
      const generalExpenses = allowGeneral && general;
      panel = <>
        <ExpenseScopePicker visible={allowGeneral} general={generalExpenses} onChange={setGeneral} />
        <button type="button" aria-pressed={documents} onClick={() => setDocuments(value => !value)}>
          {documents ? "Показать расходы" : "Открыть входящие документы"}
        </button>
        {project || generalExpenses ? (documents ? <DocumentSources key={generalExpenses ? generalExpenseProject : project?.id} session={session} call={call}>
          <LedgerOperationScreen {...common} generalExpenses={generalExpenses} screen="documents" />
        </DocumentSources> : <LedgerOperationScreen {...common} generalExpenses={generalExpenses} screen="expenses" />)
          : unavailable("Добавьте проект в реестре.")}
      </>;
      break;
    }
    case "bank":
      panel = context.client
        ? (catalog?.settlement && scope
          ? <LedgerOperationScreen client={client} screen="bank" bankContext={scope} bankAccounts={bankAccounts} invoiceKeys={invoiceKeys} />
          : unavailable("В карточке клиента выберите договор и настройте расчётный счёт."))
        : <>
          <p>Операции прежних счетов отображаются отдельно. Счёт с операциями без подтверждённой привязки нельзя назначить расчётному контуру.</p>
          <form onSubmit={event => {
            event.preventDefault();
            const value = String(new FormData(event.currentTarget).get("account") ?? "").trim();
            try {
              validateBankKey(value);
              setAccount(value);
              setFormError("");
            } catch {
              setFormError("Введите допустимый идентификатор банковского счёта.");
            }
          }}>
            <label>Идентификатор счёта <input name="account" required maxLength={256} /></label>
            <button type="submit">Выбрать счёт</button>
          </form>
          {bankAccounts.length ? <LedgerOperationScreen {...common} screen="bank" /> : unavailable("Выберите счёт для загрузки выписки.")}
        </>;
      break;
    case "close":
      panel = contract
        ? <MonthChecks key={month} {...props} month={month} contractId={contract.id}>
            {ready => <CloseWithCompensations client={client} clientId={contract.clientId} contract={contract} month={month}
              closeAllowed={ready} projects={projects.filter(row => row.clientId === contract.clientId).map(row => row.id)}
              projectName={id => projects.find(row => row.id === id)?.name ?? id} />}
          </MonthChecks>
        : billingUnavailable();
      break;
    case "invoices":
      panel = <>
        {contract
          ? <OutgoingInvoicesPanel client={client} clientId={contract.clientId} contract={contract} months={[month]} />
          : billingUnavailable()}
        {(!context.client || contract) && <ImportedInvoicesPanel client={client} contractId={contract?.id} />}
      </>;
      break;
    case "tax":
      panel = taxpayerId && taxDates.length
        ? <TaxPlanningPanel client={client} taxpayerId={taxpayerId} bankAccounts={bankAccounts} context={scope}
          periods={taxDates.map(on => ({ on, label: on }))} />
        : unavailable("Нет подтверждённых налоговых периодов для планирования.");
      break;
    case "quarter":
      if (project && quarterTaxpayer && (!context.client || (catalog?.settlement?.contour === "autonomo" && catalog.settlement.currency === "EUR"))) {
        const input = {
          projectId: project.id, taxpayerId: quarterTaxpayer, year: Number(month.slice(0, 4)),
          quarter: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).parse(Math.ceil(Number(month.slice(5)) / 3)),
          accounts: bankAccounts, questions: [],
        };
        panel = <SelectedQuarter client={client} input={input} openArchive={() => navigate("archive")} />;
      } else {
        panel = unavailable("Для квартального пакета выберите проект и налогоплательщика.");
      }
      break;
    case "archive":
      if (context.client && !taxpayerId) {
        panel = unavailable("Для выбранного договора нет подтверждённых периодов AEAT.");
        break;
      }
      panel = <>
        <ArchivedQuarters call={call} projectIds={context.client ? projectIds : undefined} taxpayerId={context.client ? taxpayerId : undefined} openQuarter={() => navigate("quarter")} />
        <form onSubmit={event => void addPeriod(event)}>
          <label>Налогоплательщик <input name="taxpayer" defaultValue={taxpayerId} readOnly={!!scope} required /></label>
          <label>Год <input name="year" type="number" defaultValue={month.slice(0, 4)} min="1" max="9999" required /></label>
          <label>Код периода <input name="code" placeholder="4T" required /></label>
          <button type="submit">Создать период AEAT</button>
        </form>
        {periods.length > 0 && <label>Период AEAT <select value={selectedPeriod?.id ?? ""} onChange={event => setPeriodId(event.target.value)}>
          {periods.map(row => <option key={row.id} value={row.id}>{row.taxpayerId} · {row.year} · {row.code}</option>)}
        </select></label>}
        {selectedPeriod
          ? <TaxArchivePanel client={client} periodId={selectedPeriod.id} taxpayerId={selectedPeriod.taxpayerId} />
          : unavailable("В архиве AEAT пока нет периодов.")}
      </>;
      break;
  }

  return <>
    {context.client && section !== "history" && <section className="ledger-record-card ledger-context-card" aria-label="Расчётный контекст">
      <div className="ledger-record-row">
        <div><strong>{context.client.label}</strong>{selected && <small>{selected.reference}</small>}</div>
        {binding && scope
          ? <span className="ledger-badge">{binding.contour === "employment" ? "Трудовой договор" : "Autónomo"}
            {" · "}{binding.accountId}{" · "}{binding.currency}</span>
          : <span className="ledger-badge" data-tone="warning">Расчёты не настроены</span>}
      </div>
      {choices.length > 1 && <label className="ledger-context-field">Договор
        <select value={selected?.id ?? ""} onChange={event => {
          const picked = choices.find(row => row.id === event.currentTarget.value);
          setContext({ ...context, contract: picked && { id: picked.id, label: picked.reference } });
        }}>
          <option value="">Выберите договор</option>
          {choices.map(row => <option key={row.id} value={row.id}>{row.reference}</option>)}
        </select>
      </label>}
    </section>}
    {closeMonth && <label className="ledger-context-field">Расчётный месяц <input type="month" value={month} onChange={event => {
      const id = event.target.value;
      if (/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(id)) setContext({ ...context, period: { id, label: id } });
    }} /></label>}
    {needsProject && projects.length > 0 && <label>Проект <select value={project?.id ?? ""} onChange={event => chooseProject(event.target.value)}>
      {projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></label>}
    {section === "quarter" && !context.client && <><label>Налогоплательщик <select value={quarterTaxpayer}
      onChange={event => setTaxpayer(event.target.value)}>
      {!quarterTaxpayer && <option value="">Выберите налогоплательщика</option>}
      {businesses.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></label>
      {quarterClient?.kind === "client" && quarterTaxpayer !== quarterClient.businessId && <p role="status">
        Выберите налогоплательщика расчётного договора.
      </p>}
    </>}
    {section === "tax" && !context.client && <label>Налогоплательщик <input value={taxpayerId}
      onChange={event => setTaxpayer(event.target.value)} /></label>}
    {section === "bank" && catalog?.invoiceConflicts.length ? <section role="status">
      <p>Сверка недоступна для счетов с неоднозначным номером.</p>
      <ul>{catalog.invoiceConflicts.map(({ archive, year, number }) =>
        <li key={JSON.stringify([archive, year, number])}>№ {number} · {year} · {archive}</li>)}</ul>
    </section> : null}
    {!!formError && <p role="alert">{formError}</p>}
    {panel}
  </>;
}

function SelectedQuarter({ client, input, openArchive }: {
  client: LedgerClient; input: Omit<QuarterRequest, "id">; openArchive(): void;
}) {
  const requests = useRef(new Map<string, string>());
  const key = JSON.stringify(input);
  let id = requests.current.get(key);
  if (!id) {
    id = crypto.randomUUID();
    requests.current.set(key, id);
  }
  return <QuarterExportPanel client={client} request={{ ...input, id }} openArchive={openArchive} />;
}

function ArchivedQuarters({ call, openQuarter, projectIds, taxpayerId }: Pick<LedgerScreenProps, "call"> & {
  openQuarter(): void; projectIds?: readonly string[]; taxpayerId?: string;
}) {
  const { data } = useFinanceData(async () =>
    quarterRpcSchemas["export.listArchivedQuarters"].output.parse(await call("export.listArchivedQuarters", {}))
      .filter(row => !projectIds || (projectIds.includes(row.projectId) && row.taxpayerId === taxpayerId)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function open(id: string) {
    setBusy(true);
    setError("");
    try {
      const file = quarterRpcSchemas["export.readQuarter"].output.parse(await call("export.readQuarter", { id, format: "zip" }));
      if (!file || file.metadata.id !== id) throw new Error("Сохранённая версия пакета недоступна.");
      const { year, quarter, version } = file.metadata;
      downloadFinanceFile(`gestoria-${year}-Q${quarter}-v${version}.zip`, file.contentBase64, "application/zip");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Не удалось открыть пакет.");
    } finally {
      setBusy(false);
    }
  }
  return <section className="ledger-record-card" aria-label="Архив пакетов">
    <h2>Архив пакетов</h2>
    {data.status === "loading" && <p role="status">Загрузка пакетов…</p>}
    {data.status === "error" && <p role="alert">{data.message}</p>}
    {data.status === "ready" && (data.value.length === 0 ? <p>В архиве пока нет пакетов.</p> :
      <ul>{data.value.map(row => <li key={row.id} className="ledger-record-row">
        <span>{row.year} · {row.quarter} квартал · {row.taxpayerId} · {row.projectId} · версия {row.version}</span>
        <button type="button" disabled={busy} onClick={() => void open(row.id)}>Открыть пакет</button>
      </li>)}</ul>)}
    <button type="button" onClick={openQuarter}>К квартальному пакету</button>
    {error && <p role="alert">{error}</p>}
  </section>;
}
