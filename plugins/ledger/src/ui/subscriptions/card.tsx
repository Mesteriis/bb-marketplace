import { useEffect, useState } from "react";
import type { Category } from "../../core/personal/categories.ts";
import type { ApplyPreview } from "../../core/subscriptions/contract.ts";
import type { Period, SubscriptionView } from "../../core/subscriptions/model.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { useUndoOffer } from "../kit/undo-bar.tsx";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay } from "../kit/dates.ts";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { categoryName, noCategory, sphereLabels } from "../personal/model.ts";
import type { SubscriptionCardData, SubscriptionsScreenProps } from "./index.tsx";
import { clientName, dayOf, majorText, minorOf, periodLabels, riseText, subscriptionSphereLabels, toleranceOf, type ClientChoice }
  from "./model.ts";

type Props = SubscriptionsScreenProps & {
  id: string; rows: readonly SubscriptionView[]; clients: readonly ClientChoice[]; catalog: readonly Category[]; close(): void;
};

/** The card under a subscription's row: its charges and prices, the owner's corrections and decisions. */
export function SubscriptionCard(props: Props) {
  const { id, card } = props;
  const [data, setData] = useState<SubscriptionCardData>();
  const [failed, setFailed] = useState<string>();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    card(id).then(value => { if (alive) setData(value); }, (error: unknown) => {
      if (alive) setFailed(error instanceof Error ? error.message : "Подписка не загрузилась.");
    });
    return () => { alive = false; };
  }, [id, version]);
  if (failed) return <Notice tone="error">{failed}</Notice>;
  if (!data) return <p role="status">Загрузка подписки…</p>;
  return <div className="ledger-subscriptions-card" role="group" aria-label={`Подписка ${data.subscription.title}`}>
    <Facts row={data.subscription} clients={props.clients} />
    <EditForm {...props} row={data.subscription} template={data.template} reload={() => setVersion(value => value + 1)} />
    <Decisions {...props} row={data.subscription} />
    <History data={data} catalog={props.catalog} />
  </div>;
}

function Facts({ row, clients }: { row: SubscriptionView; clients: readonly ClientChoice[] }) {
  const rise = riseText(row);
  return <>
    <p className="ledger-subscriptions-muted">
      {row.origin === "manual" ? "Заведена вручную" : row.orphan ? "Операции не найдены: решение сохранено" : "Найдена по операциям"}
      {" · "}за 12 месяцев {amount(row.total12mMinor, row.currency)}
      {row.cancelledOn ? ` · отменена с ${formatDay(row.cancelledOn)}` : ""}
      {row.edited.length && row.origin === "detected" ? " · есть ваши правки" : ""}
      {row.reimbursedBy ? ` · возмещает ${clientName(clients, row.reimbursedBy)}${row.clientGone ? " (клиент удалён)" : ""}` : ""}
    </p>
    {row.duplicateOf && <Notice tone="warning">Возможно, дубль найденной «{row.duplicateOf.title}»: её списания не подошли под
      границы этой подписки. В прогнозе — только найденная.</Notice>}
    {row.clientGone && <Notice tone="warning">Клиент «Возмещает» удалён из реестра: к возмещению подписка не считается.</Notice>}
    {rise && <Notice tone="warning">{rise}.</Notice>}
    {row.doubleCharges.length > 0 && <Notice tone="warning">Двойное списание: {row.doubleCharges.map(formatDay).join(", ")}.</Notice>}
    {row.afterCancel > 0 && row.cancelledOn && <Notice tone="warning">После отмены с {formatDay(row.cancelledOn)} прошло
      списаний: {row.afterCancel}.</Notice>}
  </>;
}

function EditForm({ row, catalog, clients, update, previewApply, apply, reload, template }: Props & {
  row: SubscriptionView; reload(): void;
  /** A manual one's stored bounds, as the card reads them. */
  template?: SubscriptionCardData["template"];
}) {
  const [value, setValue] = useState({
    title: row.title, period: row.period, minor: majorText(row.expectedMinor), sphere: row.sphere, category: row.category ?? "none",
    nextDate: row.nextDate as string | undefined, match: "", reimbursedBy: row.reimbursedBy ?? "",
    minMinor: template?.minMinor ? majorText(template.minMinor) : "", maxMinor: template?.maxMinor ? majorText(template.maxMinor) : "",
    day: template?.day ? String(template.day.day) : "", tolerance: String(template?.day?.tolerance ?? 3),
  });
  const [preview, setPreview] = useState<ApplyPreview>();
  // The box answers at once; the preview for it follows.
  const [overwrite, setOverwrite] = useState(false);
  const ask = (overwrite: boolean) => action.run(async () => {
    setOverwrite(overwrite);
    const result = await previewApply(row.id, overwrite);
    if (!result.count && !result.manual) {
      setPreview(undefined);
      return "Все её операции уже стоят в этой сфере и категории.";
    }
    setPreview(result);
  });
  const action = useAction();
  const minor = minorOf(value.minor);
  const manual = row.origin === "manual";
  const low = value.minMinor.trim() ? minorOf(value.minMinor) : undefined;
  const high = value.maxMinor.trim() ? minorOf(value.maxMinor) : undefined;
  const ordered = !low || !high || BigInt(low) <= BigInt(high);
  const dated = value.period !== "week";
  const day = dated && value.day.trim() ? dayOf(value.day) : undefined;
  const tolerance = toleranceOf(value.tolerance);
  const bounds = !manual || (low !== null && high !== null && ordered && day !== null && (day === undefined || tolerance !== null));
  const offered = catalog.filter(item => item.type === "expense" && (!item.hidden || item.id === row.category));
  const save = () => action.run(async () => {
    await update({
      id: row.id, title: value.title.trim(), period: value.period, minor: minor!, sphere: value.sphere,
      category: value.category === "none" ? null : value.category,
      ...manual && value.nextDate ? { nextDate: value.nextDate } : {},
      ...manual && value.match.trim() ? { match: { kind: "contains" as const, text: value.match.trim() } } : {},
      ...manual ? { minMinor: low ?? null, maxMinor: high ?? null, day: day ? { day, tolerance: tolerance! } : null } : {},
      reimbursedBy: value.reimbursedBy || null,
    });
    reload();
    return "Сохранено. Операции не переразмечены: для этого — «Применить к её операциям».";
  });
  return <section className="ledger-subscriptions-form" aria-label="Правка подписки">
    <FieldGrid>
      <Field label="Название">{control => <input {...control} value={value.title} maxLength={120}
        onChange={event => setValue({ ...value, title: event.target.value })} />}</Field>
      <Field label="Период">{control => <select {...control} value={value.period}
        onChange={event => setValue({ ...value, period: event.target.value as Period })}>
        {(Object.keys(periodLabels) as Period[]).map(item => <option key={item} value={item}>{periodLabels[item]}</option>)}
      </select>}</Field>
      <Field label={`Ожидаемая сумма, ${row.currency}`} error={minor ? undefined : "Введите сумму больше нуля, например 20,00."}>
        {control => <input {...control} inputMode="decimal" value={value.minor} onChange={event => setValue({ ...value, minor: event.target.value })} />}
      </Field>
      <Field label="Сфера" hint="Деловые подписки autónomo позже уменьшат налоговую базу.">{control => <select {...control} value={value.sphere}
        onChange={event => setValue({ ...value, sphere: event.target.value as SubscriptionView["sphere"] })}>
        <option value="personal">{subscriptionSphereLabels.personal}</option>
        <option value="business">{subscriptionSphereLabels.business}</option>
      </select>}</Field>
      <Field label="Категория">{control => <select {...control} value={value.category}
        onChange={event => setValue({ ...value, category: event.target.value })}>
        <option value="none">{noCategory}</option>
        {offered.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}</Field>
      {manual && <Field label="Следующее списание">{control => <DateField {...control} defaultValue={row.nextDate}
        onChange={day => setValue(current => ({ ...current, nextDate: day }))} />}</Field>}
      {manual && <Field label="Описание содержит" hint="Новый текст для поиска её операций; пусто — оставить как есть.">{control =>
        <input {...control} value={value.match} maxLength={200} onChange={event => setValue({ ...value, match: event.target.value })} />}</Field>}
      {manual && <Field label={`Сумма от, ${row.currency}`} error={low === null ? "Введите сумму, например 150,00." : undefined}>{control =>
        <input {...control} inputMode="decimal" value={value.minMinor} onChange={event => setValue({ ...value, minMinor: event.target.value })} />}</Field>}
      {manual && <Field label={`Сумма до, ${row.currency}`}
        error={high === null ? "Введите сумму, например 220,00." : ordered ? undefined : "Верхняя граница меньше нижней."}>{control =>
        <input {...control} inputMode="decimal" value={value.maxMinor} onChange={event => setValue({ ...value, maxMinor: event.target.value })} />}</Field>}
      {manual && dated && <Field label="День списания" hint="Пусто — любой день." error={day === null ? "День месяца от 1 до 31." : undefined}>
        {control => <input {...control} inputMode="numeric" value={value.day} onChange={event => setValue({ ...value, day: event.target.value })} />}</Field>}
      {manual && dated && <Field label="Допуск, дней" error={tolerance === null ? "От 0 до 10 дней." : undefined}>{control =>
        <input {...control} inputMode="numeric" value={value.tolerance} onChange={event => setValue({ ...value, tolerance: event.target.value })} />}</Field>}
      <Field label="Возмещает" hint="Клиент из реестра; сфера тогда — autónomo.">{control => <select {...control} value={value.reimbursedBy}
        onChange={event => setValue({ ...value, reimbursedBy: event.target.value })}>
        <option value="">Никто</option>
        {clients.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        {value.reimbursedBy && !clients.some(item => item.id === value.reimbursedBy) &&
          <option value={value.reimbursedBy}>{value.reimbursedBy} (клиент удалён)</option>}
      </select>}</Field>
    </FieldGrid>
    <div className="ledger-subscriptions-actions">
      <Button rank="primary" disabled={action.busy || !minor || !value.title.trim() || (manual && !value.nextDate) || !bounds} onClick={save}>Сохранить</Button>
      {row.lastDate && <Button disabled={action.busy} onClick={() => void ask(false)}>Применить к её операциям</Button>}
    </div>
    {action.feedback}
    {preview && <ConfirmDialog title="Применить к её операциям" confirm={`Разметить: ${preview.count}`} busy={action.busy}
      canConfirm={preview.count > 0 && preview.overwriteManual === overwrite} onCancel={() => setPreview(undefined)} onConfirm={() => action.run(async () => {
        const changed = await apply(row.id, preview.token, preview.overwriteManual);
        setPreview(undefined);
        reload();
        return `Размечено операций: ${changed}.`;
      })}>
      <p>Операций, у которых изменится разметка: {preview.count}. Они получат сферу «{subscriptionSphereLabels[preview.sphere]}»
        {preview.category ? ` и категорию «${categoryName(catalog, preview.category)}»` : ""} как ручную разметку в «Личных финансах».</p>
      {preview.manual > 0 && <label className="ledger-subscriptions-check">
        <input type="checkbox" checked={overwrite} disabled={action.busy} onChange={event => void ask(event.target.checked)} />
        Перезаписать и вашу ручную разметку ({preview.manual} {preview.overwriteManual ? "входят в число выше" : "сейчас не трогаются"})
      </label>}
    </ConfirmDialog>}
  </section>;
}

function Decisions({ row, rows, merge, unmerge, hide, cancel, close }: Props & { row: SubscriptionView }) {
  const [other, setOther] = useState("");
  const [cancelOn, setCancelOn] = useState<string | undefined>();
  const action = useAction();
  const offer = useUndoOffer();
  const mergeable = rows.filter(item => item.id !== row.id && item.origin === "detected" && item.currency === row.currency);
  return <section className="ledger-subscriptions-form" aria-label="Решения по подписке">
    {row.parts.length > 0 && <ul className="ledger-subscriptions-parts" aria-label="Объединённые подписки">
      {row.parts.map(part => <li key={part.part}>
        <span>{part.title} · списаний: {part.operations}</span>
        <Button rank="quiet" disabled={action.busy} aria-label={`Разъединить «${part.title}»`} onClick={() => action.run(async () => {
          await unmerge(row.id, part.part);
          close();
        })}>Разъединить</Button>
      </li>)}
    </ul>}
    {row.origin === "detected" && mergeable.length > 0 && <div className="ledger-subscriptions-inline">
      <Field label="Объединить с">{control => <select {...control} value={other} onChange={event => setOther(event.target.value)}>
        <option value="">Выберите подписку</option>
        {mergeable.map(item => <option key={item.id} value={item.id}>{item.title} · {amount(item.expectedMinor, item.currency)}</option>)}
      </select>}</Field>
      <Button disabled={action.busy || !other} onClick={() => action.run(async () => {
        await merge(row.id, other);
        close();
      })}>Объединить</Button>
    </div>}
    {row.state === "cancelled"
      ? <div className="ledger-subscriptions-actions"><Button disabled={action.busy} onClick={() => action.run(async () => {
        await cancel(row.id, null);
        close();
      })}>Возобновить</Button></div>
      : <div className="ledger-subscriptions-inline">
        <Field label="Отменена с">{control => <DateField {...control} onChange={setCancelOn} />}</Field>
        <Button disabled={action.busy || !cancelOn} onClick={() => action.run(async () => {
          // The way back is the date it had (a cancellation ahead may already be set), not «никогда».
          const before = row.cancelledOn ?? null;
          await cancel(row.id, cancelOn!);
          offer({ text: `«${row.title}» отменена с ${formatDay(cancelOn!)}.`, undo: () => cancel(row.id, before) });
          close();
        })}>Отметить «Отменена»</Button>
      </div>}
    <div className="ledger-subscriptions-actions">
      <Button rank="quiet" disabled={action.busy} onClick={() => action.run(async () => {
        await hide(row.id, !row.hidden);
        if (!row.hidden) offer({ text: `«${row.title}» — не подписка, скрыта.`, undo: () => hide(row.id, false) });
        close();
      })}>{row.hidden ? "Вернуть в подписки" : "Это не подписка"}</Button>
    </div>
    {action.feedback}
  </section>;
}

function History({ data, catalog }: { data: SubscriptionCardData; catalog: readonly Category[] }) {
  const { subscription: row, operations } = data;
  return <>
    <section className="ledger-subscriptions-form" aria-label="История списаний">
      <h3>Списания</h3>
      {operations.length ? <DataTable label={`Списания · ${row.title}`} columns={[
        { key: "date", label: "Дата" }, { key: "account", label: "Счёт" }, { key: "description", label: "Описание" },
        { key: "amount", label: "Сумма", align: "end" }, { key: "label", label: "Разметка" },
      ]} groups={[{ id: "charges", rows: operations.map(item => ({
        id: `${item.account}/${item.id}`,
        cells: {
          date: row.cancelledOn && item.date > row.cancelledOn ? <span className="ledger-subscriptions-lines">
            <span>{formatDay(item.date)}</span><span className="ledger-subscriptions-rise">после отмены</span></span> : formatDay(item.date), account: <span className="ledger-subscriptions-nowrap">{item.accountTitle}</span>,
          description: <span className="ledger-subscriptions-clamp" title={item.description}>{item.description}</span>,
          amount: <span className="ledger-subscriptions-amount">{amount(item.minor, item.currency)}</span>,
          label: <span className="ledger-subscriptions-lines ledger-subscriptions-words"><span>{sphereLabels[item.sphere]}</span>
            <span className="ledger-subscriptions-muted">{categoryName(catalog, item.category)}</span></span>,
        },
      })) }]} /> : <EmptyState>Списаний ещё нет: подписка живёт по дате следующего списания.</EmptyState>}
    </section>
    {row.priceHistory.length > 0 && <section className="ledger-subscriptions-form" aria-label="История цен">
      <h3>История цен</h3>
      <DataTable label={`Цены · ${row.title}`} columns={[
        { key: "date", label: "С даты" }, { key: "from", label: "Было", align: "end" }, { key: "to", label: "Стало", align: "end" },
      ]} groups={[{ id: "prices", rows: row.priceHistory.slice(-12).reverse().map(item => ({
        id: `${item.date}:${item.toMinor}`,
        cells: { date: formatDay(item.date), from: amount(item.fromMinor, row.currency), to: amount(item.toMinor, row.currency) },
      })) }]} />
    </section>}
  </>;
}
