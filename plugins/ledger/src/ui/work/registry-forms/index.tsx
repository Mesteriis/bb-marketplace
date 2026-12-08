import { useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Field } from "../../kit/field.tsx";
import { conversionCurrencyMessage, updateInput } from "../../../core/registry/model.ts";
import { isTimeZone } from "../../../core/time/time-zone.ts";
import { Feedback, Form, useMutation, value as fieldValue } from "../primitives.tsx";
import type { RegistryOperations } from "../types.ts";
import { recordId } from "./ids.ts";
import { taxKinds } from "../clients-model.ts";
import { JiraProjectFields, type ProjectJira } from "./jira-project.tsx";

type Editable = typeof updateInput["_output"];
type RecordOf<K extends Editable["kind"]> = Extract<Editable, { kind: K }>;

type FormProps<K extends Editable["kind"]> = {
  value?: RecordOf<K>;
  operations: Pick<RegistryOperations, "add" | "update">;
  onDone(): void;
  records?: readonly { kind: string; id: string }[];
  /** One primary action per screen: a form beside the screen's own primary submits with a secondary button. */
  rank?: "primary" | "secondary";
};

/** `wide` spans the whole field row so long names and addresses stay readable. */
function TextField({ label, wide, ...input }: ComponentProps<"input"> & { label: string; wide?: boolean }) {
  return <Field label={label} wide={wide}>{control => <input {...input} {...control}
    aria-describedby={[input["aria-describedby"], control["aria-describedby"]].filter(Boolean).join(" ") || undefined}
    aria-invalid={input["aria-invalid"] ?? control["aria-invalid"]} />}</Field>;
}

function readText(data: FormData, key: string, previous?: string) {
  const entry = data.get(key);
  const text = typeof entry === "string" ? entry : "";
  // Single-line inputs strip line breaks. Keep the stored text if the displayed value was left alone.
  return previous !== undefined && text === previous.replace(/[\r\n]/g, "") ? previous : text;
}

function optional(data: FormData, key: string, previous?: string) {
  return readText(data, key, previous) || undefined;
}

function RegistryForm({ value, operations, onDone, records = [], rank, kind, nameField, label, fields, validate, children }:
  FormProps<Editable["kind"]> & {
    kind: Editable["kind"];
    nameField: "name" | "reference";
    label: string;
    fields(data: FormData): object;
    validate?(data: FormData): boolean;
    children: ReactNode;
  }) {
  const mutation = useMutation(onDone);
  const expected = useRef(value);
  return <div>
    <Form rank={rank} label={label} pending={mutation.pending} resetOnSuccess={!value} submit={async data => {
      if (validate && !validate(data)) return false;
      return mutation.run(async () => {
        const taken = new Set(records.filter(record => record.kind === kind).map(record => record.id));
        const id = value?.id ?? recordId(fieldValue(data, nameField), taken);
        const body = Object.fromEntries(Object.entries({ ...value, ...fields(data), kind, id })
          .filter(([, field]) => field !== undefined));
        const result = updateInput.safeParse(body);
        if (!result.success) {
          const [issue] = result.error.issues;
          throw new Error(issue?.path.length ? "Проверьте значения полей." : issue?.message);
        }
        if (value) {
          if (!operations.update) throw new Error("Правка реестра недоступна.");
          const saved = await operations.update(result.data, expected.current ?? value);
          expected.current = updateInput.parse(saved);
        } else {
          await operations.add(result.data);
        }
      }, "Запись сохранена.");
    }}>
      {children}
    </Form>
    <Feedback mutation={mutation} />
  </div>;
}

const timeZones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];

/** `showTimeZone` follows `businessUsesTimeZone`; a hidden zone keeps its stored value on save. */
export function BusinessForm({ showTimeZone, ...props }: FormProps<"business"> & { showTimeZone: boolean }) {
  const { value } = props;
  const zoneId = useId();
  const [zoneError, setZoneError] = useState(false);
  return <RegistryForm {...props} kind="business" nameField="name" label="Сохранить предпринимателя" validate={data => {
    if (!showTimeZone) return true;
    const timeZone = optional(data, "timeZone", value?.timeZone);
    const invalid = timeZone !== undefined && !isTimeZone(timeZone);
    setZoneError(invalid);
    return !invalid;
  }} fields={data => ({
    name: readText(data, "name", value?.name), taxId: optional(data, "taxId", value?.taxId), address: optional(data, "address", value?.address),
        // IBAN and BIC moved to the owner's accounts: the stored values stay as they were.
    bankName: optional(data, "bankName", value?.bankName), iban: value?.iban, bic: value?.bic,
    timeZone: showTimeZone ? optional(data, "timeZone", value?.timeZone) : value?.timeZone,
    // The organisation card is edited in its own form: kept as it is.
    card: value?.card,
  })}>
    <TextField label="Название" name="name" defaultValue={value?.name} required maxLength={500} wide />
    <TextField label="Налоговый номер" name="taxId" defaultValue={value?.taxId} maxLength={32} />
    <TextField label="Адрес" name="address" defaultValue={value?.address} maxLength={500} wide />
    <TextField label="Банк" name="bankName" defaultValue={value?.bankName} maxLength={500} />
    <div className="ledger-field ledger-field-wide"><small className="ledger-field-hint">IBAN и BIC ведутся в разделе
      «Банковские счета»: счёт назначения «Предпринимательский» с этим предпринимателем.
      {value?.iban ? ` Прежний IBAN •• ${value.iban.replace(/\s+/g, "").slice(-4)} перенесён туда.` : ""}</small></div>
    {showTimeZone && <div className="lw-time-zone">
      <TextField label="Часовой пояс учёта времени" name="timeZone" defaultValue={value?.timeZone} maxLength={64}
        list={timeZones.length ? zoneId : undefined} onChange={() => setZoneError(false)}
        aria-invalid={zoneError || undefined} aria-describedby={zoneError ? `${zoneId}-error ${zoneId}-help` : `${zoneId}-help`} />
      {timeZones.length > 0 && <datalist id={zoneId}>
        {timeZones.map(zone => <option key={zone} value={zone} />)}
      </datalist>}
      {zoneError && <p id={`${zoneId}-error`} className="lw-notice" role="alert">Укажите допустимый часовой пояс.</p>}
      <small id={`${zoneId}-help`}>
        <span>Изменение вступит в силу после перезапуска плагина.</span>{" "}
        <span>Смена пояса меняет дни перенесённых списаний на границе суток, если у списания известно время начала; остальные остаются в днях московского времени.</span>
      </small>
    </div>}
  </RegistryForm>;
}


export function ClientForm({ businesses = [], ...props }: FormProps<"client"> & {
  businesses?: readonly RecordOf<"business">[];
}) {
  const { value } = props;
  return <RegistryForm {...props} kind="client" nameField="name" label="Сохранить клиента" fields={data => ({
    businessId: value?.businessId ?? fieldValue(data, "businessId"),
    name: readText(data, "name", value?.name), legalName: optional(data, "legalName", value?.legalName), address: optional(data, "address", value?.address),
    country: optional(data, "country"), taxId: optional(data, "taxId", value?.taxId), taxKind: optional(data, "taxKind"),
    card: value?.card,
  })}>
    {!value && <label>Предприниматель
      <select name="businessId" required defaultValue={businesses.length === 1 ? businesses[0]?.id : ""}>
        <option value="">Выберите предпринимателя</option>
        {businesses.map(business => <option key={business.id} value={business.id}>{business.name}</option>)}
      </select>
    </label>}
    <TextField label="Название" name="name" defaultValue={value?.name} required maxLength={500} wide />
    <TextField label="Юридическое название" name="legalName" defaultValue={value?.legalName} maxLength={500} />
    <TextField label="Адрес" name="address" defaultValue={value?.address} maxLength={500} wide />
    <TextField label="Код страны" name="country" defaultValue={value?.country} maxLength={2} pattern="[A-Z]{2}" title="Две латинские буквы, например ES" />
    <TextField label="Налоговый номер" name="taxId" defaultValue={value?.taxId} maxLength={32} />
    <label>Тип для налогов
      <select name="taxKind" defaultValue={value?.taxKind ?? ""}>
        <option value="">Не указан</option>
        {Object.entries(taxKinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
      </select>
    </label>
  </RegistryForm>;
}

export function ProjectForm({ clientId, jira, ...props }: FormProps<"project"> & { clientId?: string; jira?: ProjectJira }) {
  const { value } = props;
  return <RegistryForm {...props} kind="project" nameField="name" label="Сохранить проект" fields={data => {
    const jiraInstance = optional(data, "jiraInstance", value?.jiraInstance);
    return {
      clientId: value?.clientId ?? clientId, name: readText(data, "name", value?.name),
      jiraInstance, jiraProjectKey: jiraInstance ? optional(data, "jiraProjectKey", value?.jiraProjectKey) : undefined,
    };
  }}>
    <TextField label="Название" name="name" defaultValue={value?.name} required maxLength={500} />
    <JiraProjectFields jira={jira ?? { connections: [] }} instance={value?.jiraInstance} projectKey={value?.jiraProjectKey} />
  </RegistryForm>;
}

export function ContractForm({ clientId, ...props }: FormProps<"contract"> & { clientId?: string }) {
  const { value } = props;
  const previous = value?.conversion;
  const sourceLabel = useId();
  const [conversion, setConversion] = useState(previous?.kind ?? "none");
  return <RegistryForm {...props} kind="contract" nameField="reference" label="Сохранить договор" fields={data => {
    const term = fieldValue(data, "paymentTermDays");
    const retention = fieldValue(data, "irpfRetention");
    const language = fieldValue(data, "documentLanguage");
    const source = readText(data, "source");
    const previousSource = previous?.kind === "cbr_surcharge" ? previous.source : undefined;
    return {
      clientId: value?.clientId ?? clientId, reference: readText(data, "reference", value?.reference),
      paymentTermDays: term === "" ? undefined : Number(term),
      irpfRetention: retention === "15" || retention === "7" ? retention : undefined,
      documentLanguage: language === "en" || language === "es" ? language : undefined,
      conversion: conversion === "cbr_surcharge"
        ? {
          kind: conversion, surcharge: fieldValue(data, "surcharge"),
          source: source === previousSource?.replace(/\r\n?/g, "\n") ? previousSource : source,
        }
        : value && !previous ? undefined : { kind: "none" },
    };
  }}>
    <TextField label="Номер договора" name="reference" defaultValue={value?.reference} required maxLength={500} />
    <TextField label="Срок оплаты, дней" name="paymentTermDays" type="number" min={0} max={365} defaultValue={value?.paymentTermDays} />
    <label>Удержание IRPF клиентом
      <select name="irpfRetention" defaultValue={value?.irpfRetention ?? ""}>
        <option value="">Не задано</option>
        <option value="15">15 %</option>
        <option value="7">7 % (первые годы деятельности)</option>
      </select>
    </label>
    <label>Язык счетов и документов
      <select name="documentLanguage" defaultValue={value?.documentLanguage ?? ""}>
        <option value="">По клиенту: испанский для Испании, английский для остальных</option>
        <option value="es">Испанский</option>
        <option value="en">Английский (реквизиты — и по-испански)</option>
      </select>
    </label>
    <label>Правило пересчёта
      <select value={conversion} onChange={event => setConversion(event.target.value === "cbr_surcharge" ? "cbr_surcharge" : "none")}>
        <option value="none">Без пересчёта</option>
        <option value="cbr_surcharge">Курс ЦБ РФ с надбавкой</option>
      </select>
    </label>
    {conversion === "cbr_surcharge" && <>
      <small>{conversionCurrencyMessage}</small>
      <TextField label="Надбавка, ₽ за евро" name="surcharge" inputMode="decimal" required
        defaultValue={previous?.kind === "cbr_surcharge" ? previous.surcharge : undefined} />
      <label><span id={sourceLabel}>Основание</span>
        <textarea aria-labelledby={sourceLabel} name="source" rows={2}
          defaultValue={previous?.kind === "cbr_surcharge" ? previous.source : undefined} />
      </label>
    </>}
  </RegistryForm>;
}
