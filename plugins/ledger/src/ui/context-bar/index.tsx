import { MonthSwitcher } from "../kit/month-switcher.tsx";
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
  projects: readonly ContextOption[];
  projectId?: string;
  onProject(id: string): void;
  month: string;
  onMonth(month: string): void;
  /** Reread the registry when the owner opens the client list, so a client added a moment ago is there. */
  onRefresh?(): void;
}

/** One row above every section: client · contract · account · project · settlement month. */
export function ContextBar(props: ContextBarProps) {
  const { clients, clientId, contracts, contractId, account, contour, unconfigured, projects, projectId, month } = props;
  const contract = contracts.find(item => item.id === contractId);
  return <section className="ledger-context-bar" aria-label="Контекст расчётов">
    <label className="ledger-context-item">
      <span>Клиент</span>
      <select value={clientId ?? ""} onFocus={props.onRefresh} onChange={event => props.onClient(event.currentTarget.value)}>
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
      : contract && <div className="ledger-context-item"><span>Договор</span><strong>{contract.label}</strong></div>)}
    {account && <div className="ledger-context-item"><span>Счёт</span><strong>{account}</strong></div>}
    {contour && <div className="ledger-context-item"><span>Контур</span><strong><span className="ledger-badge">{contour}</span></strong></div>}
    {unconfigured && <div className="ledger-context-item"><span>Счёт</span>
      <strong><span className="ledger-badge" data-tone="warning">Расчёты не настроены</span></strong></div>}
    {clientId && projects.length > 0 && <label className="ledger-context-item">
      <span>Проект</span>
      <select value={projectId ?? ""} onChange={event => props.onProject(event.currentTarget.value)}>
        <option value="">Все проекты</option>
        {projects.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </label>}
    <div className="ledger-context-month"><MonthSwitcher month={month} onChange={props.onMonth} /></div>
  </section>;
}
