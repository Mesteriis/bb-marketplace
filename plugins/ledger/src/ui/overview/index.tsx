import { currencyPlaces } from "../../core/money.ts";
import type { ReactNode } from "react";
import type { OverviewSummary } from "../../core/workspace/overview.ts";
import { BarChart } from "../kit/bar-chart.tsx";
import { Button } from "../kit/button.tsx";
import { monthTitle } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { RowList } from "../kit/row-list.tsx";
import { chartGroups, generalLine, metrics, pendingRows, primaryRow, targetAction, type OverviewTarget } from "./model.ts";
import type { RadarHeaderView } from "../../core/radar/contract.ts";
import { radarSummaryLine } from "../radar/model.ts";
import "./overview.css";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type OverviewEvent = { id: string; title: string; detail: string };
export type OverviewHours = { total: string; projects: readonly { id: string; name: string; time: string }[] };

export interface OverviewProps {
  /** «Клиент · Договор · EUR» from the shared context bar. */
  subtitle: string;
  month: string;
  /** Today in the registry's time zone, for tax dates. */
  today: string;
  account: string;
  summary: Resource<OverviewSummary>;
  unpaid?: { unpaid: number; partial: number } | null;
  taxDates?: readonly string[];
  /** Absent without the time scope. */
  hours?: Resource<OverviewHours>;
  events?: Resource<readonly OverviewEvent[]>;
  /** The radar's summary; absent without the archive right. */
  radar?: Resource<{ header: RadarHeaderView }>;
  /** Reads the month's hours again (they are kept for the session otherwise). */
  onRefreshHours?(): void;
  /** `month`: the month the followed row is about. */
  navigate(target: OverviewTarget | "history" | "radar", month?: string): void;
}

function Card({ title, label, children, action }: { title: string; label?: string; children: ReactNode; action?: ReactNode }) {
  return <section className="ledger-overview-card" aria-label={label ?? title}>
    <h2>{title}</h2>
    {children}
    {action && <div className="ledger-overview-actions">{action}</div>}
  </section>;
}

function loading<T>(data: Resource<T> | undefined, render: (value: T) => ReactNode, text = "Загрузка…") {
  if (!data || data.status === "loading") return <p role="status" className="ledger-overview-muted">{text}</p>;
  if (data.status === "error") return <Notice tone="error">{data.message}</Notice>;
  return render(data.value);
}

/** «Фискальный радар» in one line: the radar's own summary (its threads are hidden in BB; the owner reads it here). */
export function RadarCard({ summary, onOpen }: { summary: Resource<{ header: RadarHeaderView }>; onOpen(): void }) {
  return <Card title="Фискальный радар" action={<Button rank="quiet" onClick={onOpen}>Открыть радар</Button>}>
    {loading(summary, value => <p className="ledger-overview-muted">{radarSummaryLine(value.header)}</p>)}
  </Card>;
}

/** The last five events with a link to the whole history. */
export function RecentEvents({ events, onHistory }: { events: Resource<readonly OverviewEvent[]>; onHistory(): void }) {
  return <Card title="Последние события" action={<Button rank="quiet" onClick={onHistory}>Вся история</Button>}>
    {loading(events, list => list.length
      ? <RowList label="Последние события" items={list.slice(0, 5).map(event => ({ id: event.id, title: event.title, detail: event.detail }))} />
      : <EmptyState>Пока нет событий.</EmptyState>)}
  </Card>;
}

/** «Обзор» of one contract's month: figures, money by month, what waits, and the month's side facts. Each block
 * shows or fails on its own: the side cards do not wait for the summary, and a failed part names itself in place. */
export function Overview(props: OverviewProps) {
  const { summary, month, navigate } = props;
  const monthText = monthTitle(month).toLowerCase();
  const value = summary.status === "ready" ? summary.value : undefined;
  const problem = (part: OverviewSummary["problems"][number]["part"]) => value?.problems.find(row => row.part === part)?.message;
  const pendingProblems = (value?.problems ?? []).filter(row => row.part !== "money");

  function main(value: OverviewSummary) {
    const rows = pendingRows(value, { account: props.account, month, today: props.today, unpaid: props.unpaid, taxDates: props.taxDates });
    const primary = primaryRow(rows);
    return <>
      {problem("money") ? <Notice tone="error" label="Поступления и расходы">{problem("money")}</Notice> : <>
        <Metrics label={`Итоги месяца · ${value.currency}`} items={metrics(value)} />
        {generalLine(value) && <p className="ledger-overview-muted">{generalLine(value)}</p>}
        <BarChart title="Движение денег" caption={`Поступления и расходы по месяцам, ${value.currency}`}
          series={[{ id: "received", label: "Поступления" }, { id: "spent", label: "Расходы" }]}
          groups={chartGroups(value)} tick={minor => amount(minor, value.currency, 2).replace(/,00(?=\u00a0)/, "")}
          empty="За эти месяцы нет поступлений и расходов." />
      </>}
      <Card title="Ближайшие сверки" action={primary &&
        <Button rank="primary" onClick={() => navigate(primary.target, primary.month)}>{primary.label}</Button>}>
        <p className="ledger-overview-muted">Ожидает действия, по данным на {props.today.split("-").reverse().join(".")}</p>
        {pendingProblems.map(row => <Notice key={row.part} tone="warning">{row.message}</Notice>)}
        {rows.length ? <RowList label="Ближайшие сверки" items={rows.map(row => ({
          id: row.id, title: row.title, detail: row.detail,
          meta: row.value && <><strong>{row.value}</strong><br />{row.status}</>,
          action: { label: "Открыть", accessibleName: `${targetAction(row.target)}: ${row.title}, ${row.detail}`, onClick: () => navigate(row.target, row.month) },
        }))} /> : <EmptyState>Ничего не ждёт сверки.</EmptyState>}
      </Card>
    </>;
  }

  const waiting = value?.bank.find(row => row.month === month);
  return <div className="ledger-overview">
    <p className="ledger-overview-subtitle">{props.subtitle}</p>
    <div className="ledger-overview-grid">
      <div className="ledger-overview-main">{loading(summary, main, "Загрузка обзора…")}</div>
      <aside className="ledger-overview-side" aria-label="Месяц в деталях">
        {value && !problem("money") && <Card title={`Подтверждено · ${monthText}`}>
          <p className="ledger-overview-figure">
            <strong>{amount(value.months.at(-1)?.receivedMinor ?? "0", value.currency)}</strong>
            {waiting
              ? <span className="ledger-badge" data-tone="warning">Ждут сверки: {waiting.count}</span>
              : !problem("bank") && <span className="ledger-badge" data-tone="success">Подтверждено</span>}
          </p>
        </Card>}
        {value?.compensation && value.compensation.due.length > 0 && <Card title="К компенсации"
          action={<Button rank="quiet" onClick={() => navigate("compensation")}>Открыть траты</Button>}>
          <p className="ledger-overview-muted">{value.compensation.client}</p>
          <p className="ledger-overview-figure">{value.compensation.due.map(row =>
            <strong key={row.currency}>{amount(row.minor, row.currency, currencyPlaces(row.currency))}</strong>)}</p>
        </Card>}
        {(value?.receivableWarning || value?.receivable?.some(row => row.minor !== "0")) && <Card title="Взаиморасчёты"
          action={<Button rank="quiet" onClick={() => navigate("invoices")}>Открыть счета</Button>}>
          {value.receivableWarning && <Notice tone="warning" label="Взаиморасчёты не сверены"><p>{value.receivableWarning}</p></Notice>}
          <p className="ledger-overview-muted">Долг клиента по договору</p>
          <p className="ledger-overview-figure">{(value.receivable ?? []).filter(row => row.minor !== "0").map(row =>
            <strong key={row.currency}>{row.minor.startsWith("-") ? `Аванс ${amount(row.minor.slice(1), row.currency, currencyPlaces(row.currency))}`
              : amount(row.minor, row.currency, currencyPlaces(row.currency))}</strong>)}</p>
        </Card>}
        {props.hours && <Card title="Часы месяца" action={props.onRefreshHours &&
          <Button rank="quiet" onClick={props.onRefreshHours}>Обновить часы</Button>}>{loading(props.hours, hours => <>
          <p className="ledger-overview-figure"><strong>{hours.total}</strong></p>
          {hours.projects.length > 0 && <dl className="ledger-overview-list">{hours.projects.map(project =>
            <div key={project.id}><dt>{project.name}</dt><dd>{project.time}</dd></div>)}</dl>}
        </>)}</Card>}
        {props.radar && <RadarCard summary={props.radar} onOpen={() => navigate("radar")} />}
        {props.events && <RecentEvents events={props.events} onHistory={() => navigate("history")} />}
      </aside>
    </div>
  </div>;
}
