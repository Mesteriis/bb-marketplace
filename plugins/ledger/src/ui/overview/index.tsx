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
  /** `month`: the month the followed row is about. */
  navigate(target: OverviewTarget | "history", month?: string): void;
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

/** The last five events with a link to the whole history. */
export function RecentEvents({ events, onHistory }: { events: Resource<readonly OverviewEvent[]>; onHistory(): void }) {
  return <Card title="Последние события" action={<Button rank="quiet" onClick={onHistory}>Вся история</Button>}>
    {loading(events, list => list.length
      ? <RowList label="Последние события" items={list.slice(0, 5).map(event => ({ id: event.id, title: event.title, detail: event.detail }))} />
      : <EmptyState>Пока нет событий.</EmptyState>)}
  </Card>;
}

/** «Обзор» of one contract's month: figures, money by month, what waits, and the month's side facts. */
export function Overview(props: OverviewProps) {
  const { summary, month, navigate } = props;
  const monthText = monthTitle(month).toLowerCase();
  if (summary.status !== "ready") return <div className="ledger-overview"><p className="ledger-overview-subtitle">{props.subtitle}</p>
    {loading(summary, () => null, "Загрузка обзора…")}</div>;
  const value = summary.value;
  const rows = pendingRows(value, { account: props.account, month, today: props.today, unpaid: props.unpaid, taxDates: props.taxDates });
  const primary = primaryRow(rows);
  const received = value.months.at(-1)?.receivedMinor ?? "0";
  const waiting = value.bank.find(row => row.month === month);
  return <div className="ledger-overview">
    <p className="ledger-overview-subtitle">{props.subtitle}</p>
    <div className="ledger-overview-grid">
      <div className="ledger-overview-main">
        <Metrics label={`Итоги месяца · ${value.currency}`} items={metrics(value)} />
        {generalLine(value) && <p className="ledger-overview-muted">{generalLine(value)}</p>}
        <BarChart title="Движение денег" caption={`Поступления и расходы по месяцам, ${value.currency}`}
          series={[{ id: "received", label: "Поступления" }, { id: "spent", label: "Расходы" }]}
          groups={chartGroups(value)} tick={minor => amount(minor, value.currency, 2).replace(/,00(?= )/, "")}
          empty="За эти месяцы нет поступлений и расходов." />
        <Card title="Ближайшие сверки" action={primary &&
          <Button rank="primary" onClick={() => navigate(primary.target, primary.month)}>{primary.label}</Button>}>
          <p className="ledger-overview-muted">Ожидает действия, по данным на {props.today.split("-").reverse().join(".")}</p>
          {rows.length ? <RowList label="Ближайшие сверки" items={rows.map(row => ({
            id: row.id, title: row.title, detail: row.detail,
            meta: row.value && <><strong>{row.value}</strong><br />{row.status}</>,
            action: { label: "Открыть", accessibleName: `${targetAction(row.target)}: ${row.title}, ${row.detail}`, onClick: () => navigate(row.target, row.month) },
          }))} /> : <EmptyState>Ничего не ждёт сверки.</EmptyState>}
        </Card>
      </div>
      <aside className="ledger-overview-side" aria-label="Месяц в деталях">
        <Card title={`Подтверждено · ${monthText}`}>
          <p className="ledger-overview-figure">
            <strong>{amount(received, value.currency)}</strong>
            {waiting
              ? <span className="ledger-badge" data-tone="warning">Ждут сверки: {waiting.count}</span>
              : <span className="ledger-badge" data-tone="success">Подтверждено</span>}
          </p>
        </Card>
        {props.hours && <Card title="Часы месяца">{loading(props.hours, hours => <>
          <p className="ledger-overview-figure"><strong>{hours.total}</strong></p>
          {hours.projects.length > 0 && <dl className="ledger-overview-list">{hours.projects.map(project =>
            <div key={project.id}><dt>{project.name}</dt><dd>{project.time}</dd></div>)}</dl>}
        </>)}</Card>}
        {props.events && <RecentEvents events={props.events} onHistory={() => navigate("history")} />}
      </aside>
    </div>
  </div>;
}
