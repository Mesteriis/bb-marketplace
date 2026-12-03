import { useMemo, useRef, useState } from "react";
import { z } from "zod";
import { quarterRpcSchemas, type QuarterRequest } from "../../../core/export/model.ts";
import { reportingSelection, taxpayerProjects } from "../../../core/workspace/taxpayers.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { ArchivedQuarters, PeriodForm } from "../../../ui/reporting/index.tsx";
import { EmptyState } from "../../../ui/kit/empty-state.tsx";
import { Field } from "../../../ui/kit/field.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";
import { QuarterExportPanel, TaxArchivePanel, TaxPlanningPanel } from "../finance-screens/index.ts";
import { downloadFinanceFile, useFinanceData } from "../finance-screens/resource.ts";
import { sessionSettlements } from "./context-bar.tsx";
import { reportingSchema } from "./reporting-contract.ts";
import type { LedgerClient, LedgerScreenProps } from "./index.ts";

type Section = "tax" | "quarter" | "archive";
type Props = LedgerScreenProps & { client: LedgerClient; section: Section };
const quarterOf = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);

/**
 * Tax planning, the quarterly package and the AEAT archive belong to the business chosen in the context bar, the
 * taxpayer: whatever client is chosen, they read the taxpayer through its own autónomo contract (or with no selection
 * for a taxpayer without settlements), as the server requires.
 */
export function TaxpayerScreen(props: Props) {
  const { call, session, context } = props;
  const { data } = useFinanceData(async () => {
    const loaded = session.scopes.includes("registry") ? await sessionSettlements(session, call) : undefined;
    // A taxpayer with autónomo settlements is answered through one of its contracts; one without them, with no selection.
    const selection = loaded && context.business ? reportingSelection(loaded.catalog, loaded.settlements, context.business.id) : undefined;
    const reporting = session.scopes.includes("archive")
      ? reportingSchema.parse(await call("workspace.reporting", selection ?? {})) : undefined;
    return { loaded, reporting, selection };
  });
  if (data.status === "loading") return <p role="status">Загрузка данных Ledger…</p>;
  if (data.status === "error") return <Notice tone="error">Не удалось загрузить данные Ledger.</Notice>;
  if (!data.value.reporting) return <EmptyState>Отчётность доступна с доступом к архиву Ledger.</EmptyState>;
  const business = context.business?.id;
  if (!business) return <EmptyState>Выберите предпринимателя в строке над разделом: отчётность ведётся по налогоплательщику.</EmptyState>;
  const { loaded, reporting, selection } = data.value;
  // Tax planning matches payments on the settlement account of that contract, or on the accounts outside settlements.
  const accounts = reporting.accounts;
  const projects = loaded ? taxpayerProjects(loaded.catalog, loaded.settlements, business) : [];
  const month = context.period?.id ?? civilDay(new Date(), loaded?.catalog.timeZone ?? "Europe/Moscow").slice(0, 7);
  return <Reporting key={business} {...props} taxpayerId={business} selection={selection} month={month} accounts={accounts} projects={projects} reporting={reporting} />;
}

function Reporting({ client, call, navigate, section, taxpayerId, selection, month, accounts, projects, reporting }: Props & {
  taxpayerId: string; selection?: { clientId: string; contractId: string }; month: string; accounts: readonly string[]; projects: readonly { id: string; label: string; accounts: readonly string[] }[];
  reporting: z.output<typeof reportingSchema>;
}) {
  const year = Number(month.slice(0, 4));
  const [projectId, setProjectId] = useState("");
  const [packageAccount, setPackageAccount] = useState("");
  const [periodId, setPeriodId] = useState("");
  const [created, setCreated] = useState<z.output<typeof reportingSchema>["periods"]>([]);
  switch (section) {
    case "tax": {
      const dates = [...new Set(reporting.taxDates.filter(row => row.taxpayerId === taxpayerId && row.on.startsWith(`${year}-`)).map(row => row.on))].sort();
      return dates.length
        ? <TaxPlanningPanel client={client} taxpayerId={taxpayerId} bankAccounts={accounts} context={selection} periods={dates.map(on => ({ on, label: on.split("-").reverse().join(".") }))} />
        : <EmptyState>За {year} год у предпринимателя нет подтверждённых налоговых периодов. Сроки берутся из налоговых снимков в серверной настройке Ledger
          (раздел «Серверные переменные» в настройках плагина).</EmptyState>;
    }
    case "quarter": {
      const project = projects.find(row => row.id === projectId) ?? (projects.length === 1 ? projects[0] : undefined);
      // The package takes at most one account: the settlement account of the project's contract, as with a chosen contract.
      const account = project?.accounts.find(row => row === packageAccount) ?? (project?.accounts.length === 1 ? project.accounts[0] : undefined);
      return <div className="ledger-reporting">
        {projects.length > 1 && <Field label="Проект пакета">{control => <select {...control} value={project?.id ?? ""} onChange={event => setProjectId(event.currentTarget.value)}>
          <option value="">Выберите проект</option>
          {projects.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
        </select>}</Field>}
        {project && project.accounts.length > 1 && <Field label="Расчётный счёт пакета">{control =>
          <select {...control} value={account ?? ""} onChange={event => setPackageAccount(event.currentTarget.value)}>
            <option value="">Выберите счёт</option>
            {project.accounts.map(row => <option key={row} value={row}>{row}</option>)}
          </select>}</Field>}
        {project && account
          ? <SelectedQuarter client={client} openArchive={() => navigate("archive")} input={{
            projectId: project.id, taxpayerId, year, quarter: quarterOf.parse(Math.ceil(Number(month.slice(5)) / 3)), accounts: [account], questions: [],
          }} />
          : project || projects.length ? null : <EmptyState>У предпринимателя нет проектов по договорам autónomo: пакет собирается по проекту, счета которого входят в квартал.</EmptyState>}
      </div>;
    }
    case "archive": {
      const periods = [...reporting.periods, ...created].filter(row => row.kind === "period" && row.taxpayerId === taxpayerId);
      const ofYear = periods.filter(row => row.kind === "period" && row.year === year);
      const selected = ofYear.find(row => row.id === periodId) ?? ofYear[0];
      return <div className="ledger-reporting">
        <ArchivedQuarters taxpayerId={taxpayerId} openQuarter={() => navigate("quarter")}
          load={async () => quarterRpcSchemas["export.listArchivedQuarters"].output.parse(await call("export.listArchivedQuarters", {}))}
          open={async id => {
            const file = quarterRpcSchemas["export.readQuarter"].output.parse(await call("export.readQuarter", { id, format: "zip" }));
            if (!file || file.metadata.id !== id) throw new Error("Сохранённая версия пакета недоступна.");
            const { year, quarter, version } = file.metadata;
            downloadFinanceFile(`gestoria-${year}-Q${quarter}-v${version}.zip`, file.contentBase64, "application/zip");
          }} />
        <PeriodForm taxpayerId={taxpayerId} year={year} periods={ofYear.flatMap(row => row.kind === "period" ? [row] : [])}
          selectedId={selected?.id} onSelect={setPeriodId}
          create={async input => {
            const id = crypto.randomUUID();
            await call("taxArchive.add", { kind: "period", id, ...input });
            setCreated(current => [...current, { kind: "period", id, ...input }]);
            setPeriodId(id);
          }} />
        {selected?.kind === "period"
          ? <TaxArchivePanel client={client} periodId={selected.id} taxpayerId={selected.taxpayerId} />
          : <EmptyState>За {year} год в архиве AEAT нет периодов этого предпринимателя.</EmptyState>}
      </div>;
    }
  }
}

function SelectedQuarter({ client, input, openArchive }: { client: LedgerClient; input: Omit<QuarterRequest, "id">; openArchive(): void }) {
  const requests = useRef(new Map<string, string>());
  const key = JSON.stringify(input);
  let id = requests.current.get(key);
  if (!id) {
    id = crypto.randomUUID();
    requests.current.set(key, id);
  }
  const request = useMemo(() => ({ ...input, id: id! }), [key, id]);
  return <QuarterExportPanel client={client} request={request} openArchive={openArchive} />;
}
