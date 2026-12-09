import { useState } from "react";
import { accountInput, ownerAccount, type AccountView } from "../../core/accounts/model.ts";
import { dataValue, minorUnits, useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { countryChoices, kindLabels, parseCurrencies, purposeLabels } from "./model.ts";

/** What the screen sends: the open description, and requisites unless the stored ones are kept. */
export type AccountPayload = Record<string, unknown>;

const optional = (data: FormData, key: string) => dataValue(data, key) || undefined;

function requisitesOf(data: FormData, scheme: string, currencies: readonly string[]) {
  if (scheme === "ru") {
    return { scheme, account: dataValue(data, "account"), bik: dataValue(data, "bik"),
      correspondentAccount: dataValue(data, "correspondentAccount"), inn: dataValue(data, "inn"), kpp: dataValue(data, "kpp"),
      bankName: dataValue(data, "bankName") };
  }
  const correspondents = currencies.length > 1 ? currencies.flatMap(currency => {
    const bic = dataValue(data, `bic-${currency}`).toUpperCase();
    return bic ? [{ currency, bic, bank: optional(data, `bank-${currency}`), account: optional(data, `account-${currency}`) }] : [];
  }) : [];
  return { scheme, iban: dataValue(data, "iban"), bic: dataValue(data, "bic").toUpperCase(), bankAddress: optional(data, "bankAddress"),
    ...(correspondents.length ? { correspondents } : {}) };
}

/** Create or edit an account. On edit the requisites stay as stored unless the owner chooses to replace them. */
export function AccountForm({ initial, save, cancel }: {
  initial?: AccountView; save(payload: AccountPayload): Promise<void>; cancel(): void;
}) {
  const action = useAction();
  const [kind, setKind] = useState<string>(initial?.kind ?? "current");
  const [scheme, setScheme] = useState<string>(initial?.scheme ?? "sepa");
  const [currencies, setCurrencies] = useState((initial?.currencies ?? ["EUR"]).join(", "));
  const [replace, setReplace] = useState(!initial || !initial.complete);
  const listed = parseCurrencies(currencies);
  // A savings account (small slice 14) is kept without requisites: no holder or requisites to enter.
  const savings = kind === "savings";
  const known = countryChoices.some(choice => choice.id === initial?.country);
  return <form className="ledger-bank-import ledger-account-form" aria-label={initial ? "Изменение счёта" : "Новый счёт"} onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void action.run(async () => {
      const payload: AccountPayload = {
        bank: dataValue(data, "bank"), holder: optional(data, "holder"), country: dataValue(data, "country").toUpperCase(),
        purpose: dataValue(data, "purpose"), kind, currencies: listed, openedOn: optional(data, "openedOn"),
        ...(initial?.businessId ? { businessId: initial.businessId } : {}),
        ...(initial?.closedOn ? { closedOn: initial.closedOn } : {}),
      };
      if (!savings && replace) {
        payload.requisites = requisitesOf(data, scheme, listed);
        if (kind === "credit") {
          payload.credit = { contractNumber: dataValue(data, "contractNumber"), limitMinor: minorUnits(dataValue(data, "limit"), 2, 20),
            topUp: { account: dataValue(data, "topUpAccount"), purpose: dataValue(data, "topUpPurpose") } };
        }
      } else if (!savings) payload.keepRequisites = true;
      // The server's own check refuses the same; here the owner learns which field is wrong.
      const { keepRequisites: _, ...draft } = payload;
      const checked = (replace || savings ? accountInput : ownerAccount).safeParse({ ...draft, id: initial?.id ?? "acct-new",
        ...(replace || savings ? {} : { kind: "current", credit: undefined }) });
      if (!checked.success) throw new Error(checked.error.issues[0]?.message ?? "Проверьте поля счёта.");
      await save(payload);
    });
  }}>
    <fieldset disabled={action.busy}>
      <FieldGrid>
        <Field label="Банк">{control => <input {...control} name="bank" required maxLength={500} defaultValue={initial?.bank} />}</Field>
        <Field label="Получатель, как в банке">{control => <input {...control} name="holder" maxLength={500} required={replace && !savings}
          defaultValue={initial?.holder} />}</Field>
        <Field label="Страна">{control => <select {...control} name="country" required defaultValue={initial?.country ?? "ES"}>
          {countryChoices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
          {initial && !known && <option value={initial.country}>{initial.country}</option>}
        </select>}</Field>
        <Field label="Назначение">{control => <select {...control} name="purpose" required defaultValue={initial?.purpose ?? "personal"}>
          {Object.entries(purposeLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>}</Field>
        <Field label="Вид счёта">{control => <select {...control} value={kind} onChange={event => {
          setKind(event.currentTarget.value);
          // Another kind asks for other fields: an error about a field it may no longer show goes (review of small slice 14).
          action.clear();
        }}>
          {/* A wallet is opened from «Бюджет»: it has no requisites to enter here. */}
          {Object.entries(kindLabels).filter(([id]) => id !== "cash").map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>}</Field>
        <Field label="Валюты" hint="Коды через запятую: EUR, USD">{control => <input {...control} required value={currencies}
          pattern="\s*[A-Za-z]{3}(\s*[,; ]\s*[A-Za-z]{3})*\s*" onChange={event => setCurrencies(event.currentTarget.value)} />}</Field>
        <Field label="Открыт">{control => <DateField {...control} name="openedOn" defaultValue={initial?.openedOn} />}</Field>
      </FieldGrid>
      {savings && <p className="ledger-bank-note">Накопительный счёт ведётся без реквизитов: его не предлагают для расчётов
        договора и для реквизитов в счёте, он не печатается в документах.</p>}
      {initial && !savings && <div className="ledger-bank-actions">
        <Button rank="quiet" aria-pressed={replace} onClick={() => setReplace(value => !value)}>
          {replace ? (initial.complete ? "Оставить прежние реквизиты" : "Сохранить без реквизитов")
            : (initial.complete ? "Заменить реквизиты" : "Заполнить реквизиты")}</Button>
      </div>}
      {replace && !savings && <>
        <FieldGrid>
          <Field label="Реквизиты">{control => <select {...control} value={scheme} onChange={event => setScheme(event.currentTarget.value)}>
            <option value="sepa">IBAN и BIC (SEPA)</option>
            <option value="ru">Российский счёт</option>
          </select>}</Field>
          {scheme === "sepa" ? <>
            <Field label="IBAN">{control => <input {...control} name="iban" required maxLength={42} autoComplete="off" />}</Field>
            <Field label="BIC / SWIFT">{control => <input {...control} name="bic" required maxLength={11} autoComplete="off" />}</Field>
            <Field label="Адрес банка">{control => <input {...control} name="bankAddress" maxLength={500} />}</Field>
          </> : <>
            <Field label="Номер счёта">{control => <input {...control} name="account" required inputMode="numeric" pattern="\d{20}" autoComplete="off" />}</Field>
            <Field label="БИК">{control => <input {...control} name="bik" required inputMode="numeric" pattern="\d{9}" />}</Field>
            <Field label="Корр. счёт">{control => <input {...control} name="correspondentAccount" required inputMode="numeric" pattern="\d{20}" />}</Field>
            <Field label="ИНН банка">{control => <input {...control} name="inn" required inputMode="numeric" pattern="\d{10}" />}</Field>
            <Field label="КПП банка">{control => <input {...control} name="kpp" required inputMode="numeric" pattern="\d{9}" />}</Field>
            <Field label="Название банка">{control => <input {...control} name="bankName" required maxLength={500} />}</Field>
          </>}
        </FieldGrid>
        {scheme === "sepa" && listed.length > 1 && listed.map(currency => <FieldGrid key={currency}>
          <Field label={`${currency}: BIC корреспондента`}>{control => <input {...control} name={`bic-${currency}`} maxLength={11} />}</Field>
          <Field label={`${currency}: банк-корреспондент`}>{control => <input {...control} name={`bank-${currency}`} maxLength={500} />}</Field>
          <Field label={`${currency}: счёт у корреспондента`}>{control => <input {...control} name={`account-${currency}`} maxLength={34} />}</Field>
        </FieldGrid>)}
        {kind === "credit" && <FieldGrid>
          <Field label="Номер договора">{control => <input {...control} name="contractNumber" required maxLength={40} autoComplete="off" />}</Field>
          <Field label="Кредитный лимит">{control => <input {...control} name="limit" required inputMode="decimal" />}</Field>
          <Field label="Счёт для пополнения" hint="Транзитный счёт банка">{control =>
            <input {...control} name="topUpAccount" required maxLength={40} autoComplete="off" />}</Field>
          <Field label="Назначение пополнения" hint="С номером договора">{control =>
            <input {...control} name="topUpPurpose" required maxLength={500} />}</Field>
        </FieldGrid>}
      </>}
      <div className="ledger-bank-actions">
        <Button rank="primary" type="submit">{initial ? "Сохранить счёт" : "Добавить счёт"}</Button>
        <Button rank="quiet" onClick={cancel}>Отменить</Button>
      </div>
    </fieldset>
    {action.busy && <p role="status">Выполняется запрос…</p>}
    {action.feedback}
  </form>;
}
