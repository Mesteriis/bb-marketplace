import { useState } from "react";
import type { FormEvent } from "react";
import { closeProfile, linkAnnualPayment, matchPayment } from "../../core/tax-planning/model.ts";
import type { Profile } from "../../core/tax-planning/model.ts";
import type { AnnualPayment, BankChoice, Comparison, Notice, TaxPlanningOperations } from "./contracts.ts";
import { useAction } from "./controls.ts";
import { DateField } from "../kit/date-field.tsx";
import { Button } from "../kit/button.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { RowList } from "../kit/row-list.tsx";

const noticeNames = {
  filing: "Подача декларации", "direct-debit": "Поручение на списание", "automatic-charge": "Автоматическое списание",
};

export function TaxNotices({ notices, acknowledge }: { notices: readonly Notice[]; acknowledge?: (id: string) => Promise<void> }) {
  const action = useAction();
  return <section className="ledger-tax-card" aria-label="Налоговые напоминания">
    <h2>Налоговые напоминания</h2>
    {notices.length ? <RowList label="Налоговые напоминания" items={notices.map(notice => ({
      id: notice.id,
      title: `${noticeNames[notice.kind]} · ${notice.dueOn.split("-").reverse().join(".")}${notice.forms.length ? ` · Modelo ${notice.forms.join(", ")}` : ""}`,
      detail: `${notice.certainty === "published" ? "Опубликован" : "По правилу"}`,
      meta: <span className="ledger-badge" data-tone={notice.status === "overdue" ? "error" : "warning"}>
        {notice.status === "overdue" ? "Срок прошёл" : "Срок приближается"}</span>,
      action: acknowledge ? { label: "Отметить напоминание", disabled: action.busy, onClick: () => void action.run(async () => {
        await acknowledge(notice.id);
        return "Напоминание отмечено.";
      }) } : undefined,
    }))} /> : <EmptyState>Нет активных напоминаний.</EmptyState>}
    {action.feedback}
  </section>;
}

export function ProfileClosure({ taxpayerId, profiles, save }: {
  taxpayerId: string; profiles: readonly Profile[];
  save: NonNullable<NonNullable<TaxPlanningOperations["write"]>["closeProfile"]>;
}) {
  const [selected, select] = useState("");
  const profile = profiles.find(row => row.id === selected && !row.endsBefore);
  const action = useAction();
  const open = profiles.filter(row => !row.endsBefore);
  if (!open.length) return null;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void action.run(async () => {
      const result = closeProfile.safeParse({ taxpayerId, id: profile?.id, endsBefore: fields.get("end"), reason: fields.get("reason") });
      if (!result.success || !profile || result.data.endsBefore <= profile.startsOn) throw new Error("Проверьте дату и основание завершения.");
      await save(result.data);
      select("");
      return "Срок действия профиля завершён.";
    });
  }
  return <Disclosure label="Завершить действие профиля">
    <form className="ledger-tax-form" onSubmit={submit}>
      <fieldset disabled={action.busy} className="ledger-tax-fields">
        <FieldGrid>
          <Field label="Профиль для завершения">{control => <select {...control} value={profile?.id ?? ""} onChange={event => select(event.target.value)} required>
            <option value="">Выберите профиль</option>
            {open.map(row => <option key={row.id} value={row.id}>{row.regime.rule} · с {row.startsOn}</option>)}
          </select>}</Field>
          <Field label="Действует до (исключая)">{control => <DateField {...control} name="end" min={profile?.startsOn} required />}</Field>
          <Field label="Причина завершения" wide>{control => <input {...control} name="reason" maxLength={500} required />}</Field>
        </FieldGrid>
        <div><Button rank="secondary" type="submit" disabled={!profile}>Завершить профиль</Button></div>
      </fieldset>
    </form>
    {action.feedback}
  </Disclosure>;
}

type PaymentActions = NonNullable<TaxPlanningOperations["payments"]>;
type ComparisonSelection = Parameters<PaymentActions["match"]>[0];

export function TaxPaymentActions({ selection, payment, annual, operations, refresh }: {
  selection: ComparisonSelection; payment?: Comparison; annual: boolean; operations: PaymentActions; refresh(): Promise<void>;
}) {
  const action = useAction();
  const [annualRows, setAnnualRows] = useState<AnnualPayment[]>();
  const linked = new Set(payment?.payments.map(row => row.id));
  const available = annualRows?.filter(row => !linked.has(row.id)) ?? [];
  function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void action.run(async () => {
      const result = linkAnnualPayment.safeParse({ id: selection.id, paymentId: fields.get("payment"), reason: fields.get("reason") });
      if (!result.success || !available.some(row => row.id === result.data.paymentId)) throw new Error("Выберите архивную оплату и укажите основание.");
      await operations.linkAnnual(result.data);
      await refresh();
      return "Годовая оплата привязана.";
    });
  }
  return <>
    {annual && <section className="ledger-tax-card">
      <h2>Оплата годового обязательства IVA</h2>
      {!annualRows && <div><Button rank="secondary" disabled={action.busy}
        onClick={() => void action.run(async () => setAnnualRows(await operations.annualChoices(selection.id)))}>Найти оплаты в архиве AEAT</Button></div>}
      {annualRows && !available.length && <p>Нет доступных квитанций за этот год.</p>}
      {!!available.length && <form className="ledger-tax-form" onSubmit={link}>
        <fieldset disabled={action.busy} className="ledger-tax-fields">
          <FieldGrid>
            <Field label="Годовая оплата из архива">{control => <select {...control} name="payment" required>
              <option value="">Выберите оплату</option>
              {available.map(row => <option key={row.id} value={row.id}>{row.paidOn} · {row.reference}</option>)}
            </select>}</Field>
            <Field label="Основание привязки">{control => <input {...control} name="reason" required maxLength={500} />}</Field>
          </FieldGrid>
          <div><Button rank="secondary" type="submit">Привязать годовую оплату</Button></div>
        </fieldset>
      </form>}
      {action.feedback}
    </section>}
    {payment?.payments.filter(row => !row.bank).map(row => <BankMatch key={row.id} selection={selection}
      paymentId={row.id} reference={row.reference} operations={operations} refresh={refresh} />)}
  </>;
}

function BankMatch({ selection, paymentId, reference, operations, refresh }: {
  selection: ComparisonSelection; paymentId: string; reference: string; operations: PaymentActions; refresh(): Promise<void>;
}) {
  const action = useAction();
  const [account, select] = useState("");
  const [choices, setChoices] = useState<BankChoice[]>();
  if (!operations.accounts.length) return <p>Загрузите выписку для сверки оплаты с банком.</p>;
  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void action.run(async () => {
      const result = matchPayment.safeParse({ paymentId, account, operationId: fields.get("operation"), reason: fields.get("reason") });
      if (!result.success || !choices?.some(row => row.id === result.data.operationId)) throw new Error("Выберите списание и укажите основание.");
      await operations.match(selection, result.data);
      await refresh();
    });
  }

  return <section className="ledger-tax-card">
    <h3>Списания для оплаты {reference}</h3>
    <FieldGrid>
      <Field label="Счёт для оплаты">{control => <select {...control} value={account} onChange={event => {
        select(event.target.value);
        setChoices(undefined);
      }} disabled={action.busy}>
        <option value="">Выберите счёт</option>
        {operations.accounts.map(item => <option key={item} value={item}>{item}</option>)}
      </select>}</Field>
    </FieldGrid>
    <div><Button rank="secondary" disabled={action.busy || !account} onClick={() => void action.run(async () =>
      setChoices(await operations.bankChoices(selection, paymentId, account)))}>Найти списание</Button></div>
    {choices && !choices.length && <p>Совпадающих списаний в EUR нет.</p>}
    {!!choices?.length && <form className="ledger-tax-form" onSubmit={confirm}>
      <fieldset disabled={action.busy} className="ledger-tax-fields">
        <FieldGrid>
          <Field label="Банковское списание">{control => <select {...control} name="operation" required>
            <option value="">Выберите списание</option>
            {choices.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
          </select>}</Field>
          <Field label="Причина сверки оплаты">{control => <input {...control} name="reason" required maxLength={500} />}</Field>
        </FieldGrid>
        <div><Button rank="secondary" type="submit">Подтвердить списание</Button></div>
      </fieldset>
    </form>}
    {action.feedback}
  </section>;
}
