import { useState, type FormEvent } from "react";
import type { PersonalOperation } from "../../core/personal/contract.ts";
import type { Period, Region, SubscriptionSphere } from "../../core/subscriptions/model.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { noCategory, suggestedText } from "../personal/model.ts";
import type { SubscriptionsScreenProps } from "./index.tsx";
import { majorText, minorOf, periodLabels, regionTitles, subscriptionSphereLabels } from "./model.ts";

type Draft = {
  title: string; kind: "contains" | "pattern"; text: string; account: string; minor: string; currency: string; region: Region;
  period: Period; nextDate?: string; sphere: SubscriptionSphere; category: string;
};
const empty: Draft = { title: "", kind: "contains", text: "", account: "", minor: "", currency: "EUR", region: "ES", period: "month",
  sphere: "personal", category: "subscriptions" };

/** A month after a day, the day pulled in to the month's end. */
function monthAfter(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const next = new Date(Date.UTC(year, month, Math.min(day, last)));
  return next.toISOString().slice(0, 10);
}

/** «Найти и добавить вручную»: search the operations, take one as a start, or fill the form for one without history. */
export function ManualPanel(props: SubscriptionsScreenProps & { close(): void }) {
  const { search, create, accounts, categories, close } = props;
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<readonly PersonalOperation[]>();
  const [draft, setDraft] = useState<Draft>(empty);
  // The date field keeps its own text: a new key starts it again from the draft.
  const [dateKey, setDateKey] = useState(0);
  const finder = useAction();
  const action = useAction();
  const catalog = categories.status === "ready" ? categories.value.filter(row => row.type === "expense" && !row.hidden) : [];
  const minor = minorOf(draft.minor);
  const account = accounts.find(row => row.id === draft.account);
  const ready = Boolean(draft.title.trim() && minor && /^[A-Z]{3}$/u.test(draft.currency) && draft.nextDate);

  const find = (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim()) return;
    void finder.run(async () => setFound(await search(query.trim())));
  };
  const take = (row: PersonalOperation) => {
    const text = suggestedText(row.description);
    setDraft({ ...draft, title: text, kind: "contains", text, account: row.account, minor: majorText(row.minor.replace(/^-/u, "")),
      currency: row.currency, region: row.region, nextDate: monthAfter(row.date),
      sphere: row.sphere === "business" ? "business" : "personal", category: row.category ?? draft.category });
    setDateKey(value => value + 1);
  };
  return <section className="ledger-subscriptions-manual" aria-label="Найти и добавить вручную">
    <h2>Найти и добавить вручную</h2>
    <form className="ledger-subscriptions-inline" role="search" aria-label="Поиск операций" onSubmit={find}>
      <Field label="Описание операции содержит">{control => <input {...control} type="search" value={query}
        onChange={event => setQuery(event.target.value)} />}</Field>
      <Button type="submit" disabled={finder.busy || !query.trim()}>Найти</Button>
    </form>
    {finder.feedback}
    {found && (found.length ? <DataTable label="Найденные операции" columns={[
      { key: "date", label: "Дата" }, { key: "account", label: "Счёт" }, { key: "description", label: "Описание" },
      { key: "amount", label: "Сумма", align: "end" }, { key: "action", label: "Действия", align: "end" },
    ]} groups={[{ id: "found", rows: found.slice(0, 20).map(row => ({
      id: `${row.account}/${row.id}`,
      cells: {
        date: formatDay(row.date), account: <span className="ledger-subscriptions-nowrap">{row.accountTitle}</span>,
        description: <span className="ledger-subscriptions-lines">
          <span className="ledger-subscriptions-clamp" title={row.description}>{row.description}</span>
          {row.subscription && <span className="ledger-subscriptions-muted">Уже в подписке «{row.subscription.title}»</span>}</span>,
        amount: <span className="ledger-subscriptions-amount">{amount(row.minor, row.currency)}</span>,
        action: <Button rank="quiet" className="ledger-subscriptions-nowrap" aria-label={`Взять операцию ${formatDay(row.date)} ${row.description}`}
          onClick={() => take(row)}>Взять</Button>,
      },
    })) }]} /> : <EmptyState>Таких операций нет — заполните подписку сами.</EmptyState>)}

    <form className="ledger-subscriptions-form" aria-label="Новая подписка" onSubmit={event => {
      event.preventDefault();
      if (!ready) return;
      void action.run(async () => {
        await create({
          title: draft.title.trim(), ...draft.text.trim() ? { match: { kind: draft.kind, text: draft.text.trim() } } : {},
          ...draft.account ? { account: draft.account } : { region: draft.region },
          minor: minor!, currency: draft.currency, period: draft.period, nextDate: draft.nextDate!, sphere: draft.sphere,
          category: draft.category === "none" ? null : draft.category,
        });
        setDraft(empty);
        setDateKey(value => value + 1);
        close();
      });
    }}>
      <FieldGrid>
        <Field label="Название">{control => <input {...control} value={draft.title} maxLength={120}
          onChange={event => setDraft({ ...draft, title: event.target.value })} />}</Field>
        <Field label="Как искать её операции">{control => <select {...control} value={draft.kind}
          onChange={event => setDraft({ ...draft, kind: event.target.value as Draft["kind"] })}>
          <option value="contains">Описание содержит</option>
          <option value="pattern">Шаблон: * и |</option>
        </select>}</Field>
        <Field label="Текст для поиска" hint="Необязательно. Пусто — подписка без истории, по дате следующего списания.">{control =>
          <input {...control} value={draft.text} maxLength={200} onChange={event => setDraft({ ...draft, text: event.target.value })} />}</Field>
        <Field label="Счёт">{control => <select {...control} value={draft.account}
          onChange={event => setDraft({ ...draft, account: event.target.value })}>
          <option value="">Любой счёт</option>
          {accounts.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
        </select>}</Field>
        {!account && <Field label="Регион">{control => <select {...control} value={draft.region}
          onChange={event => setDraft({ ...draft, region: event.target.value as Region })}>
          <option value="ES">{regionTitles.ES}</option><option value="RU">{regionTitles.RU}</option>
        </select>}</Field>}
        <Field label="Сумма" error={draft.minor && !minor ? "Введите сумму больше нуля, например 20,00." : undefined}>{control =>
          <input {...control} inputMode="decimal" value={draft.minor} onChange={event => setDraft({ ...draft, minor: event.target.value })} />}</Field>
        <Field label="Валюта">{control => <select {...control} value={draft.currency}
          onChange={event => setDraft({ ...draft, currency: event.target.value })}>
          {["EUR", "RUB", "USD"].map(code => <option key={code} value={code}>{code}</option>)}
        </select>}</Field>
        <Field label="Период">{control => <select {...control} value={draft.period}
          onChange={event => setDraft({ ...draft, period: event.target.value as Period })}>
          {(Object.keys(periodLabels) as Period[]).map(item => <option key={item} value={item}>{periodLabels[item]}</option>)}
        </select>}</Field>
        <Field label="Следующее списание">{control => <DateField key={dateKey} {...control} defaultValue={draft.nextDate}
          onChange={day => setDraft(current => ({ ...current, nextDate: day }))} />}</Field>
        <Field label="Сфера">{control => <select {...control} value={draft.sphere}
          onChange={event => setDraft({ ...draft, sphere: event.target.value as SubscriptionSphere })}>
          <option value="personal">{subscriptionSphereLabels.personal}</option>
          <option value="business">{subscriptionSphereLabels.business}</option>
        </select>}</Field>
        <Field label="Категория">{control => <select {...control} value={draft.category}
          onChange={event => setDraft({ ...draft, category: event.target.value })}>
          <option value="none">{noCategory}</option>
          {catalog.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>}</Field>
      </FieldGrid>
      <div className="ledger-subscriptions-actions">
        <Button type="submit" rank="primary" disabled={action.busy || !ready}>Добавить подписку</Button>
        <Button rank="quiet" disabled={action.busy} onClick={close}>Закрыть</Button>
      </div>
      {action.feedback}
    </form>
  </section>;
}
