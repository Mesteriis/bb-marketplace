import type { ReactNode } from "react";
import type { CashflowTarget, CashflowView, Envelope, RegionCash, TaxTarget } from "../../core/cashflow/contract.ts";
import { sourceLine } from "../../core/irpf/source.ts";
import { Button } from "../kit/button.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { RowList } from "../kit/row-list.tsx";
import { afterFilingText, balanceOrigin, balanceStatus, coverage, figure, overdueText, quarterRows, quarterText, setAsideText, sourceDay, targetActions, taxMetrics } from "./model.ts";
import "./cashflow.css";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export interface CashflowProps {
  data: Resource<CashflowView>;
  /** Opens the section a figure comes from. */
  navigate(target: CashflowTarget): void;
}

const reasonText = { expense: "расход Ledger", subscription: "подписка autónomo", business: "размечено владельцем", asset: "амортизация", bank_fee: "комиссия банка из оплаты клиента" } as const;

function EnvelopeCard({ envelope, navigate }: { envelope: Envelope; navigate: CashflowProps["navigate"] }) {
  const { target } = envelope;
  return <article className="ledger-cashflow-envelope" data-envelope={envelope.id} aria-label={envelope.title}>
    <h3>{envelope.title}{envelope.review && <span className="ledger-badge" data-tone="warning">оценка</span>}</h3>
    <p className="ledger-cashflow-figure" data-empty={envelope.minor === null || undefined}
      data-tone={envelope.incoming ? "success" : envelope.id === "free" && envelope.minor?.startsWith("-") ? "error" : undefined}>
      {figure(envelope)}
    </p>
    <p className="ledger-overview-muted">{envelope.note}</p>
    {envelope.lines.length > 0 && <dl className="ledger-cashflow-lines">{envelope.lines.map(line =>
      <div key={line.label}><dt>{line.label}</dt><dd>{line.minor === null ? "—" : amount(line.minor, envelope.currency)}</dd></div>)}</dl>}
    {target && <div className="ledger-cashflow-action">
      <Button rank="quiet" aria-label={`${targetActions[target]}: ${envelope.title}`} onClick={() => navigate(target)}>
        {targetActions[target]}
      </Button>
    </div>}
  </article>;
}

function Region({ region, navigate, children }: { region: RegionCash; navigate: CashflowProps["navigate"]; children?: ReactNode }) {
  const others = region.totals.filter(row => row.currency !== region.currency);
  return <section className="ledger-cashflow-region" aria-label={`${region.title} · ${region.currency}`}>
    <header className="ledger-cashflow-head">
      <h2>{region.title}</h2>
      <span className="ledger-overview-muted">{region.currency} · без пересчёта</span>
    </header>
    {region.lines.length
      ? <dl className="ledger-overview-list ledger-cashflow-accounts" aria-label={`Счета · ${region.title}`}>{region.lines.map(line =>
        <div key={`${line.account}:${line.currency}`} data-stale={line.stale || undefined}>
          <dt>{line.title}<small>{balanceStatus(line)}</small>{balanceOrigin(line) && <small>{balanceOrigin(line)}</small>}</dt>
          <dd>{line.minor === null ? "нет данных" : amount(line.minor, line.currency)}</dd>
        </div>)}</dl>
      : <EmptyState>Нет счетов: добавьте счёт и загрузите выписку.</EmptyState>}
    {others.length > 0 && <p className="ledger-overview-muted">
      Отдельно, не пересчитано: {others.map(row => amount(row.minor, row.currency)).join(" · ")}
    </p>}
    <div className="ledger-cashflow-envelopes">
      {region.envelopes.map(envelope => <EnvelopeCard key={envelope.id} envelope={envelope} navigate={navigate} />)}
    </div>
    {region.note && <p className="ledger-overview-muted">{region.note}</p>}
    {children}
  </section>;
}

function Sources({ target }: { target: TaxTarget }) {
  const { income, expenses, payments } = target.sources;
  const shown = (count: number, rows: number) => count > rows ? ` · последние ${rows} из ${count}` : "";
  return <Disclosure label={`Источники: оплаты ${income.count}, расходы ${expenses.count}, платежи ${payments.count}`}>
    <h3 className="ledger-cashflow-subtitle">Оплаты клиентов по сверке{shown(income.count, income.rows.length)}</h3>
    {income.rows.length ? <RowList label="Оплаты клиентов" items={income.rows.map(row => ({
      id: `${row.account}:${row.id}`, title: row.description, detail: `${sourceDay(row.date)} · ${row.accountTitle}`,
      meta: <strong>{amount(row.minor, "EUR")}</strong> }))} /> : <EmptyState>Нет оплат, сверенных со счетами.</EmptyState>}
    <h3 className="ledger-cashflow-subtitle">Расходы autónomo{shown(expenses.count, expenses.rows.length)}</h3>
    {expenses.rows.length ? <RowList label="Расходы autónomo" items={expenses.rows.map(row => ({
      id: `${row.account}:${row.id}`, title: row.description, detail: `${sourceDay(row.date)} · ${row.accountTitle} · ${reasonText[row.reason]}`,
      meta: <strong>{amount(row.minor, "EUR")}</strong> }))} /> : <EmptyState>Нет расходов autónomo.</EmptyState>}
    <h3 className="ledger-cashflow-subtitle">Налоговые платежи{shown(payments.count, payments.rows.length)}</h3>
    {payments.rows.length ? <RowList label="Налоговые платежи" items={payments.rows.map(row => ({
      id: row.id, title: row.label,
      detail: `${sourceDay(row.date)} · ${row.kind === "archive" ? "архив AEAT" : row.kind === "bank"
        ? `выписка, к сроку ${sourceDay(row.deadline ?? row.date)}` : "выписка, не отнесён к 130"}`,
      meta: <strong>{amount(row.minor, "EUR")}</strong> }))} /> : <EmptyState>Нет данных об уплате.</EmptyState>}
  </Disclosure>;
}

function TaxGoal({ view, navigate }: { view: CashflowView; navigate: CashflowProps["navigate"] }) {
  const target = view.taxTarget;
  const aside = view.setAside;
  const metrics = taxMetrics(target);
  return <section className="ledger-overview-card ledger-cashflow-tax" aria-label="Налоговая цель года">
    <h2>Налоговая цель {target.year} <span className="ledger-badge" data-tone="warning">Оценка, ждёт бухгалтера</span></h2>
    <p className="ledger-overview-muted">{target.regime.source}</p>
    <p className="ledger-overview-muted" data-source={target.source}>{sourceLine(target)}</p>
    {target.quarter && <p className="ledger-overview-muted">{quarterText(target.quarter)}</p>}
    <Metrics label={`Налоговая цель ${target.year} · EUR`} items={metrics} />
    {aside && aside.reservedMinor !== null && (aside.neededMinor !== "0" || aside.overdueMinor !== "0") && <div className="ledger-cashflow-coverage">
      <progress max={100} value={coverage(aside) ?? 0} aria-label="Покрытие налогов: отложено из нужного" />
      <p className="ledger-overview-muted">
        Отложено {amount(aside.reservedMinor, "EUR")} из {amount((BigInt(aside.neededMinor) + BigInt(aside.overdueMinor)).toString(), "EUR")} на счёте autónomo · {coverage(aside)} %
      </p>
    </div>}
    {target.otherPaidMinor !== "0" && <p className="ledger-overview-muted">
      Другие налоговые платежи, не отнесены к 130: {amount(target.otherPaidMinor, "EUR")}
    </p>}
    {afterFilingText(target).map(line => <p key={line} className="ledger-overview-muted" data-after-filing>{line}</p>)}
    {target.notes.map(note => <Notice key={note} tone="warning">{note}</Notice>)}
    <Disclosure label="Кварталы модели 130">
      <RowList label="Кварталы модели 130" items={quarterRows(target.year, target.quarters).map(row => ({
        id: row.id, title: row.title, detail: row.detail, meta: <strong>{row.value}</strong> }))} />
    </Disclosure>
    <Sources target={target} />
    <Disclosure label="Допущения расчёта">
      <ul className="ledger-cashflow-assumptions">{target.assumptions.map(text => <li key={text}>{text}</li>)}</ul>
    </Disclosure>
    <div className="ledger-overview-actions">
      <Button rank="quiet" onClick={() => navigate("personal")}>К личным финансам</Button>
      <Button rank="quiet" onClick={() => navigate("tax")}>К налоговому планированию</Button>
    </div>
  </section>;
}

/** «Кешфлоу»: Spain and Russia side by side in their own currencies, never added up, and the year's tax target of Spain. */
export function Cashflow({ data, navigate }: CashflowProps) {
  if (data.status === "loading") return <p role="status" className="ledger-overview-muted">Загрузка денег по счетам…</p>;
  if (data.status === "error") return <Notice tone="error" label="Кешфлоу">{data.message}</Notice>;
  const view = data.value;
  return <section className="ledger-cashflow" aria-label="Деньги по регионам">
    <div className="ledger-cashflow-regions">
      <Region region={view.spain} navigate={navigate}>
        {view.setAside && overdueText(view.setAside) && <Notice tone="warning" urgent>{overdueText(view.setAside)}</Notice>}
        {view.setAside && <p className="ledger-cashflow-aside">{setAsideText(view.setAside)}
          <span className="ledger-badge" data-tone="warning">оценка</span></p>}
        <TaxGoal view={view} navigate={navigate} />
      </Region>
      <Region region={view.russia} navigate={navigate} />
    </div>
  </section>;
}
