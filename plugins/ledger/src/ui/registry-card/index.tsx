// «Реквизиты для договора и оплаты» of a business or a client — a subsection of the business's or the client's own section
// (its heading one level below theirs) (the owner's request of 08.12.2026): the card as the
// counterparty will read it (the IRPF method and social security marked as staying in Ledger), warnings on an IBAN and a
// NIF-IVA, the export in PDF or DOCX in RU / EN / ES, and the form with what is not filled listed. Saving writes the
// record through the registry (the same card again changes nothing).
import { useEffect, useState, type FormEvent } from "react";
import {
  cardBanks, cardSections, cardWarnings, emptyCardFields, organizationCard,
  type CardAddress, type CardBank, type CardLanguage, type CardRecord, type OrganizationCard,
} from "../../core/registry/card.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import { unfitLink } from "./links.ts";
import "./registry-card.css";

export type AccountOption = { id: string; label: string; currency: string };
export type CardFile = { name: string; contentType: string; contentBase64: string };
export type CardPort<T extends CardRecord> = {
  save(next: T, expected: T): Promise<unknown>;
  exportCard?(kind: T["kind"], id: string, language: CardLanguage, format: "pdf" | "docx"): Promise<CardFile>;
  /** A business's accounts in «Банковские счета» to link (masked). */
  accounts?(businessId: string): Promise<{ items: AccountOption[]; linked?: { id: string; label: string }[] }>;
};

const languages: Record<CardLanguage, string> = { ru: "Русский", en: "English", es: "Español" };

function download(file: CardFile) {
  const blob = new Blob([Uint8Array.from(atob(file.contentBase64), char => char.charCodeAt(0))], { type: file.contentType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const value = (data: FormData, name: string) => {
  const raw = data.get(name);
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
};
/** An object without its undefined fields; `undefined` when nothing is left. */
function compact<T extends Record<string, unknown>>(object: T): T | undefined {
  const entries = Object.entries(object).filter(([, item]) => item !== undefined);
  return entries.length ? Object.fromEntries(entries) as T : undefined;
}
const addressKeys = [["street", "Улица, дом"], ["postalCode", "Индекс"], ["city", "Город"], ["province", "Провинция"], ["region", "Регион"],
  ["country", "Страна"]] as const;
const readAddress = (data: FormData, prefix: string) => compact(Object.fromEntries(addressKeys.map(([key]) => [key, value(data, `${prefix}.${key}`)])) as CardAddress);

/** Activities typed one per line: «IAE 763 — Programadores…». */
function readActivities(text: string | undefined) {
  return (text ?? "").split("\n").map(line => line.trim()).filter(Boolean).map(line => {
    const [, system, code, name] = /^(IAE|CNAE)?\s*([^\s—-]+)\s*(?:[—-]\s*(.*))?$/u.exec(line) ?? [];
    return { system: (system ?? "other") as "IAE" | "CNAE" | "other", code: code ?? line, ...name?.trim() ? { name: name.trim() } : {} };
  });
}
const activitiesText = (card: OrganizationCard) => (card.activities ?? [])
  .map(row => `${row.system === "other" ? "" : `${row.system} `}${row.code}${row.name ? ` — ${row.name}` : ""}`).join("\n");

function AddressFields({ prefix, legend, value: current }: { prefix: string; legend: string; value?: CardAddress }) {
  return <fieldset className="ledger-card-fieldset"><legend>{legend}</legend><FieldGrid>
    {addressKeys.map(([key, label]) => <Field key={key} label={label}>{control =>
      <input {...control} name={`${prefix}.${key}`} defaultValue={current?.[key] ?? ""} maxLength={key === "street" ? 300 : 120} />}</Field>)}
  </FieldGrid></fieldset>;
}

/** The server's own refusal (a link that does not fit, a sign out of the font) when the client error carries it; else its message. */
const refusal = (failure: unknown) => failure instanceof Error
  ? (failure as Error & { reason?: string }).reason ?? failure.message : undefined;


/** A business's accounts from «Банковские счета» (the one source of its bank details): which, and the main one. */
function AccountChoice({ options, linked = [], links, onChange }: { options: readonly AccountOption[]; linked?: readonly { id: string; label: string }[];
  links: readonly { id: string; primary: boolean }[]; onChange(next: { id: string; primary: boolean }[]): void }) {
  const chosen = new Set(links.map(link => link.id));
  const primary = links.find(link => link.primary)?.id ?? links[0]?.id;
  const set = (ids: string[], main?: string) => onChange(ids.map(id => ({ id, primary: id === (main && ids.includes(main) ? main : ids[0]) })));
  return <fieldset className="ledger-card-fieldset"><legend>Счета для оплаты — из «Банковских счетов»</legend>
    {options.length ? options.map(option => <div key={option.id} className="ledger-card-actions">
      <label className="ledger-card-check"><input type="checkbox" checked={chosen.has(option.id)} onChange={event => set(event.target.checked
        ? [...links.map(link => link.id), option.id] : links.map(link => link.id).filter(id => id !== option.id), primary)} /> {option.label}</label>
      {chosen.has(option.id) && <label className="ledger-card-check"><input type="radio" name="primary-account" checked={primary === option.id}
        onChange={() => set(links.map(link => link.id), option.id)} /> Основной</label>}
    </div>) : <p className="ledger-card-muted">У предпринимателя нет счетов в «Банковских счетах»: добавьте счёт назначения «Предпринимательский».</p>}
    {/* A link that stopped fitting (closed, gone, another business's): shown so that it can be removed (review 2). */}
    {links.flatMap((link, index) => options.some(option => option.id === link.id) ? [] : [<div key={link.id} className="ledger-card-actions">
      <label className="ledger-card-check"><input type="checkbox" checked onChange={() => set(links.map(item => item.id).filter(id => id !== link.id), primary)} />
        {` ${unfitLink(index, linked.find(item => item.id === link.id)?.label)}`}</label></div>])}
    <p className="ledger-card-muted">IBAN, BIC, банк и его адрес правятся в «Банковских счетах»; карточка хранит только ссылку.</p>
  </fieldset>;
}

function CardForm<T extends CardRecord>({ record, port, options, linked, onDone, onCancel }: { record: T; port: CardPort<T>; options: readonly AccountOption[];
  linked: readonly { id: string; label: string }[];
  onDone(): void; onCancel(): void }) {
  const card = record.card ?? {};
  const business = record.kind === "business";
  const [links, setLinks] = useState(card.accounts ?? []);
  // A client keeps its own accounts; a business links «Банковские счета».
  const [banks, setBanks] = useState<(Partial<CardBank> & { key: number })[]>(() => business ? [] : cardBanks(record).map((bank, key) => ({ ...bank, key })));
  const [notice, setNotice] = useState(Boolean(card.noticeAddress));
  const [place, setPlace] = useState(Boolean(card.activityAddress));
  const [basis, setBasis] = useState(card.signatory?.basis ?? "own");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const signer = value(data, "signatory.name");
    const draft = compact({
      legalStatus: value(data, "legalStatus"), vatId: value(data, "vatId"), roi: data.get("roi") === "on" ? true : card.roi === undefined ? undefined : false,
      taxAddress: readAddress(data, "tax"), noticeAddress: notice ? readAddress(data, "notice") : undefined,
      activityAddress: place ? readAddress(data, "place") : undefined, startedOn: value(data, "startedOn"),
      signatory: signer ? basis === "own" ? { basis: "own" as const, name: signer }
        : { basis: "position" as const, name: signer, position: value(data, "signatory.position") ?? "—", ...value(data, "signatory.authority") ? { authority: value(data, "signatory.authority") } : {} } : undefined,
      activities: readActivities(value(data, "activities")).length ? readActivities(value(data, "activities")) : undefined,
      regimes: compact({ iva: value(data, "regimes.iva"), irpf: business ? value(data, "regimes.irpf") : card.regimes?.irpf,
        social: business ? value(data, "regimes.social") : card.regimes?.social }),
      contacts: compact({ phone: value(data, "contacts.phone"), email: value(data, "contacts.email"), web: value(data, "contacts.web") }),
      banks: banks.length ? banks.map((bank, index) => compact({ bank: value(data, `bank.${index}.bank`), bankAddress: value(data, `bank.${index}.bankAddress`),
        holder: value(data, `bank.${index}.holder`), iban: value(data, `bank.${index}.iban`) ?? "", bic: value(data, `bank.${index}.bic`),
        currency: value(data, `bank.${index}.currency`)?.toUpperCase(), primary: data.get("primary") === String(index) })) : undefined,
      accounts: business && links.length ? links : undefined,
    } satisfies Record<string, unknown>);
    const parsed = organizationCard.safeParse(draft ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(`Проверьте поле ${issue?.path.join(".") ?? ""}: ${issue?.message ?? "значение не подходит"}.`);
      return;
    }
    const next = { ...record, card: Object.keys(parsed.data).length ? parsed.data : undefined } as T;
    if (!next.card) delete (next as { card?: unknown }).card;
    setBusy(true);
    setError(undefined);
    port.save(next, record).then(onDone, (failure: unknown) => setError(refusal(failure) ?? "Карточка не сохранена."))
      .finally(() => setBusy(false));
  }

  const empty = emptyCardFields(record, business && card.accounts?.length ? card.accounts.map(() => ({ iban: "", primary: false })) : undefined);
  return <form className="ledger-card-form" aria-label="Правка карточки организации" onSubmit={submit}>
    {empty.length > 0 && <Notice label="Не заполнено">{empty.join(", ")}.</Notice>}
    <FieldGrid>
      <Field label="Правовой статус" wide>{control => <input {...control} name="legalStatus" defaultValue={card.legalStatus ?? ""} maxLength={200} />}</Field>
      <Field label="Номер НДС ЕС (NIF-IVA)">{control => <input {...control} name="vatId" defaultValue={card.vatId ?? ""} maxLength={32} />}</Field>
      <Field label="Дата начала деятельности">{control => <DateField {...control} name="startedOn" defaultValue={card.startedOn} />}</Field>
    </FieldGrid>
    <label className="ledger-card-check"><input type="checkbox" name="roi" defaultChecked={card.roi === true} /> Зарегистрирован в ROI (внутрисоюзные операции)</label>
    <AddressFields prefix="tax" legend="Налоговый адрес" value={card.taxAddress} />
    <label className="ledger-card-check"><input type="checkbox" checked={!notice} onChange={event => setNotice(!event.target.checked)} /> Адрес для уведомлений совпадает с налоговым</label>
    {notice && <AddressFields prefix="notice" legend="Адрес для уведомлений и счетов" value={card.noticeAddress} />}
    <label className="ledger-card-check"><input type="checkbox" checked={!place} onChange={event => setPlace(!event.target.checked)} /> Место деятельности совпадает с налоговым</label>
    {place && <AddressFields prefix="place" legend="Место ведения деятельности" value={card.activityAddress} />}
    <fieldset className="ledger-card-fieldset"><legend>Кто подписывает договор</legend><FieldGrid>
      <Field label="Имя">{control => <input {...control} name="signatory.name" defaultValue={card.signatory?.name ?? ""} maxLength={200} />}</Field>
      <Field label="Основание">{control => <select {...control} value={basis} onChange={event => setBasis(event.target.value as "own" | "position")}>
        <option value="own">От своего имени</option><option value="position">По должности (юрлицо)</option></select>}</Field>
      {basis === "position" && <>
        <Field label="Должность">{control => <input {...control} name="signatory.position" defaultValue={card.signatory?.basis === "position" ? card.signatory.position : ""} maxLength={200} />}</Field>
        <Field label="Основание полномочий">{control => <input {...control} name="signatory.authority" defaultValue={card.signatory?.basis === "position" ? card.signatory.authority ?? "" : ""} maxLength={300} />}</Field>
      </>}
    </FieldGrid></fieldset>
    <FieldGrid>
      <Field label="Коды деятельности" hint="По одному в строке: «IAE 763 — Programadores…», «CNAE 6201 — …»." wide>{control =>
        <textarea {...control} name="activities" rows={3} defaultValue={activitiesText(card)} />}</Field>
      <Field label="Режим IVA">{control => <input {...control} name="regimes.iva" defaultValue={card.regimes?.iva ?? ""} maxLength={200} />}</Field>
      {business && <Field label="Метод IRPF" hint="Только в программе, в выгрузку не идёт.">{control => <input {...control} name="regimes.irpf" defaultValue={card.regimes?.irpf ?? ""} maxLength={200} />}</Field>}
      {business && <Field label="Соцстрах" hint="Только в программе, в выгрузку не идёт.">{control => <input {...control} name="regimes.social" defaultValue={card.regimes?.social ?? ""} maxLength={200} />}</Field>}
      <Field label="Телефон">{control => <input {...control} name="contacts.phone" type="tel" defaultValue={card.contacts?.phone ?? ""} maxLength={60} />}</Field>
      <Field label="Электронная почта">{control => <input {...control} name="contacts.email" type="email" defaultValue={card.contacts?.email ?? ""} maxLength={254} />}</Field>
      <Field label="Сайт">{control => <input {...control} name="contacts.web" defaultValue={card.contacts?.web ?? ""} maxLength={300} />}</Field>
    </FieldGrid>
    {business && <AccountChoice options={options} linked={linked} links={links} onChange={setLinks} />}
    {!business && banks.map((bank, index) => <fieldset key={bank.key} className="ledger-card-fieldset"><legend>Банковский счёт {index + 1}</legend><FieldGrid>
      <Field label="IBAN">{control => <input {...control} name={`bank.${index}.iban`} required defaultValue={bank.iban ?? ""} maxLength={42} />}</Field>
      <Field label="BIC / SWIFT">{control => <input {...control} name={`bank.${index}.bic`} defaultValue={bank.bic ?? ""} maxLength={11} />}</Field>
      <Field label="Банк">{control => <input {...control} name={`bank.${index}.bank`} defaultValue={bank.bank ?? ""} maxLength={200} />}</Field>
      <Field label="Адрес банка">{control => <input {...control} name={`bank.${index}.bankAddress`} defaultValue={bank.bankAddress ?? ""} maxLength={300} />}</Field>
      <Field label="Получатель" hint="Пусто — название организации.">{control => <input {...control} name={`bank.${index}.holder`} defaultValue={bank.holder ?? ""} maxLength={300} />}</Field>
      <Field label="Валюта">{control => <input {...control} name={`bank.${index}.currency`} defaultValue={bank.currency ?? ""} maxLength={3} />}</Field>
    </FieldGrid>
      <div className="ledger-card-actions">
        <label className="ledger-card-check"><input type="radio" name="primary" value={String(index)} defaultChecked={bank.primary ?? index === 0} /> Основной</label>
        <Button rank="quiet" onClick={() => setBanks(current => current.filter(item => item.key !== bank.key))}>Убрать счёт</Button>
      </div>
    </fieldset>)}
    {!business && <div className="ledger-card-actions">
      <Button rank="secondary" onClick={() => setBanks(current => [...current, { key: Math.max(0, ...current.map(item => item.key)) + 1, primary: !current.length }])}>Добавить счёт</Button>
    </div>}
    {error && <Notice tone="error">{error}</Notice>}
    <div className="ledger-card-actions">
      <Button rank="primary" type="submit" disabled={busy}>Сохранить карточку</Button>
      <Button rank="quiet" disabled={busy} onClick={onCancel}>Отмена</Button>
    </div>
    <p className="ledger-card-muted">Ledger не проверяет реквизиты по реестрам: IBAN и NIF-IVA проверяются только по форме, это предупреждение, не запрет.</p>
  </form>;
}

/** The card of a business or a client, with its export and its form. */
export function OrganizationCardView<T extends CardRecord & { id: string }>({ record, port, canEdit, title, onSaved }: { record: T; port: CardPort<T>;
  canEdit: boolean; title: string; onSaved(): void }) {
  const [editing, setEditing] = useState(false);
  const [language, setLanguage] = useState<CardLanguage>("es");
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string }>();
  const [options, setOptions] = useState<AccountOption[]>([]);
  const [linked, setLinked] = useState<{ id: string; label: string }[]>([]);
  // Read again when the form opens and after an export the server refused (an account closed while the card is open).
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (record.kind !== "business" || !port.accounts) return;
    let live = true;
    port.accounts(record.id).then(answer => { if (live) { setOptions(answer.items); setLinked(answer.linked ?? []); } }, () => undefined);
    return () => { live = false; };
  }, [record.kind, record.id, port, version]);
  const links = record.kind === "business" ? record.card?.accounts ?? [] : [];
  // Linked accounts are shown masked here; the full requisites go only into the export (read by the server).
  const sections = cardSections(record, "ru", { internal: true, owned: [] });
  const warnings = cardWarnings(record, links.length ? [] : undefined);
  const exportAs = (format: "pdf" | "docx") => port.exportCard?.(record.kind, record.id, language, format).then(file => {
    download(file);
    setMessage({ tone: "info", text: `Файл ${file.name} выгружен.` });
  }, (failure: unknown) => {
    setMessage({ tone: "error", text: refusal(failure) ?? "Файл не выгружен." });
    setVersion(value => value + 1);
  });
  return <section className="ledger-card" aria-label={title}>
    <div className="ledger-card-head"><h4>{title}</h4>
      {canEdit && !editing && <Button rank="secondary" onClick={() => { setEditing(true); setVersion(value => value + 1); }}>Изменить карточку</Button>}</div>
    {editing ? <CardForm record={record} port={port} options={options} linked={linked} onCancel={() => setEditing(false)}
      onDone={() => { setEditing(false); setMessage({ tone: "info", text: "Карточка сохранена." }); onSaved(); }} /> : <>
      {warnings.length > 0 && <Notice tone="warning" label="Проверьте реквизиты">{warnings.join(" ")}</Notice>}
      {sections.length ? sections.map(section => <div key={section.title} className="ledger-card-section">
        <h5>{section.title}</h5>
        <dl className="ledger-card-lines">{section.rows.map(([label, text], index) => <div key={index}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
      </div>) : <p className="ledger-card-muted">Карточка пуста: заполните реквизиты.</p>}
      {links.length > 0 && <div className="ledger-card-section"><h5>Банковские реквизиты для оплаты</h5>
        <ul className="ledger-card-accounts">{links.map(link => <li key={link.id}>{options.find(option => option.id === link.id)?.label ?? unfitLink(links.indexOf(link), linked.find(item => item.id === link.id)?.label).replace("снимите отметку", "уберите его в правке карточки")}
          {link.primary ? " · основной" : ""}</li>)}</ul>
        <p className="ledger-card-muted">Полные реквизиты — в «Банковских счетах»; в выгрузку они попадают оттуда.</p></div>}
      {port.exportCard && <div className="ledger-card-actions">
        <Field label="Язык выгрузки">{control => <select {...control} value={language} onChange={event => setLanguage(event.target.value as CardLanguage)}>
          {Object.entries(languages).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select>}</Field>
        <Button rank="secondary" onClick={() => void exportAs("pdf")}>Выгрузить PDF</Button>
        <Button rank="secondary" onClick={() => void exportAs("docx")}>Выгрузить DOCX</Button>
      </div>}
      <p className="ledger-card-muted">В выгрузку для контрагента не входят метод IRPF и соцстрах: они только в программе.</p>
    </>}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
  </section>;
}

