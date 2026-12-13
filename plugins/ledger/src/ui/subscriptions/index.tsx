import { useState, type ReactNode } from "react";
import type { Category } from "../../core/personal/categories.ts";
import type { PersonalOperation } from "../../core/personal/contract.ts";
import type { ApplyPreview, ManualInput, SubscriptionChange, SubscriptionFilter, SubscriptionOperation }
  from "../../core/subscriptions/contract.ts";
import type { Forecast } from "../../core/subscriptions/forecast.ts";
import type { SubscriptionState, SubscriptionView } from "../../core/subscriptions/model.ts";
import { useUndoOffer } from "../kit/undo-bar.tsx";
import { Button } from "../kit/button.tsx";
import { DetailColumn } from "../kit/detail-column.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { formatDay } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { useAction } from "../expense-reconciliation/controls.ts";
import type { Data } from "../personal/index.tsx";
import { categoryName } from "../personal/model.ts";
import { SubscriptionCard } from "./card.tsx";
import { ManualPanel } from "./manual.tsx";
import { clientName, expectedText, periodLabels, regionTitles, riseText, stateLabels, subscriptionSphereLabels, type ClientChoice }
  from "./model.ts";
import "./subscriptions.css";

export type SubscriptionList = { today: string; rows: readonly SubscriptionView[]; upcoming: Forecast; clients: readonly ClientChoice[] };
export type SubscriptionCardData = {
  subscription: SubscriptionView; operations: readonly SubscriptionOperation[];
  template: { minMinor?: string; maxMinor?: string; day?: { day: number; tolerance: number } } | null;
};
export type AccountChoice = { id: string; title: string; region: "ES" | "RU" };

export interface SubscriptionsScreenProps {
  /** The neighbouring tabs in a short form: they stand in the column of the opened subscription (the wide dashboard, W8). */
  near?: ReactNode;
  filter: SubscriptionFilter;
  setFilter(filter: SubscriptionFilter): void;
  list: Data<SubscriptionList>;
  categories: Data<readonly Category[]>;
  accounts: readonly AccountChoice[];
  card(id: string): Promise<SubscriptionCardData>;
  /** «Найти и добавить вручную»: operations whose description holds the text. */
  search(text: string): Promise<readonly PersonalOperation[]>;
  create(input: Omit<ManualInput, "id">): Promise<void>;
  update(change: SubscriptionChange): Promise<void>;
  merge(id: string, other: string): Promise<void>;
  unmerge(id: string, part: string): Promise<void>;
  hide(id: string, hidden: boolean): Promise<void>;
  /** «Да, подписка» for one «Похоже на подписку»; `false` takes it back. */
  confirm(id: string, confirmed?: boolean): Promise<void>;
  cancel(id: string, date: string | null): Promise<void>;
  previewApply(id: string, overwriteManual: boolean): Promise<ApplyPreview>;
  apply(id: string, token: string, overwriteManual: boolean): Promise<number>;
}

const columns = [
  { key: "title", label: "Подписка" }, { key: "sphere", label: "Сфера" }, { key: "category", label: "Категория" },
  { key: "period", label: "Период" }, { key: "last", label: "Последняя", align: "end" as const },
  { key: "expected", label: "Ожидаемая", align: "end" as const }, { key: "next", label: "Следующая" },
  { key: "state", label: "Состояние" }, { key: "action", label: "Действия", align: "end" as const },
];

/** «Подписки»: what the owner's debits repeat, Spain and Russia apart, with the next 30 days on top. */
export function SubscriptionsScreen(props: SubscriptionsScreenProps) {
  const { list, filter } = props;
  const [adding, setAdding] = useState(false);
  return <section className="ledger-subscriptions" aria-label="Подписки">
    <p className="ledger-subscriptions-note">Подписки найдены по повторяющимся списаниям всех счетов владельца. Испания и
      Россия считаются отдельно, валюты не пересчитываются. Ваши правки не меняются при пересчёте.</p>
    <Toolbar {...props} adding={adding} toggleAdding={() => setAdding(value => !value)} />
    {adding && <ManualPanel {...props} clients={list.status === "ready" ? list.value.clients : []} close={() => setAdding(false)} />}
    {list.status === "loading" && <p role="status">Загрузка подписок…</p>}
    {list.status === "error" && <Notice tone="error">{list.message}</Notice>}
    {/* The wide dashboard, W7: on a wide screen the opened subscription's card stands in a column beside the tables. */}
    {list.status === "ready" && <DetailColumn label="Выбранная подписка"
      hint="Нажмите «Открыть» в строке подписки: здесь встанут её списания, сфера и действия." near={props.near}>
      {!filter.hidden && <Upcoming forecast={list.value.upcoming} />}
      {!filter.hidden && <Review {...props} rows={list.value.rows.filter(row => row.confidence === "medium")} />}
      <div className="ledger-subscriptions-regions">
        {(["ES", "RU"] as const).map(region => <RegionBlock key={region} {...props} region={region} rows={list.value} />)}
      </div>
    </DetailColumn>}
  </section>;
}

function Toolbar({ filter, setFilter, adding, toggleAdding }: SubscriptionsScreenProps & { adding: boolean; toggleAdding(): void }) {
  const set = (change: Partial<SubscriptionFilter>) => {
    const next: SubscriptionFilter = { ...filter, ...change };
    for (const key of Object.keys(next) as (keyof SubscriptionFilter)[]) if (next[key] === undefined) delete next[key];
    setFilter(next);
  };
  return <div className="ledger-subscriptions-toolbar">
    <form className="ledger-subscriptions-filters" role="search" aria-label="Фильтры подписок" onSubmit={event => event.preventDefault()}>
      <FieldGrid>
        <Field label="Сфера">{control => <select {...control} value={filter.sphere ?? ""}
          onChange={event => set({ sphere: (event.target.value || undefined) as SubscriptionFilter["sphere"] })}>
          <option value="">Все сферы</option>
          <option value="personal">{subscriptionSphereLabels.personal}</option>
          <option value="business">{subscriptionSphereLabels.business}</option>
        </select>}</Field>
        <Field label="Состояние">{control => <select {...control} value={filter.state ?? ""}
          onChange={event => set({ state: (event.target.value || undefined) as SubscriptionState | undefined })}>
          <option value="">Все</option>
          {(Object.keys(stateLabels) as SubscriptionState[]).map(value => <option key={value} value={value}>{stateLabels[value]}</option>)}
        </select>}</Field>
        <Field label="Показать">{control => <select {...control} value={filter.hidden ? "hidden" : ""}
          onChange={event => set({ hidden: event.target.value === "hidden" || undefined })}>
          <option value="">Подписки</option>
          <option value="hidden">Отмеченные «Это не подписка»</option>
        </select>}</Field>
      </FieldGrid>
    </form>
    <Button rank="primary" aria-expanded={adding} onClick={toggleAdding}>Найти и добавить вручную</Button>
  </div>;
}

function Upcoming({ forecast }: { forecast: Forecast }) {
  return <section className="ledger-subscriptions-upcoming" aria-label="В ближайшие 30 дней">
    <h2>В ближайшие 30 дней</h2>
    {forecast.totals.length
      ? <div className="ledger-subscriptions-regions">
        {(["ES", "RU"] as const).map(region => {
          const totals = forecast.totals.filter(row => row.region === region);
          if (!totals.length) return null;
          return <Metrics key={region} label={`Ожидаемые списания · ${regionTitles[region]}`} items={totals.map(row => ({
            id: `${row.currency}:${row.sphere}`, label: `${regionTitles[region]} · ${subscriptionSphereLabels[row.sphere]}`,
            value: amount(row.minor, row.currency),
            note: `списаний: ${row.count}${row.reimbursableMinor !== "0" ? ` · к возмещению ${amount(row.reimbursableMinor, row.currency)}` : ""}`,
          }))} />;
        })}
      </div>
      : <EmptyState>Списаний по подпискам до {formatDay(forecast.to)} не ожидается.</EmptyState>}
    {forecast.doubtful.length > 0 && <p className="ledger-subscriptions-muted" role="note" aria-label="Под вопросом">
      Под вопросом (возможно отменены, в итог не входят): {forecast.doubtful.map(row =>
        `${regionTitles[row.region]} · ${subscriptionSphereLabels[row.sphere]} ${amount(row.minor, row.currency)} (${row.count})`).join("; ")}.
    </p>}
  </section>;
}

/** «Проверьте»: charges that look like a subscription; the owner says yes or no, they stay out of the forecast till then. */
function Review({ rows, confirm, hide }: SubscriptionsScreenProps & { rows: readonly SubscriptionView[] }) {
  const offer = useUndoOffer();
  const action = useAction();
  if (!rows.length) return null;
  return <section className="ledger-subscriptions-review" aria-label="Проверьте">
    <h2>Проверьте</h2>
    <p className="ledger-subscriptions-note">Похоже на подписку, но уверенности нет: рядом бывают покупки той же суммы или
      списаний пока мало. В «В ближайшие 30 дней» они не входят, пока вы не ответите.</p>
    <DataTable label="Похоже на подписку" columns={[
      { key: "title", label: "Подписка" }, { key: "region", label: "Страна" }, { key: "period", label: "Период" },
      { key: "amount", label: "Сумма", align: "end" }, { key: "last", label: "Последняя" }, { key: "count", label: "Списаний", align: "end" },
      { key: "action", label: "Действия", align: "end" },
    ]} groups={[{ id: "review", rows: rows.map(row => ({
      id: row.id,
      cells: {
        title: <span className="ledger-subscriptions-clamp" title={row.title}>{row.title}</span>,
        region: regionTitles[row.region], period: periodLabels[row.period],
        amount: <span className="ledger-subscriptions-amount">{expectedText(row)}</span>,
        last: row.lastDate ? formatDay(row.lastDate) : "—", count: String(row.operationsCount),
        action: <span className="ledger-subscriptions-actions ledger-subscriptions-end-actions">
          <Button rank="quiet" disabled={action.busy} aria-label={`Да, подписка: ${row.title}`}
            onClick={() => action.run(async () => {
              await confirm(row.id);
              offer({ text: `«${row.title}» — подписка.`, undo: () => confirm(row.id, false) });
            })}>Да, подписка</Button>
          <Button rank="quiet" disabled={action.busy} aria-label={`Нет, не подписка: ${row.title}`}
            onClick={() => action.run(async () => {
              await hide(row.id, true);
              offer({ text: `«${row.title}» — не подписка, скрыта.`, undo: () => hide(row.id, false) });
            })}>Нет</Button>
        </span>,
      },
    })) }]} />
    {action.feedback}
  </section>;
}

function RegionBlock(props: SubscriptionsScreenProps & { region: "ES" | "RU"; rows: SubscriptionList }) {
  const { region, rows: list, categories } = props;
  const [open, setOpen] = useState<string>();
  const catalog = categories.status === "ready" ? categories.value : [];
  // «Похоже на подписку» waits in «Проверьте» until the owner answers.
  const items = list.rows.filter(row => row.region === region && (props.filter.hidden || row.confidence === "high"));
  return <section className="ledger-subscriptions-region" aria-label={`Подписки: ${regionTitles[region]}`}>
    <h2>{regionTitles[region]}</h2>
    {items.length ? <DataTable label={`Подписки · ${regionTitles[region]}`} columns={columns} groups={[{ id: region, rows: items.map(row => {
      const rise = riseText(row);
      return {
        id: row.id, muted: row.state === "cancelled" || row.hidden,
        cells: {
          title: <span className="ledger-subscriptions-lines">
            <span className="ledger-subscriptions-clamp" title={row.title}>{row.title}</span>
            {row.origin === "manual" && <span className="ledger-subscriptions-muted">заведена вручную</span>}
            {row.orphan && <span className="ledger-subscriptions-muted">операции не найдены</span>}
            {row.reimbursedBy && <span className="ledger-subscriptions-muted">{row.clientGone ? "клиент удалён"
              : `возмещает ${clientName(list.clients, row.reimbursedBy)}`}</span>}
            {row.duplicateOf && <span className="ledger-subscriptions-muted">возможно, дубль найденной</span>}</span>,
          sphere: <span className="ledger-subscriptions-nowrap">{subscriptionSphereLabels[row.sphere]}</span>,
          category: <span className="ledger-subscriptions-words">{categoryName(catalog, row.category)}</span>,
          period: periodLabels[row.period],
          last: row.lastMinor && row.lastDate ? <span className="ledger-subscriptions-lines ledger-subscriptions-end">
            <span className="ledger-subscriptions-amount">{amount(row.lastMinor, row.currency)}</span>
            <span className="ledger-subscriptions-muted">{formatDay(row.lastDate)}</span></span> : "—",
          expected: <span className="ledger-subscriptions-lines ledger-subscriptions-end">
            <span className="ledger-subscriptions-amount">{expectedText(row)}</span>
            {rise && <span className="ledger-subscriptions-rise" title={rise}>↑ рост цены</span>}
            {row.doubleCharges.length > 0 && <span className="ledger-subscriptions-rise"
              title={`Двойное списание: ${row.doubleCharges.map(formatDay).join(", ")}`}>двойное списание</span>}</span>,
          next: row.state === "cancelled" ? "—" : formatDay(row.nextDate),
          state: <span className="ledger-subscriptions-state" data-state={row.state}>{stateLabels[row.state]}</span>,
          action: <Button rank="quiet" className="ledger-subscriptions-nowrap" aria-expanded={open === row.id}
            aria-label={`Открыть подписку ${row.title}`} onClick={() => setOpen(current => current === row.id ? undefined : row.id)}>
            {open === row.id ? "Свернуть" : "Открыть"}</Button>,
        },
        detailTitle: row.title,
        detail: open === row.id ? <SubscriptionCard {...props} id={row.id} rows={list.rows} clients={list.clients} catalog={catalog}
          close={() => setOpen(undefined)} /> : undefined,
      };
    }) }]} /> : <EmptyState>{props.filter.hidden ? "Скрытых здесь нет." : "Подписок не найдено."}</EmptyState>}
  </section>;
}
