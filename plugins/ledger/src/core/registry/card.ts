// The organisation card — «Реквизиты для договора и оплаты» (the owner's request of 08.12.2026): what a counterparty needs
// to sign a contract and to pay. Optional fields of a business and a client record (old records and copies read without
// them); the earlier bank fields of a business are read as its main account. The checks of an IBAN and a NIF-IVA are
// warnings, never refusals. The export carries the status, the NIF, the EU VAT number and ROI, the addresses, the activity
// and the IVA regime, the signatory, the bank details and the contacts; the IRPF method and the social security regime are
// kept for the owner and shown only on the screen. Labels are translated; values are printed as entered.
import { z } from "zod";
import { compactIban, ibanLengths, validIban } from "../accounts/checks.ts";

const text = (max: number) => z.string().trim().min(1).max(max);
const cardAddress = z.strictObject({
  street: text(300).optional(), postalCode: text(20).optional(), city: text(120).optional(), province: text(120).optional(),
  region: text(120).optional(), country: text(60).optional(),
});
export type CardAddress = z.output<typeof cardAddress>;
const cardBank = z.strictObject({
  bank: text(200).optional(), bankAddress: text(300).optional(), holder: text(300).optional(), iban: text(42),
  bic: text(11).optional(), currency: z.string().regex(/^[A-Z]{3}$/u).optional(), primary: z.boolean(),
});
export type CardBank = z.output<typeof cardBank>;
const signatory = z.discriminatedUnion("basis", [
  /** The person signs for themself (an autónomo). */
  z.strictObject({ basis: z.literal("own"), name: text(200) }),
  /** For a company: the signer's position and the ground of the authority (statutes, a power of attorney…). */
  z.strictObject({ basis: z.literal("position"), name: text(200), position: text(200), authority: text(300).optional() }),
]);

export const organizationCard = z.strictObject({
  legalStatus: text(200).optional(),
  /** The EU VAT number (NIF-IVA, VIES). */
  vatId: text(32).optional(),
  /** Registered in the register of intra-Community operators. */
  roi: z.boolean().optional(),
  taxAddress: cardAddress.optional(),
  /** Absent — the same as the tax address. */
  noticeAddress: cardAddress.optional(),
  activityAddress: cardAddress.optional(),
  startedOn: z.iso.date().optional(),
  signatory: signatory.optional(),
  activities: z.strictObject({ system: z.enum(["IAE", "CNAE", "other"]), code: text(20), name: text(300).optional() }).array().max(20).optional(),
  /** IVA goes into the export; IRPF and social security stay in Ledger. */
  regimes: z.strictObject({ iva: text(200).optional(), irpf: text(200).optional(), social: text(200).optional() }).optional(),
  contacts: z.strictObject({ phone: text(60).optional(), email: text(254).optional(), web: text(300).optional() }).optional(),
  /** A client's own accounts. */
  banks: cardBank.array().max(10).optional(),
  /** A business's accounts: links to «Банковские счета» (the one source of its IBAN, BIC and bank, review 1 of the card);
   * the card keeps no bank details of its own. */
  accounts: z.strictObject({ id: text(128), primary: z.boolean() }).array().max(10).optional(),
});
export type OrganizationCard = z.output<typeof organizationCard>;

/**
 * What a new write of a card may not carry (review 2 of the card), or null: a business keeps no accounts of its own (its
 * links to «Банковские счета» are the one source of the IBAN), a client links none of the owner's accounts; the links name
 * each account once and exactly one of them as the main. No value of a requisite is named.
 */
export function cardRefusal(kind: "business" | "client", card: OrganizationCard | undefined): string | null {
  if (!card) return null;
  if (kind === "client") return card.accounts?.length ? "У клиента нет ссылок на счета владельца: счета клиента вносятся в его карточку." : null;
  if (card.banks?.length) return "Счета предпринимателя ведутся в «Банковских счетах»: в карточке — только ссылки на них, свои банковские реквизиты не принимаются.";
  const links = card.accounts ?? [];
  const twice = links.findIndex((link, index) => links.findIndex(other => other.id === link.id) < index);
  if (twice >= 0) return `Счёт ${twice + 1} карточки уже привязан выше.`;
  const main = links.filter(link => link.primary).length;
  if (links.length && main !== 1) return `Основным должен быть ровно один счёт карточки, отмечено ${main}.`;
  return null;
}

/** What the card reads of a record (a business or a client). */
export type CardRecord = { kind: "business" | "client"; id?: string; businessId?: string; name: string; legalName?: string; taxId?: string; address?: string; country?: string;
  bankName?: string; iban?: string; bic?: string; card?: OrganizationCard };
export type CardLanguage = "ru" | "en" | "es";
export type CardSection = { title: string; rows: [string, string][] };

/** The card's accounts. A business linked to «Банковские счета» shows those accounts as the server resolved them (`owned`,
 * in the links' order); a client its own; a business with neither keeps the earlier bank fields as the main one. */
export function cardBanks(record: CardRecord, owned?: readonly CardBank[]): CardBank[] {
  if (record.kind === "business" && record.card?.accounts?.length) return [...owned ?? []];
  if (record.card?.banks?.length) return record.card.banks;
  if (record.kind !== "business" || !record.iban) return [];
  return [{ ...record.bankName ? { bank: record.bankName } : {}, iban: record.iban, ...record.bic ? { bic: record.bic } : {}, primary: true }];
}

/** Warnings, never refusals: the EU VAT number's form, each IBAN's country, length and mod 97. */
export function cardWarnings(record: CardRecord, owned?: readonly CardBank[]): string[] {
  const warnings: string[] = [];
  const vat = record.card?.vatId?.replace(/\s+/gu, "").toUpperCase();
  if (vat && !(vat.startsWith("ES") ? /^ES[A-Z0-9]{9}$/u : /^[A-Z]{2}[A-Z0-9]{8,12}$/u).test(vat)) {
    warnings.push(`Номер НДС ЕС ${record.card!.vatId} не похож на NIF-IVA: две буквы страны и 8–12 знаков (для Испании — ES и 9 знаков).`);
  }
  cardBanks(record, owned).forEach((bank, index) => {
    const iban = compactIban(bank.iban);
    const country = iban.slice(0, 2);
    const length = ibanLengths[country];
    const which = `IBAN счёта ${index + 1}`;
    if (!length) warnings.push(`${which}: неизвестный код страны ${country}.`);
    else if (iban.length !== length) warnings.push(`${which}: для ${country} нужно ${length} знака, введено ${iban.length}.`);
    else if (!validIban(iban)) warnings.push(`${which} не сходится по контрольной сумме (mod 97): проверьте цифры.`);
  });
  return warnings;
}

const labels = {
  ru: {
    title: "Реквизиты для договора и оплаты", general: "Общие сведения", addresses: "Адреса", activity: "Деятельность",
    bank: "Банковские реквизиты для оплаты", account: "счёт", contact: "Контакты", internal: "Только в программе (не выгружается)",
    name: "Название", legalStatus: "Правовой статус", taxId: "Налоговый номер (NIF)", vatId: "Номер плательщика НДС в ЕС (NIF-IVA, VIES)",
    roi: "Реестр внутрисоюзных операторов (ROI)", roiYes: "Зарегистрирован", roiNo: "Не зарегистрирован", startedOn: "Дата начала деятельности",
    signatory: "Договор подписывает", ownName: "от своего имени", under: "на основании",
    taxAddress: "Налоговый адрес (domicilio fiscal)", noticeAddress: "Адрес для уведомлений и счетов", activityAddress: "Место ведения деятельности",
    same: "Совпадает с налоговым", IAE: "Вид деятельности (IAE)", CNAE: "Код CNAE", other: "Код деятельности", iva: "НДС (IVA)",
    holder: "Получатель", bankName: "Банк", bankAddress: "Адрес банка", iban: "IBAN", bic: "BIC / SWIFT", currency: "Валюта счёта",
    phone: "Телефон", email: "Электронная почта", web: "Сайт", irpf: "Метод IRPF", social: "Соцстрах",
  },
  en: {
    title: "Details for contracts and payment", general: "General", addresses: "Addresses", activity: "Activity",
    bank: "Bank details for payment", account: "account", contact: "Contact", internal: "Ledger only (not exported)",
    name: "Name", legalStatus: "Legal status", taxId: "Tax identification number (NIF)", vatId: "EU VAT number (NIF-IVA, VIES)",
    roi: "Register of intra-Community operators (ROI)", roiYes: "Registered", roiNo: "Not registered", startedOn: "Business start date",
    signatory: "Contracts are signed by", ownName: "in their own name", under: "under",
    taxAddress: "Registered tax address (domicilio fiscal)", noticeAddress: "Address for notices and invoices", activityAddress: "Place of business",
    same: "Same as the tax address", IAE: "Business activity (IAE)", CNAE: "CNAE code", other: "Activity code", iva: "VAT (IVA)",
    holder: "Beneficiary", bankName: "Bank", bankAddress: "Bank address", iban: "IBAN", bic: "BIC / SWIFT", currency: "Account currency",
    phone: "Phone", email: "E-mail", web: "Website", irpf: "IRPF method", social: "Social security",
  },
  es: {
    title: "Datos para contratos y pagos", general: "Datos generales", addresses: "Domicilios", activity: "Actividad",
    bank: "Datos bancarios para el pago", account: "cuenta", contact: "Contacto", internal: "Solo en Ledger (no se exporta)",
    name: "Nombre", legalStatus: "Forma jurídica", taxId: "NIF", vatId: "NIF-IVA (VIES)",
    roi: "Registro de operadores intracomunitarios (ROI)", roiYes: "Inscrito", roiNo: "No inscrito", startedOn: "Fecha de inicio de actividad",
    signatory: "Firma los contratos", ownName: "en nombre propio", under: "en virtud de",
    taxAddress: "Domicilio fiscal", noticeAddress: "Domicilio a efectos de notificaciones y facturación", activityAddress: "Lugar de la actividad",
    same: "El mismo que el fiscal", IAE: "Actividad económica (IAE)", CNAE: "CNAE", other: "Código de actividad", iva: "IVA",
    holder: "Titular", bankName: "Entidad", bankAddress: "Domicilio de la entidad", iban: "IBAN", bic: "BIC / SWIFT", currency: "Divisa de la cuenta",
    phone: "Teléfono", email: "Correo electrónico", web: "Web", irpf: "Método de IRPF", social: "Seguridad Social",
  },
} as const satisfies Record<CardLanguage, Record<string, string>>;

export const cardTitle = (language: CardLanguage) => labels[language].title;
const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** «Сведения актуальны на …» in the language of the card. */
export function cardFooter(language: CardLanguage, day: string) {
  const [year, month, date] = day.split("-");
  if (language === "en") return `Details valid as of ${Number(date)} ${months[Number(month) - 1]} ${year}.`;
  if (language === "es") return `Datos vigentes a ${date}/${month}/${year}.`;
  return `Сведения актуальны на ${date}.${month}.${year}.`;
}

/** An address in one line: street, «postal code city», province (when not the city), region, country. */
export function addressLine(value: CardAddress) {
  const place = [value.postalCode, value.city].filter(Boolean).join(" ");
  return [value.street, place, value.province && value.province !== value.city ? value.province : undefined, value.region, value.country]
    .filter(Boolean).join(", ");
}
const groupedIban = (value: string) => compactIban(value).replace(/(.{4})(?=.)/gu, "$1 ");
const shownDay = (day: string) => day.split("-").reverse().join(".");
const rows = (pairs: [string, string | undefined | null][]): [string, string][] => pairs.filter((pair): pair is [string, string] => !!pair[1]);

/** The card's sections in a language; `internal` — the screen, with what stays in Ledger. Empty fields are left out. */
export function cardSections(record: CardRecord, language: CardLanguage, options: { internal?: boolean; owned?: readonly CardBank[] } = {}): CardSection[] {
  const l = labels[language];
  const card = record.card ?? {};
  const name = record.legalName ?? record.name;
  const signer = card.signatory && (card.signatory.basis === "own" ? `${card.signatory.name}, ${l.ownName}`
    : [card.signatory.name, card.signatory.position, card.signatory.authority ? `${l.under} ${card.signatory.authority}` : undefined].filter(Boolean).join(", "));
  const tax = card.taxAddress ? addressLine(card.taxAddress) : record.address;
  const other = (value: CardAddress | undefined) => value ? addressLine(value) : tax ? l.same : undefined;
  const banks = [...cardBanks(record, options.owned)].sort((a, b) => Number(b.primary) - Number(a.primary));
  const sections: CardSection[] = [
    { title: l.general, rows: rows([[l.name, name], [l.legalStatus, card.legalStatus], [l.taxId, record.taxId], [l.vatId, card.vatId],
      [l.roi, card.roi === undefined ? undefined : card.roi ? l.roiYes : l.roiNo], [l.startedOn, card.startedOn && shownDay(card.startedOn)], [l.signatory, signer]]) },
    { title: l.addresses, rows: rows([[l.taxAddress, tax], [l.noticeAddress, other(card.noticeAddress)], [l.activityAddress, other(card.activityAddress)]]) },
    { title: l.activity, rows: rows([...(card.activities ?? []).map((row): [string, string] => [l[row.system], row.name ? `${row.code} — ${row.name}` : row.code]),
      [l.iva, card.regimes?.iva]]) },
    ...banks.map((bank, index): CardSection => ({ title: index ? `${l.bank} · ${l.account} ${index + 1}` : l.bank,
      rows: rows([[l.holder, bank.holder ?? name], [l.bankName, bank.bank], [l.bankAddress, bank.bankAddress], [l.iban, groupedIban(bank.iban)],
        [l.bic, bank.bic], [l.currency, bank.currency]]) })),
    { title: l.contact, rows: rows([[l.phone, card.contacts?.phone], [l.email, card.contacts?.email], [l.web, card.contacts?.web]]) },
    ...options.internal ? [{ title: l.internal, rows: rows([[l.irpf, card.regimes?.irpf], [l.social, card.regimes?.social]]) }] : [],
  ];
  return sections.filter(section => section.rows.length);
}

/** What is not filled, named for the owner's form (IRPF and social security only for the owner's own business). */
export function emptyCardFields(record: CardRecord, owned?: readonly CardBank[]): string[] {
  const card = record.card ?? {};
  const fields: [string, unknown][] = [
    ...record.kind === "client" ? [["Юридическое название", record.legalName] as [string, unknown]] : [],
    ["Правовой статус", card.legalStatus], ["Налоговый номер (NIF)", record.taxId], ["Номер НДС ЕС", card.vatId],
    ["Налоговый адрес", card.taxAddress ?? record.address], ["Дата начала деятельности", card.startedOn], ["Подписант", card.signatory],
    ["Коды деятельности", card.activities?.length], ["Режим IVA", card.regimes?.iva],
    ...record.kind === "business" ? [["Метод IRPF", card.regimes?.irpf], ["Соцстрах", card.regimes?.social]] as [string, unknown][] : [],
    ["Телефон", card.contacts?.phone], ["Электронная почта", card.contacts?.email], ["Сайт", card.contacts?.web], ["Банковские счета", cardBanks(record, owned).length],
  ];
  return fields.filter(([, value]) => !value).map(([label]) => label);
}
