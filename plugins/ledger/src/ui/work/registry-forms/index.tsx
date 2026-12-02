import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { updateInput } from "../../../core/registry/model.ts";
import { Feedback, Form, useMutation, value as fieldValue } from "../primitives.tsx";
import type { RegistryOperations } from "../types.ts";
import { recordId } from "./ids.ts";

type Editable = typeof updateInput["_output"];
type RecordOf<K extends Editable["kind"]> = Extract<Editable, { kind: K }>;

type FormProps<K extends Editable["kind"]> = {
  value?: RecordOf<K>;
  operations: RegistryOperations;
  onDone(): void;
  records?: readonly { kind: string; id: string }[];
};

function TextField({ label, ...input }: ComponentProps<"input"> & { label: string }) {
  return <label>{label}<input {...input} /></label>;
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

function RegistryForm({ value, operations, onDone, records = [], kind, nameField, label, fields, children }:
  FormProps<Editable["kind"]> & {
    kind: Editable["kind"];
    nameField: "name" | "reference";
    label: string;
    fields(data: FormData): object;
    children: ReactNode;
  }) {
  const mutation = useMutation(onDone);
  return <div>
    <Form label={label} pending={mutation.pending} submit={data => mutation.run(async () => {
      const taken = new Set(records.filter(record => record.kind === kind).map(record => record.id));
      const id = value?.id ?? recordId(fieldValue(data, nameField), taken);
      const result = updateInput.safeParse({ ...value, ...fields(data), kind, id });
      if (!result.success) {
        const [issue] = result.error.issues;
        throw new Error(issue?.path.length ? "Проверьте значения полей." : issue?.message);
      }
      if (value) {
        if (!operations.update) throw new Error("Правка реестра недоступна.");
        await operations.update(result.data);
      } else {
        await operations.add(result.data);
      }
    }, "Запись сохранена.")}>
      {children}
    </Form>
    <Feedback mutation={mutation} />
  </div>;
}

export function BusinessForm(props: FormProps<"business">) {
  const { value } = props;
  return <RegistryForm {...props} kind="business" nameField="name" label="Сохранить предпринимателя" fields={data => ({
    name: readText(data, "name", value?.name), taxId: optional(data, "taxId", value?.taxId), address: optional(data, "address", value?.address),
    bankName: optional(data, "bankName", value?.bankName), iban: optional(data, "iban", value?.iban), bic: optional(data, "bic", value?.bic),
    timeZone: optional(data, "timeZone", value?.timeZone),
  })}>
    <TextField label="Название" name="name" defaultValue={value?.name} required maxLength={500} />
    <TextField label="Налоговый номер" name="taxId" defaultValue={value?.taxId} maxLength={32} />
    <TextField label="Адрес" name="address" defaultValue={value?.address} maxLength={500} />
    <TextField label="Банк" name="bankName" defaultValue={value?.bankName} maxLength={500} />
    <TextField label="IBAN" name="iban" defaultValue={value?.iban} maxLength={500} />
    <TextField label="BIC" name="bic" defaultValue={value?.bic} maxLength={500} />
    <TextField label="Часовой пояс учёта времени" name="timeZone" defaultValue={value?.timeZone} maxLength={64} />
  </RegistryForm>;
}

const taxKinds = {
  es_business: "Испания, компания или предприниматель",
  es_individual: "Испания, частное лицо",
  eu_business: "ЕС, компания с номером НДС",
  eu_individual: "ЕС, частное лицо",
  non_eu_business: "Третья страна, компания",
} satisfies Record<NonNullable<RecordOf<"client">["taxKind"]>, string>;

export function ClientForm({ businesses = [], ...props }: FormProps<"client"> & {
  businesses?: readonly RecordOf<"business">[];
}) {
  const { value } = props;
  return <RegistryForm {...props} kind="client" nameField="name" label="Сохранить клиента" fields={data => ({
    businessId: value?.businessId ?? fieldValue(data, "businessId"),
    name: readText(data, "name", value?.name), legalName: optional(data, "legalName", value?.legalName), address: optional(data, "address", value?.address),
    country: optional(data, "country"), taxId: optional(data, "taxId", value?.taxId), taxKind: optional(data, "taxKind"),
  })}>
    {!value && <label>Предприниматель
      <select name="businessId" required defaultValue={businesses.length === 1 ? businesses[0]?.id : ""}>
        <option value="">Выберите предпринимателя</option>
        {businesses.map(business => <option key={business.id} value={business.id}>{business.name}</option>)}
      </select>
    </label>}
    <TextField label="Название" name="name" defaultValue={value?.name} required maxLength={500} />
    <TextField label="Юридическое название" name="legalName" defaultValue={value?.legalName} maxLength={500} />
    <TextField label="Адрес" name="address" defaultValue={value?.address} maxLength={500} />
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

export function ProjectForm({ clientId, ...props }: FormProps<"project"> & { clientId?: string }) {
  const { value } = props;
  return <RegistryForm {...props} kind="project" nameField="name" label="Сохранить проект" fields={data => ({
    clientId: value?.clientId ?? clientId, name: readText(data, "name", value?.name),
    jiraInstance: optional(data, "jiraInstance", value?.jiraInstance), jiraProjectKey: optional(data, "jiraProjectKey", value?.jiraProjectKey),
  })}>
    <TextField label="Название" name="name" defaultValue={value?.name} required maxLength={500} />
    <TextField label="Инстанс Jira" name="jiraInstance" defaultValue={value?.jiraInstance} maxLength={500} />
    <TextField label="Ключ проекта Jira" name="jiraProjectKey" defaultValue={value?.jiraProjectKey} maxLength={128}
      pattern="[A-Z][A-Z0-9_]*" />
  </RegistryForm>;
}

export function ContractForm({ clientId, ...props }: FormProps<"contract"> & { clientId?: string }) {
  const { value } = props;
  const previous = value?.conversion;
  const sourceLabel = useId();
  const [conversion, setConversion] = useState(previous?.kind ?? "none");
  return <RegistryForm {...props} kind="contract" nameField="reference" label="Сохранить договор" fields={data => {
    const term = fieldValue(data, "paymentTermDays");
    const source = readText(data, "source");
    const previousSource = previous?.kind === "cbr_surcharge" ? previous.source : undefined;
    return {
      clientId: value?.clientId ?? clientId, reference: readText(data, "reference", value?.reference),
      paymentTermDays: term === "" ? undefined : Number(term),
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
    <label>Правило пересчёта
      <select value={conversion} onChange={event => setConversion(event.target.value === "cbr_surcharge" ? "cbr_surcharge" : "none")}>
        <option value="none">Без пересчёта</option>
        <option value="cbr_surcharge">Курс ЦБ РФ с надбавкой</option>
      </select>
    </label>
    {conversion === "cbr_surcharge" && <>
      <TextField label="Надбавка, ₽ за евро" name="surcharge" inputMode="decimal" required
        defaultValue={previous?.kind === "cbr_surcharge" ? previous.surcharge : undefined} />
      <label><span id={sourceLabel}>Основание</span>
        <textarea aria-labelledby={sourceLabel} name="source" rows={2}
          defaultValue={previous?.kind === "cbr_surcharge" ? previous.source : undefined} />
      </label>
    </>}
  </RegistryForm>;
}
