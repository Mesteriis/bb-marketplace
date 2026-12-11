import { useEffect, useState, type FormEvent } from "react";
import type { Category } from "../../core/personal/categories.ts";
import type { OperationFilter, OperationKey, PersonalOperation } from "../../core/personal/contract.ts";
import type { SettableSphere, Sphere } from "../../core/personal/label.ts";
import type { RuleBody } from "../../core/personal/rules.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { expenseCategories } from "../expense-reconciliation/expense-rows.ts";
import { Button } from "../kit/button.tsx";
import { DetailColumn } from "../kit/detail-column.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { formatDay, monthTitle } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import { amount } from "../kit/money.ts";
import type { ExpenseChoice, ExpenseDraft, LabelChange, OperationsPage, PersonalScreenProps } from "./index.tsx";
import { categoryName, noCategory, recentMonths, regionLabels, settableSpheres, sourceLabels, sphereLabels, suggestedText } from "./model.ts";

const keyOf = (row: OperationKey) => JSON.stringify([row.account, row.id]);
const columns = [
  { key: "pick", label: "Выбор" }, { key: "date", label: "Дата" }, { key: "account", label: "Счёт" },
  { key: "description", label: "Описание" }, { key: "amount", label: "Сумма", align: "end" as const },
  { key: "sphere", label: "Сфера" }, { key: "category", label: "Категория" }, { key: "action", label: "Действия", align: "end" as const },
];

type Props = PersonalScreenProps & { ruleFrom(body: Partial<RuleBody>): void };

export function OperationsTab(props: Props) {
  const { operations, categories } = props;
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<string>();
  // The batch bar leaves with the selection, so its outcome is told here.
  const [outcome, setOutcome] = useState<string>();
  useEffect(() => setOutcome(undefined), [props.filter]);
  const list = categories.status === "ready" ? categories.value : [];
  return <div className="ledger-personal-tab">
    <Filters {...props} />
    {operations.status === "loading" && <p role="status">Загрузка операций…</p>}
    {operations.status === "error" && <Notice tone="error">{operations.message}</Notice>}
    {/* The wide dashboard, W6: on a wide screen the opened operation stands in a column beside the table. */}
    {operations.status === "ready" && <DetailColumn label="Выбранная операция"
      hint="Нажмите «Разметить» в строке операции: здесь встанут её сфера, категория и действия.">
      {selected.size > 0 && <BatchBar {...props} catalog={list} keys={[...selected].map(value => {
        const [account, id] = JSON.parse(value) as [string, string];
        return { account, id };
      })} done={text => { setSelected(new Set()); setOutcome(text); }} />}
      {outcome && <p className="ledger-feedback" role="status">{outcome}</p>}
      <OperationsTable {...props} page={operations.value} catalog={list} selected={selected} open={open}
        toggle={key => setSelected(current => {
          setOutcome(undefined);
          const next = new Set(current);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        })}
        setOpen={key => setOpen(current => current === key ? undefined : key)} />
    </DetailColumn>}
  </div>;
}

function Filters({ filter, setFilter, operations, categories, today }: Props) {
  const [search, setSearch] = useState(filter.search ?? "");
  const accounts = operations.status === "ready" ? operations.value.accounts : [];
  const list = categories.status === "ready" ? categories.value : [];
  const set = (change: Partial<OperationFilter>) => {
    const next: OperationFilter = { ...filter, ...change, page: 0 };
    for (const key of Object.keys(next) as (keyof OperationFilter)[]) if (next[key] === undefined || next[key] === "") delete next[key];
    setFilter(next);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    set({ search: search.trim() || undefined });
  };
  return <form className="ledger-personal-filters" role="search" aria-label="Фильтры операций" onSubmit={submit}>
    <FieldGrid>
      <Field label="Страна">{control => <select {...control} value={filter.region ?? ""}
        onChange={event => set({ region: (event.target.value || undefined) as OperationFilter["region"], account: undefined })}>
        <option value="">Все</option><option value="ES">{regionLabels.ES}</option><option value="RU">{regionLabels.RU}</option>
      </select>}</Field>
      <Field label="Счёт">{control => <select {...control} value={filter.account ?? ""}
        onChange={event => set({ account: event.target.value || undefined })}>
        <option value="">Все счета</option>
        {accounts.filter(row => !filter.region || row.region === filter.region)
          .map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
      </select>}</Field>
      <Field label="Месяц">{control => <select {...control} value={filter.month ?? ""}
        onChange={event => set({ month: event.target.value || undefined })}>
        <option value="">Все месяцы</option>
        {recentMonths(today).map(month => <option key={month} value={month}>{monthTitle(month)}</option>)}
      </select>}</Field>
      <Field label="Сфера">{control => <select {...control} value={filter.sphere ?? ""}
        onChange={event => set({ sphere: (event.target.value || undefined) as Sphere | undefined })}>
        <option value="">Все сферы</option>
        {(Object.keys(sphereLabels) as Sphere[]).map(value => <option key={value} value={value}>{sphereLabels[value]}</option>)}
      </select>}</Field>
      <Field label="Категория">{control => <select {...control} value={filter.category ?? ""}
        onChange={event => set({ category: event.target.value || undefined })}>
        <option value="">Все категории</option>
        <option value="none">{noCategory}</option>
        {list.map(row => <option key={row.id} value={row.id}>{row.name}{row.hidden ? " (скрыта)" : ""}</option>)}
      </select>}</Field>
      <Field label="Поиск по описанию">{control => <input {...control} type="search" value={search}
        onChange={event => setSearch(event.target.value)} />}</Field>
    </FieldGrid>
    <div className="ledger-personal-actions">
      <Button type="submit">Найти</Button>
      {Object.keys(filter).some(key => key !== "page") && <Button rank="quiet" onClick={() => { setSearch(""); setFilter({}); }}>
        Сбросить фильтры</Button>}
    </div>
  </form>;
}

/** Sphere and category selects; `keep` offers «Не менять» for a batch. */
function LabelFields({ catalog, sphere, category, reason, onChange, keep, minor }: {
  catalog: readonly Category[]; sphere: string; category: string; reason: string; keep?: boolean; minor?: string;
  onChange(value: { sphere?: string; category?: string; reason?: string }): void;
}) {
  const offered = catalog.filter(row => !row.hidden || row.id === category)
    .filter(row => !minor || !minor.startsWith("-") || row.type === "expense");
  return <FieldGrid>
    <Field label="Сфера">{control => <select {...control} value={sphere} onChange={event => onChange({ sphere: event.target.value })}>
      {keep && <option value="">Не менять</option>}
      {settableSpheres.map(value => <option key={value} value={value}>{sphereLabels[value]}</option>)}
    </select>}</Field>
    <Field label="Категория">{control => <select {...control} value={category} onChange={event => onChange({ category: event.target.value })}>
      {keep && <option value="">Не менять</option>}
      <option value="none">{noCategory}</option>
      <optgroup label="Расходы">{offered.filter(row => row.type === "expense").map(row =>
        <option key={row.id} value={row.id}>{row.name}</option>)}</optgroup>
      <optgroup label="Доходы">{offered.filter(row => row.type === "income").map(row =>
        <option key={row.id} value={row.id}>{row.name}</option>)}</optgroup>
    </select>}</Field>
    {sphere === "excluded" && <Field label="Причина" hint="Например: возврат, ошибка банка.">{control =>
      <input {...control} value={reason} maxLength={200} onChange={event => onChange({ reason: event.target.value })} />}</Field>}
  </FieldGrid>;
}

function changeOf(sphere: string, category: string, reason: string): LabelChange {
  return {
    ...(sphere ? { sphere: sphere as SettableSphere } : {}),
    ...(category ? { category: category === "none" ? null : category } : {}),
    ...(sphere === "excluded" && reason.trim() ? { reason: reason.trim() } : {}),
  };
}

function BatchBar({ keys, catalog, label, done }: Props & { keys: OperationKey[]; catalog: readonly Category[]; done(outcome?: string): void }) {
  const [value, setValue] = useState({ sphere: "", category: "", reason: "" });
  const action = useAction();
  const change = changeOf(value.sphere, value.category, value.reason);
  return <section className="ledger-personal-batch" aria-label="Разметка выбранных">
    <p className="ledger-personal-strong">Выбрано: {keys.length}</p>
    <LabelFields keep catalog={catalog} {...value} onChange={next => setValue(current => ({ ...current, ...next }))} />
    <div className="ledger-personal-actions">
      <Button rank="primary" disabled={action.busy || !Object.keys(change).length || (value.sphere === "excluded" && !value.reason.trim())} onClick={() => action.run(async () => {
        const changed = await label(keys, change);
        done(`Изменено операций: ${changed}.`);
      })}>Разметить выбранные</Button>
      <Button rank="quiet" disabled={action.busy} onClick={() => done()}>Снять выбор</Button>
    </div>
    {action.feedback}
  </section>;
}

function OperationsTable(props: Props & { page: OperationsPage; catalog: readonly Category[]; selected: ReadonlySet<string>;
  open?: string; toggle(key: string): void; setOpen(key: string): void }) {
  const { page, catalog, selected, open, toggle, setOpen, filter, setFilter } = props;
  if (!page.rows.length) return <EmptyState>Операций по этим условиям нет.</EmptyState>;
  const rows = page.rows.map(row => {
    const key = keyOf(row);
    // A side of a confirmed transfer (small slice 16.2): no batch label; its own panel offers «Обмен» and its reset.
    const transferRow = row.sphere === "transfer" || row.transferSide === true;
    const editable = !transferRow;
    return {
      id: key, muted: row.sphere === "transfer" || row.sphere === "excluded",
      cells: {
        pick: editable ? <input type="checkbox" className="ledger-personal-check" checked={selected.has(key)}
          aria-label={`Выбрать операцию ${formatDay(row.date)} ${row.description}`} onChange={() => toggle(key)} /> : null,
        date: formatDay(row.date),
        account: <span className="ledger-personal-nowrap">{row.accountTitle}</span>,
        description: <span className="ledger-personal-lines"><span className="ledger-personal-clamp" title={row.description}>{row.description}</span>
          {row.invoice && <span className="ledger-personal-muted">Счёт клиента № {String(row.invoice.number)} · {row.invoice.year}</span>}
          {row.expense && <span className="ledger-personal-muted">Расход: {row.expense.expenseId}</span>}
          {row.subscription && <span className="ledger-personal-muted">Подписка: {row.subscription.title}</span>}
          {row.reason && <span className="ledger-personal-muted">{row.reason}</span>}</span>,
        amount: <span className="ledger-personal-amount" data-sign={row.minor.startsWith("-") ? "debit" : "credit"}>
          {amount(row.minor, row.currency)}</span>,
        sphere: <span className="ledger-personal-lines ledger-personal-words"><span>{sphereLabels[row.sphere]}</span>
          <span className="ledger-personal-muted">{sourceLabels[row.source]}</span></span>,
        category: <span className="ledger-personal-words">{categoryName(catalog, row.category)}</span>,
        action: <Button rank="quiet" className="ledger-personal-nowrap" aria-expanded={open === key}
          aria-label={`Разметить операцию ${formatDay(row.date)} ${row.description}`} onClick={() => setOpen(key)}>Разметить</Button>,
      },
      detailTitle: `${formatDay(row.date)} · ${row.description}`,
      detail: open === key ? transferRow ? <TransferPanel {...props} row={row} close={() => setOpen(key)} />
        : <OperationPanel {...props} row={row} close={() => setOpen(key)} /> : undefined,
    };
  });
  return <>
    <DataTable label="Операции всех счетов" columns={columns} groups={[{ id: "operations", rows }]} />
    <nav className="ledger-personal-pages" aria-label="Страницы операций">
      <Button rank="quiet" disabled={page.page === 0} onClick={() => setFilter({ ...filter, page: page.page - 1 })}>← Назад</Button>
      <span>Страница {page.page + 1} из {Math.max(page.pages, 1)} · операций: {page.total}</span>
      <Button rank="quiet" disabled={page.page + 1 >= page.pages} onClick={() => setFilter({ ...filter, page: page.page + 1 })}>Вперёд →</Button>
    </nav>
  </>;
}

/**
 * A side of a confirmed transfer (small slice 16.2): neither income nor spending, so no sphere or category of its own — the
 * owner may say it is a currency exchange («Обмен», no category sent), and take that back («Сбросить»).
 */
function TransferPanel(props: Props & { row: PersonalOperation; close(): void }) {
  const { row, label } = props;
  const action = useAction();
  const key = { account: row.account, id: row.id };
  const owned = row.sphere === "exchange" && row.source === "owner";
  return <div className="ledger-personal-panel" role="group" aria-label="Разметка стороны перевода">
    <p className="ledger-personal-full">{row.description}</p>
    <p className="ledger-personal-muted">{row.sphere === "exchange"
      ? `Сторона перевода между своими счетами, отмечена как обмен валюты${owned ? " владельцем" : " правилом"}.`
      : "Перевод между своими счетами: не доход и не расход. Если это обмен валюты, отметьте его — он войдёт в обмен месяца."}</p>
    <div className="ledger-personal-actions">
      {row.sphere !== "exchange" && <Button rank="primary" disabled={action.busy} onClick={() => action.run(async () => {
        await label([key], { sphere: "exchange" });
        props.close();
      })}>Обмен</Button>}
      {owned && <Button disabled={action.busy} onClick={() => action.run(async () => {
        await label([key], { clear: true });
        props.close();
      })}>Сбросить</Button>}
    </div>
    {action.feedback}
  </div>;
}

function OperationPanel(props: Props & { row: PersonalOperation; catalog: readonly Category[]; close(): void }) {
  const { row, catalog, label, ruleFrom, expenses } = props;
  const [value, setValue] = useState<{ sphere: string; category: string; reason: string }>({
    sphere: row.sphere === "transfer" ? "personal" : row.sphere, category: row.category ?? "none",
    reason: row.reason ?? "" });
  const action = useAction();
  const key = { account: row.account, id: row.id };
  const business = row.sphere === "business";
  return <div className="ledger-personal-panel" role="group" aria-label="Разметка операции">
    <p className="ledger-personal-full">{row.description}</p>
    <LabelFields catalog={catalog} minor={row.minor} {...value} onChange={next => setValue(current => ({ ...current, ...next }))} />
    <div className="ledger-personal-actions">
      <Button rank="primary" disabled={action.busy || (value.sphere === "excluded" && !value.reason.trim())}
        onClick={() => action.run(async () => {
        await label([key], changeOf(value.sphere, value.category, value.reason));
        props.close();
      })}>Сохранить</Button>
      {row.source === "owner" && <Button disabled={action.busy} onClick={() => action.run(async () => {
        await label([key], { clear: true });
        props.close();
      })}>Вернуть к правилам</Button>}
      <Button rank="quiet" onClick={() => ruleFrom({
        match: { kind: "contains", text: suggestedText(row.description) },
        ...(row.category ? { action: { category: row.category } } : {}),
      })}>Создать правило из этой операции</Button>
    </div>
    {action.feedback}
    {business && row.minor.startsWith("-") && !row.expense && expenses && <ExpenseLink {...props} expenses={expenses} />}
    {business && row.minor.startsWith("-") && !expenses && <p className="ledger-personal-muted">Расходы autónomo доступны с правом на расходы.</p>}
  </div>;
}

function ExpenseLink({ row, expenses }: { row: PersonalOperation; expenses: NonNullable<PersonalScreenProps["expenses"]> }) {
  const [mode, setMode] = useState<"create" | "link">();
  const [draft, setDraft] = useState<ExpenseDraft>({ supplier: suggestedText(row.description), kind: "other",
    basis: "Деловая трата, оплаченная со счёта владельца" });
  const [choices, setChoices] = useState<readonly ExpenseChoice[]>();
  const [choice, setChoice] = useState("");
  const action = useAction();
  return <div className="ledger-personal-expense" role="group" aria-label="Расход autónomo">
    <div className="ledger-personal-actions">
      <Button aria-expanded={mode === "create"} onClick={() => setMode(mode === "create" ? undefined : "create")}>Создать расход</Button>
      <Button aria-expanded={mode === "link"} onClick={() => {
        setMode(mode === "link" ? undefined : "link");
        if (!choices) void action.run(async () => setChoices(await expenses.choices(row)));
      }}>Связать с расходом</Button>
    </div>
    {mode === "create" && <>
      <FieldGrid>
        <Field label="Поставщик">{control => <input {...control} value={draft.supplier} maxLength={255}
          onChange={event => setDraft({ ...draft, supplier: event.target.value })} />}</Field>
        <Field label="Вид расхода">{control => <select {...control} value={draft.kind}
          onChange={event => setDraft({ ...draft, kind: event.target.value as ExpenseDraft["kind"] })}>
          {(Object.keys(expenseCategories) as ExpenseDraft["kind"][]).map(kind => <option key={kind} value={kind}>{expenseCategories[kind]}</option>)}
        </select>}</Field>
        <Field label="Основание" wide>{control => <input {...control} value={draft.basis} maxLength={2000}
          onChange={event => setDraft({ ...draft, basis: event.target.value })} />}</Field>
      </FieldGrid>
      <p className="ledger-personal-muted">{formatDay(row.date)} · {amount(row.minor.replace(/^-/u, ""), row.currency)} · в общем журнале
        расходов, со связью «Потрачено» с этой операцией.</p>
      <div className="ledger-personal-actions">
        <Button rank="primary" disabled={action.busy || !draft.supplier.trim() || !draft.basis.trim()}
          onClick={() => action.run(async () => {
            await expenses.create(row, draft);
            return "Расход создан и связан с операцией.";
          })}>Создать и связать</Button>
      </div>
    </>}
    {mode === "link" && choices && (choices.length
      ? <div className="ledger-inline-form">
        <Field label="Расход без связи «Потрачено»">{control => <select {...control} value={choice} onChange={event => setChoice(event.target.value)}>
          <option value="">Выберите расход</option>
          {choices.map(item => <option key={`${item.projectId}/${item.expenseId}`} value={`${item.projectId}/${item.expenseId}`}>
            {formatDay(item.date)} · {item.supplier} · {amount(item.minor, item.currency)}</option>)}
        </select>}</Field>
        <Button rank="primary" disabled={action.busy || !choice} onClick={() => action.run(async () => {
          await expenses.link(row, choices.find(item => `${item.projectId}/${item.expenseId}` === choice)!);
          return "Расход связан с операцией.";
        })}>Связать</Button>
      </div>
      : <EmptyState>Расходов в {row.currency} без связи «Потрачено» нет.</EmptyState>)}
    {action.feedback}
  </div>;
}
