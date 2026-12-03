import { MonthSwitcher } from "../kit/month-switcher.tsx";
import { QuarterSwitcher } from "../kit/quarter-switcher.tsx";
import { YearSwitcher } from "../kit/year-switcher.tsx";
import { Notice } from "../kit/notice.tsx";
import "./context-bar.css";

export interface ContextOption {
  id: string;
  label: string;
}

export interface ContextBarProps {
  clients: readonly ContextOption[];
  clientId?: string;
  onClient(id: string): void;
  contracts: readonly ContextOption[];
  contractId?: string;
  onContract(id: string): void;
  /** `счёт · валюта` of the chosen contract. */
  account?: string;
  /** «Autónomo» or «Трудовой договор»; `unconfigured` marks a chosen contract without settlement. */
  contour?: string;
  unconfigured?: boolean;
  /** The chosen client's projects, or every project when no client is chosen. */
  projects: readonly ContextOption[];
  projectId?: string;
  /** The empty choice: «Все проекты», «Выберите проект», or none when there is one project to work with. */
  projectPrompt?: string;
  onProject(id: string): void;
  month: string;
  onMonth(month: string): void;
  /** Sections that work by quarter or year page by them; the month id keeps the choice for the other sections. */
  period?: "month" | "quarter" | "year";
  /** Reporting sections belong to a business: the bar asks for the taxpayer instead of client, contract and project. */
  taxpayers?: { options: readonly ContextOption[]; id?: string; onChange(id: string): void };
  /** What the bar could not read, e.g. one contract's settlement. */
  problems?: readonly string[];
}

function Value({ label, children }: { label: string; children: React.ReactNode }) {
  return <dl className="ledger-context-item"><dt>{label}</dt><dd>{children}</dd></dl>;
}

/** One row above every section: client · contract · account · project · settlement month. */
export function ContextBar(props: ContextBarProps) {
  const { clients, clientId, contracts, contractId, account, contour, unconfigured, projects, projectId, projectPrompt, month, taxpayers } = props;
  const contract = contracts.find(item => item.id === contractId);
  const period = props.period === "quarter" ? <QuarterSwitcher month={month} onChange={props.onMonth} />
    : props.period === "year" ? <YearSwitcher label="Год отчётности" year={Number(month.slice(0, 4))}
      onChange={year => props.onMonth(`${year}${month.slice(4)}`)} />
    : <MonthSwitcher month={month} onChange={props.onMonth} />;
  return <section className="ledger-context-bar" aria-label="Контекст расчётов">
    <div className="ledger-context-fields">
      {taxpayers ? <div className="ledger-context-items">
        {taxpayers.options.length === 1
          ? <Value label="Предприниматель">{taxpayers.options[0].label}</Value>
          : <label className="ledger-context-item">
            <span>Предприниматель</span>
            <select value={taxpayers.id ?? ""} onChange={event => taxpayers.onChange(event.currentTarget.value)}>
              <option value="">Выберите предпринимателя</option>
              {taxpayers.options.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>}
      </div> : <div className="ledger-context-items">
      <label className="ledger-context-item">
        <span>Клиент</span>
        <select value={clientId ?? ""} onChange={event => props.onClient(event.currentTarget.value)}>
          <option value="">Все клиенты</option>
          {clients.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      {clientId && (contracts.length > 1
        ? <label className="ledger-context-item">
          <span>Договор</span>
          <select value={contractId ?? ""} onChange={event => props.onContract(event.currentTarget.value)}>
            <option value="">Выберите договор</option>
            {contracts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        : contract && <Value label="Договор">{contract.label}</Value>)}
      {account && <Value label="Счёт">{account}</Value>}
      {contour && <Value label="Контур"><span className="ledger-badge">{contour}</span></Value>}
      {unconfigured && <Value label="Счёт"><span className="ledger-badge" data-tone="warning">Расчёты не настроены</span></Value>}
      {projects.length > 0 && <label className="ledger-context-item">
        <span>Проект</span>
        <select value={projectId ?? ""} onChange={event => props.onProject(event.currentTarget.value)}>
          {projectPrompt !== undefined && <option value="">{projectPrompt}</option>}
          {projects.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>}
      </div>}
      <div className="ledger-context-month">{period}</div>
    </div>
    {props.problems && props.problems.length > 0 && <Notice tone="error" label="Строка контекста неполная">
      <ul>{props.problems.map(problem => <li key={problem}>{problem}</li>)}</ul>
    </Notice>}
  </section>;
}
