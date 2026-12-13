import { DocumentArchive } from "../documents/panel.tsx";
import { useMemo, useState } from "react";
import { z } from "zod";
import { generalExpenseProject } from "../../../core/expenses/contracts.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { monthTitle } from "../../../ui/kit/dates.ts";
import { settlement, type RegistryRecord } from "../../../core/registry/model.ts";
import { registrySchema } from "./registry-catalog.ts";
import { reportingPeriods, sessionRegistry } from "./context-bar.tsx";
import { TaxpayerScreen } from "./reporting.tsx";
import { reportingSchema } from "./reporting-contract.ts";
import { validateBankKey } from "../../../core/reconciliation/csv.ts";
import { InvoiceYearPanel } from "../finance-screens/index.ts";
import { SettlementsPanel } from "../finance-screens/settlements.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import { LedgerOperationScreen } from "../operation-screens/index.ts";
import { ExpenseScope } from "../../../ui/expense-reconciliation/index.ts";
import { Button } from "../../../ui/kit/button.tsx";
import { DocumentSources } from "./document-sources.tsx";
import { CloseWithCompensations } from "./compensations.tsx";
import { MonthChecks, checkSection, type CheckId } from "./activity.tsx";
import { ConnectedHistory } from "./history.tsx";
import { ConnectedCashflow } from "./cashflow.tsx";
import { ConnectedOverviewHome } from "./overview-summary.tsx";
import { ConnectedTaxHome } from "./tax-home.tsx";
import { ConnectedEvents, ConnectedOverview, ConnectedReviews } from "./overview.tsx";
import { EmptyState } from "../../../ui/kit/empty-state.tsx";
import { Field, FieldGrid } from "../../../ui/kit/field.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";
import { BackupPanel } from "./backup.tsx";
import { ConnectedPayroll } from "./payroll.tsx";
import { ConnectedAccounts } from "./accounts.tsx";
import { ConnectedPersonal } from "./personal.tsx";
import { ConnectedSubscriptions } from "./subscriptions.tsx";
import { ConnectedBudget, ConnectedForecast } from "./budget.tsx";
import { ConnectedSpainTax } from "./spain-tax.tsx";
import { ConnectedIrpf } from "./irpf.tsx";
import { ConnectedBooks } from "./books.tsx";
import { ConnectedPeriods } from "./periods.tsx";
import { ConnectedInbox } from "./inbox.tsx";
import { ConnectedTriage } from "./triage.tsx";
import { ConnectedDeadlines } from "./deadlines.tsx";
import { ConnectedRadar } from "./radar.tsx";
import { ConnectedZenmoney } from "./zenmoney.tsx";
import { usePageActivity, Watching, WorkNeighbours, type WorkNeighbour } from "./work-near.tsx";
import { FinanceNeighbours, financeMonth, TaxNeighbours, withNeighbours, type FinanceNeighbour } from "./area-near.tsx";
import { WidePage } from "../../../ui/shell/wide-page.ts";
import { DetailColumn } from "../../../ui/kit/detail-column.tsx";
import "../../../ui/shell/wide-page.css";
import type { ConnectedSection, LedgerAppShellProps, LedgerClient, LedgerScreenProps } from "./index.ts";


type Screens = LedgerAppShellProps["screens"];
type Section = Exclude<ConnectedSection, "overview" | "inbox" | "triage" | "deadlines" | "forecast" | "cashflow" | "taxHome" | "backup" | "migration" | "accounts" | "personal" | "budget" | "subscriptions" | "zenmoney" | "spainTax" | "irpf" | "radar" | "books" | "periods">;
const sections: Section[] = ["month", "history", "close", "invoices", "documents", "expenses", "bank", "tax", "quarter", "archive"];

// The wide dashboard, W8: the tabs of «Финансы» carry «Личные финансы» and «Подписки» beside them, the tabs of «Налоги»
// the current quarter of «Налоги Испании» (the digest carries the way to every section instead). Made once: a screen
// keeps its identity between renders.
const finance = (show: readonly FinanceNeighbour[]) => (props: LedgerScreenProps, revision: number) =>
  <FinanceNeighbours call={props.call} month={financeMonth(props.context)} revision={revision} show={show} navigate={props.navigate} />;
const taxes = (props: LedgerScreenProps, revision: number) => <TaxNeighbours call={props.call} revision={revision} navigate={props.navigate} />;
const withFinance = { accounts: withNeighbours(ConnectedAccounts, finance(["personal", "subscriptions"])),
  personal: withNeighbours(ConnectedPersonal, finance(["subscriptions"])),
  // «Подписки» stand the neighbour in the column of their opened row.
  subscriptions: withNeighbours(ConnectedSubscriptions, finance(["personal"]), true),
  zenmoney: withNeighbours(ConnectedZenmoney, finance(["personal", "subscriptions"])) };
const withTaxes = { irpf: withNeighbours(ConnectedIrpf, taxes), radar: withNeighbours(ConnectedRadar, taxes),
  books: withNeighbours(ConnectedBooks, taxes), periods: withNeighbours(ConnectedPeriods, taxes) };
const taxpayerSections: ReadonlySet<Section> = new Set<Section>(["tax", "quarter", "archive"]);

export function ledgerScreens(client: LedgerClient): Screens {
  const screens: Screens = { overview: ConnectedOverviewHome, inbox: ConnectedInbox, triage: ConnectedTriage, deadlines: ConnectedDeadlines, forecast: ConnectedForecast, cashflow: ConnectedCashflow, taxHome: ConnectedTaxHome, backup: BackupPanel, budget: ConnectedBudget,
    spainTax: ConnectedSpainTax, ...withFinance, ...withTaxes };
  for (const section of sections) {
    // Reporting follows the taxpayer, the other sections the client.
    const Screen = (props: LedgerScreenProps) => <ConnectedScreen key={(reportingPeriods[section] ? props.context.business?.id : props.context.client?.id) ?? ""}
      {...props} client={client} section={section} />;
    screens[section] = taxpayerSections.has(section) ? withNeighbours(Screen, taxes) : Screen;
  }
  return screens;
}

type ConnectedProps = LedgerScreenProps & { client: LedgerClient; section: Section };
type Registry = z.output<typeof registrySchema>;
type Contract = Extract<RegistryRecord, { kind: "contract" }>;

function ConnectedScreen(props: ConnectedProps) {
  const { call, session, context, section } = props;
  if (section === "tax" || section === "quarter" || section === "archive") return <TaxpayerScreen {...props} section={section} />;
  if (section === "documents") {
    if (!session.scopes.includes("archive")) return <p role="status">Архив документов недоступен.</p>;
    if (!context.client) return <DocumentArchive call={call} />;
  }
  return <ConnectedContractScreen {...props} />;
}

function ConnectedContractScreen(props: ConnectedProps) {
  const { call, session, context } = props;
  // The registry read the context bar already made for this session.
  const { data: registry } = useFinanceData(async () => session.scopes.includes("registry")
    ? registrySchema.parse(await sessionRegistry(session, call)) : undefined);
  if (registry.status === "loading") return <p role="status">Загрузка данных Ledger…</p>;
  if (registry.status === "error") return <p role="alert">Не удалось загрузить данные Ledger.</p>;

  const records = registry.value;
  const choices = records?.contracts.filter(row => row.kind === "contract").filter(row => row.clientId === context.client?.id) ?? [];
  const selected = choices.find(row => row.id === context.contract?.id)
    ?? (choices.length === 1 ? choices[0] : undefined);
  return <ReportingScreen key={selected?.id ?? ""} {...props} records={records} selected={selected} />;
}

function ReportingScreen(props: ConnectedProps & { records?: Registry; selected?: Contract }) {
  const { call, session, section, navigate, context, records, selected } = props;
  // The wide dashboard, W3b: the page's calls are counted, and its neighbours are read again once they settle.
  const activity = usePageActivity();
  const client = useMemo(() => ({ ...props.client, call: activity.watch(props.client.call) }), [props.client, activity]);
  const scope = selected && { clientId: selected.clientId, contractId: selected.id };
  const { data: reporting, refresh } = useFinanceData(async () => session.scopes.includes("archive") && (!context.client || scope)
    ? reportingSchema.parse(await call("workspace.reporting", scope ?? {})) : undefined);
  const { data: registrySettlement } = useFinanceData(async () => scope && !session.scopes.includes("archive") &&
    session.scopes.includes("registry")
    ? settlement.nullable().parse(await call("registry.settlementForContract", scope)) : undefined);
  const [account, setAccount] = useState("");
  const [documents, setDocuments] = useState(false);
  const [general, setGeneral] = useState(false);
  // «Расход сохранён в …» stays above the table of the month the expense moved it to.
  const [expenseNotice, setExpenseNotice] = useState<{ month: string; text: string }>();
  const [formError, setFormError] = useState("");
  const [invoiceYear, setInvoiceYear] = useState<number>();
  const month = context.period?.id ?? civilDay(new Date(), records?.timeZone ?? "Europe/Moscow").slice(0, 7);
  const catalog = reporting.status === "ready" ? reporting.value : undefined;
  const binding = catalog?.settlement ?? (registrySettlement.status === "ready" ? registrySettlement.value : undefined);
  const contract = binding?.contour === "autonomo" ? selected : undefined;
  const projects = useMemo(() => records?.projects.filter(row => row.kind === "project").filter(row => !context.client || row.clientId === context.client.id) ?? [],
    [records, context.client?.id]);
  const projectIds = useMemo(() => projects.map(row => row.id), [projects]);
  // With a client chosen, the project comes from the context bar; a client's only project counts as chosen.
  // The project comes from the context bar; only a chosen client's single project counts as chosen.
  const project = projects.find(row => row.id === context.project?.id)
    ?? (context.client && projects.length === 1 ? projects[0] : undefined);
  const period = useMemo(() => contract ? { contractId: contract.id, month } : undefined, [contract, month]);
  const bankAccounts = useMemo(() => [...new Set([...(catalog?.accounts ?? []), ...(account ? [account] : [])])], [account, catalog]);
  const invoiceKeys = useMemo(() => catalog?.invoices ?? [], [catalog]);
  const unavailable = (message: string) => <p role="status">{message}</p>;

  if (reporting.status === "loading" || registrySettlement.status === "loading") return unavailable("Загрузка данных Ledger…");
  if (reporting.status === "error" || registrySettlement.status === "error") return <p role="alert">Не удалось загрузить данные Ledger.</p>;

  const billingUnavailable = () => unavailable(!selected
    ? "Выберите клиента и договор."
    : binding?.contour === "employment" ? "Расчёт месяца доступен договорам autónomo."
      : "Сначала выберите контур и расчётный счёт договора.");
  const common = { client, period, projectIds, projectId: project?.id, bankAccounts, invoiceKeys };
  /** The neighbouring sub-pages of the chosen contract's month in a short form; nothing without a contract with settlements. */
  const near = (show: readonly WorkNeighbour[]) => selected && binding && session.scopes.includes("registry")
    ? <Watching activity={activity}>{revision => <WorkNeighbours call={call} clientId={selected.clientId} contractId={selected.id} month={month}
      revision={revision} show={show} navigate={navigate} />}</Watching>
    : null;
  let panel;
  switch (section) {
    case "month":
      // «Месяц договора» shows what the session may see: the registry names the contract, other rights add their parts.
      panel = !session.scopes.includes("registry") ? unavailable("Месяц договора доступен с доступом к реестру Ledger.")
        : !selected
        ? <div className="ledger-overview">
          <EmptyState>{!context.client ? "Выберите клиента и договор в строке над разделом, чтобы увидеть обзор месяца."
            : "Выберите договор в строке над разделом."}</EmptyState>
          {session.scopes.includes("archive") ? <ConnectedEvents call={call} navigate={navigate} setContext={props.setContext} session={session} />
            : <ConnectedReviews call={call} navigate={navigate} setContext={props.setContext} allowed />}
        </div>
        : !binding
          ? billingUnavailable()
          : <ConnectedOverview key={selected.id} call={call} session={session} navigate={navigate}
            setContext={props.setContext}
            month={month} timeZone={records?.timeZone ?? "Europe/Moscow"} clientId={selected.clientId} contractId={selected.id}
            subtitle={[context.client?.label, selected.reference, binding.currency].filter(Boolean).join(" · ")}
            reporting={catalog} projects={projects} accountId={binding.accountId} />;
      break;
    case "documents":
      panel = contract
        ? <DocumentArchive call={call} />
        : unavailable(binding?.contour === "employment" ? "Архив относится к деятельности autónomo."
          : !selected ? "Выберите договор autónomo." : "Сначала настройте расчётный контур договора.");
      break;
    case "history":
      panel = <ConnectedHistory call={call} session={session} navigate={navigate} setContext={props.setContext} timeZone={records?.timeZone ?? "Europe/Moscow"}
        importJournal={session.scopes.includes("archive") && <LedgerOperationScreen {...common} screen="import-journal" />} />;
      break;
    case "expenses": {
      const allowGeneral = session.scopes.includes("expenses") && (!context.client || binding?.contour === "autonomo");
      const generalExpenses = allowGeneral && general;
      const clientNames = (records?.clients ?? []).filter(row => row.kind === "client").map(row => ({ id: row.id, name: row.name }));
      const clients = clientNames.filter(row => !context.client || row.id === context.client.id);
      const ledger = {
        projects: projects.map(row => ({ id: row.id, name: row.name })), clients, clientNames, generalAllowed: allowGeneral,
        defaultClientId: context.client?.id ?? (clients.length === 1 ? clients[0].id : undefined),
        initialTab: project?.id, initialDueOnly: context.expenseFilter === "compensation",
        today: civilDay(new Date(), records?.timeZone ?? "Europe/Moscow"),
      };
      // The wide dashboard, W7: the opened expense stands in the right column, the neighbours under it.
      panel = <DetailColumn label="Выбранный расход" hint="Нажмите «Изменить» в строке расхода: здесь встанет его форма."
        near={near(["month", "invoices"])}><ExpenseScope visible={allowGeneral && documents} general={generalExpenses} onChange={setGeneral}>
        <div className="ledger-expense-screen">
          <div className="ledger-expense-sources">
            <Button rank="secondary" aria-pressed={documents} onClick={() => setDocuments(value => !value)}>
              {documents ? "Показать расходы" : "Открыть входящие документы"}
            </Button>
          </div>
          {documents ? (project || generalExpenses ? <DocumentSources key={generalExpenses ? generalExpenseProject : project?.id} session={session} call={call}>
            <LedgerOperationScreen {...common} generalExpenses={generalExpenses} screen="documents" />
          </DocumentSources>
            : <EmptyState>{projects.length ? "Выберите проект в строке над разделом." : "Добавьте проект в реестре."}</EmptyState>) : <>
            {expenseNotice?.month === month && <Notice tone="info">{expenseNotice.text}</Notice>}
            <LedgerOperationScreen {...common} month={month} screen="expenses" ledger={ledger} showMonth={(id, text) => {
              setExpenseNotice({ month: id, text });
              props.setContext(current => ({ ...current, period: { id, label: monthTitle(id) } }));
            }} />
          </>}
        </div>
      </ExpenseScope></DetailColumn>;
      break;
    }
    case "bank":
      panel = context.client
        ? (catalog?.settlement?.contour === "employment" && scope
          ? <ConnectedPayroll call={call} {...scope} account={catalog.settlement.accountId} currency={catalog.settlement.currency} month={month} />
          : catalog?.settlement && scope
          ? <LedgerOperationScreen client={client} screen="bank" month={month} bankContext={scope} bankAccounts={bankAccounts} invoiceKeys={invoiceKeys} />
          : unavailable("В карточке клиента выберите договор и настройте расчётный счёт."))
        : <>
          <Notice tone="info">Операции прежних счетов отображаются отдельно. Счёт с операциями без подтверждённой привязки нельзя назначить расчётному контуру.</Notice>
          <LegacyAccount known={bankAccounts.length > 0} choose={value => {
            try {
              validateBankKey(value);
              setAccount(value);
              setFormError("");
            } catch {
              setFormError("Введите допустимый идентификатор банковского счёта.");
            }
          }} />
          {bankAccounts.length ? <LedgerOperationScreen {...common} month={month} screen="bank" /> : <EmptyState>Выберите счёт для загрузки выписки.</EmptyState>}
        </>;
      break;
    case "close":
      panel = contract
        ? <WidePage near={near(["month", "invoices", "expenses"])}><MonthChecks key={month} {...props} month={month} contractId={contract.id}>
            {(ready, checks) => <CloseWithCompensations client={client} clientId={contract.clientId} contract={contract} month={month}
              closeAllowed={ready} checks={checks}
              onAction={action => {
                if (action.kind === "invoices") return navigate("invoices");
                if (action.kind !== "task") return;
                if (action.target === "meetings") props.setContext(current => ({ ...current, timeTab: "meetings" }));
                navigate(checkSection(action.target as CheckId));
              }}
              projects={projects.filter(row => row.clientId === contract.clientId).map(row => row.id)}
              projectName={id => projects.find(row => row.id === id)?.name ?? id} />}
          </MonthChecks></WidePage>
        : billingUnavailable();
      break;
    case "invoices":
      panel = (!context.client || contract)
        ? <InvoiceYearPanel client={client} contract={contract} showImported year={invoiceYear ?? Number(month.slice(0, 4))}
          onYear={setInvoiceYear} issuedArchive={records?.archive ?? ""} payable={catalog?.invoices ?? []}
          outgoingNote={contract ? undefined : "Исходящие счета появятся после выбора договора autónomo в строке над разделом."} />
        : billingUnavailable();
      // K1: every invoice of the contract, manual ones on any amount, payments over invoices and the settlements register.
      if (selected && binding && session.scopes.includes("archive")) {
        // The wide dashboard, W3b: the year's invoices stand in the settlements' centre, the neighbours beside them.
        panel = <SettlementsPanel client={client} contract={selected} account={binding.accountId} currency={binding.currency}
          lead={panel} near={near(["month", "expenses"])} />;
      }
      break;
  }

  // The wide dashboard, W8: «Банковская сверка» is a tab of «Финансы» and carries its neighbours.
  if (section === "bank" && session.scopes.includes("archive")) panel = <WidePage near={<Watching activity={activity}>{revision =>
    <FinanceNeighbours call={call} month={month} revision={revision} show={["personal", "subscriptions"]} navigate={navigate} />}</Watching>}>{panel}</WidePage>;

  return <>
    {section === "bank" && catalog?.invoiceConflicts.length ? <Notice tone="warning" label="Счета с неоднозначным номером">
      <p>Сверка недоступна для счетов с неоднозначным номером.</p>
      <ul>{catalog.invoiceConflicts.map(({ archive, year, number }) =>
        <li key={JSON.stringify([archive, year, number])}>№ {number} · {year} · {archive}</li>)}</ul>
    </Notice> : null}
    {!!formError && <Notice tone="error">{formError}</Notice>}
    {panel}
  </>;
}

/** An old account outside settlements, typed by its identifier; behind a button once some account is known. */
function LegacyAccount({ known, choose }: { known: boolean; choose(value: string): void }) {
  const [open, setOpen] = useState(!known);
  if (!open) return <div><Button rank="quiet" onClick={() => setOpen(true)}>Другой счёт</Button></div>;
  return <form className="ledger-legacy-account" onSubmit={event => {
    event.preventDefault();
    choose(String(new FormData(event.currentTarget).get("account") ?? "").trim());
  }}>
    <FieldGrid>
      <Field label="Идентификатор счёта">{control => <input {...control} name="account" required maxLength={256} />}</Field>
    </FieldGrid>
    <div><Button rank="secondary" type="submit">Выбрать счёт</Button></div>
  </form>;
}
