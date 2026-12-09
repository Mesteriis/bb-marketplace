// The owner's bank accounts: who holds them, what they are for, and their full requisites. Full requisites leave the
// store only through an explicit owner action; everything else carries the masked view.
import { z } from "zod";
import { validateBankKey } from "../reconciliation/csv.ts";
import { compactIban, validBic, validIban, validRuAccount, validRuCorrespondent, validRuBik } from "./checks.ts";

export class AccountError extends Error {
  readonly code: "invalid" | "not_found" | "conflict";

  constructor(code: AccountError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export const accountKey = z.string().refine(value => {
  try {
    validateBankKey(value);
    return true;
  } catch {
    return false;
  }
}, "Некорректный идентификатор счёта.");
const recordId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const text = z.string().trim().min(1).max(500);
export const accountCurrency = z.string().regex(/^[A-Z]{3}$/);
const minor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/);
const bic = z.string().trim().toUpperCase().refine(validBic, "Неверный BIC/SWIFT.");
const iban = z.string().transform(compactIban).refine(validIban, "Неверный IBAN: контрольные разряды не сходятся.");
const ruNumber = z.string().regex(/^[0-9]{20}$/, "Номер счёта — 20 цифр.");

const correspondent = z.strictObject({
  currency: accountCurrency, bic, bank: text.optional(), account: z.string().regex(/^[A-Z0-9]{1,34}$/).optional(),
});
const sepa = z.strictObject({
  scheme: z.literal("sepa"), iban, bic, bankAddress: text.optional(), correspondents: correspondent.array().max(10).optional(),
});
const ru = z.strictObject({
  scheme: z.literal("ru"), account: ruNumber, bik: z.string().refine(validRuBik, "БИК — 9 цифр, начинается с 04."),
  correspondentAccount: ruNumber, inn: z.string().regex(/^[0-9]{10}$/, "ИНН банка — 10 цифр."),
  kpp: z.string().regex(/^[0-9]{9}$/, "КПП банка — 9 цифр."), bankName: text,
}).superRefine((value, context) => {
  if (!validRuAccount(value.account, value.bik)) {
    context.addIssue({ code: "custom", path: ["account"], message: "Ключ счёта не сходится с БИК." });
  }
  if (!validRuCorrespondent(value.correspondentAccount, value.bik)) {
    context.addIssue({ code: "custom", path: ["correspondentAccount"], message: "Ключ корр. счёта не сходится с БИК." });
  }
});
export const requisites = z.discriminatedUnion("scheme", [sepa, ru]);
export type Requisites = z.output<typeof requisites>;
const credit = z.strictObject({
  contractNumber: z.string().regex(/^[A-Za-z0-9/-]{1,40}$/, "Номер договора: буквы, цифры, / и -."),
  limitMinor: minor,
  /** Where a top-up goes: the bank's transit account, with the contract number in the purpose of payment. */
  topUp: z.strictObject({ account: z.string().trim().min(1).max(40), purpose: text }),
});
export const accountPurpose = z.enum(["personal", "business", "employment"]);
/** `cash` — a wallet of banknotes: no requisites, one currency, its balance comes from the owner's counts. */
/** The kinds a stored account has (build 0580be3b reads exactly these). */
export const accountKind = z.enum(["current", "credit", "cash"]);
/**
 * The kinds the owner sees and chooses (small slice 14): a savings account is kept open without requisites. It is stored
 * as a current account without requisites — a form the earlier build reads — and shown as «savings» again (`kindOf`).
 */
export const accountViewKind = z.enum(["current", "credit", "cash", "savings"]);
export type AccountViewKind = z.output<typeof accountViewKind>;

const fields = z.strictObject({
  id: accountKey, bank: text, holder: text.optional(), country: z.string().regex(/^[A-Z]{2}$/), purpose: accountPurpose,
  businessId: recordId.optional(), openedOn: z.iso.date().optional(), closedOn: z.iso.date().optional(), kind: accountKind,
  currencies: accountCurrency.array().min(1).max(10), requisites: requisites.optional(), credit: credit.optional(),
  /** Known only from replaced settlement history: no current binding and no operations. */
  archived: z.literal(true).optional(),
});
type Fields = z.output<typeof fields>;

function consistent(value: Fields, context: z.RefinementCtx) {
  const issue = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
  if (new Set(value.currencies).size !== value.currencies.length) issue("currencies", "Валюты счёта повторяются.");
  if (value.openedOn && value.closedOn && value.closedOn < value.openedOn) issue("closedOn", "Счёт закрыт раньше, чем открыт.");
  if (value.archived && !value.closedOn) issue("closedOn", "Архивный счёт должен быть закрыт.");
  if (value.kind === "credit" && !value.credit) issue("credit", "Для кредитного счёта нужны договор, лимит и реквизиты пополнения.");
  if (value.kind !== "credit" && value.credit) issue("credit", "Договор и лимит бывают только у кредитного счёта.");
  if (value.kind === "cash") {
    if (value.requisites) issue("requisites", "У кошелька наличных нет реквизитов.");
    if (value.currencies.length !== 1) issue("currencies", "У кошелька наличных одна валюта.");
    if (value.purpose !== "personal") issue("purpose", "Кошелёк наличных — личный.");
  }
  const own = value.requisites;
  if (own?.scheme === "sepa") {
    const listed = (own.correspondents ?? []).map(row => row.currency);
    if (new Set(listed).size !== listed.length || listed.some(currency => !value.currencies.includes(currency))) {
      issue("requisites", "Корреспондент указан для валюты, которой нет у счёта, или дважды.");
    }
  }
  if (value.credit && own) {
    const { account, purpose } = value.credit.topUp;
    if (!purpose.includes(value.credit.contractNumber)) issue("credit", "В назначении пополнения нужен номер договора.");
    const valid = own.scheme === "ru" ? validRuAccount(account, own.bik) : validIban(account);
    if (!valid) issue("credit", "Счёт для пополнения не проходит проверку контрольных разрядов.");
  }
}

/** A stored account. Accounts carried over from earlier versions may lack the holder and requisites. */
export const ownerAccount = fields.superRefine(consistent);
export type OwnerAccount = z.output<typeof ownerAccount>;
/**
 * What the owner enters: an open account needs its holder and full requisites, a closed one may keep only history; a
 * savings account needs neither (small slice 14) and takes no credit. The result is stored as `storedOf` gives it.
 */
export const accountInput = fields.extend({ kind: accountViewKind }).superRefine((value, context) => {
  if (value.kind === "savings") {
    if (value.credit) context.addIssue({ code: "custom", path: ["credit"], message: "Договор и лимит бывают только у кредитного счёта." });
    if (value.requisites) context.addIssue({ code: "custom", path: ["requisites"], message: "Накопительный счёт ведётся без реквизитов." });
    return;
  }
  consistent(value as Fields, context);
  if (value.closedOn || value.kind === "cash") return;
  if (!value.requisites) context.addIssue({ code: "custom", path: ["requisites"], message: "Для открытого счёта нужны полные реквизиты." });
  if (!value.holder) context.addIssue({ code: "custom", path: ["holder"], message: "Укажите получателя, как в банке." });
});
export type AccountInput = z.input<typeof accountInput>;
export const accountOrigin = z.enum(["migrated", "owner"]);
export type AccountOrigin = z.output<typeof accountOrigin>;

const lastFour = (value: string) => `•• ${value.replace(/\s+/g, "").slice(-4)}`;

export function maskOf(account: Pick<OwnerAccount, "requisites">) {
  const own = account.requisites;
  if (!own) return null;
  return lastFour(own.scheme === "sepa" ? own.iban : own.account);
}

export const accountView = z.strictObject({
  id: accountKey, bank: text, holder: text.optional(), country: z.string(), purpose: accountPurpose,
  businessId: recordId.optional(), openedOn: z.iso.date().optional(), closedOn: z.iso.date().optional(), kind: accountViewKind,
  currencies: accountCurrency.array(), origin: accountOrigin, scheme: z.enum(["sepa", "ru"]).nullable(),
  mask: z.string().nullable(), complete: z.boolean(), archived: z.boolean(),
  credit: z.strictObject({ limitMinor: minor, contractMask: z.string() }).nullable(),
});
export type AccountView = z.output<typeof accountView>;

/**
 * The kind the owner sees. An open current account the owner made without requisites can only be a savings one (an open
 * current account needs them). A closed one is stored as a closed current account without requisites is, by earlier builds
 * too: it is savings only when the account journal says the owner made or saved it so (`savings` — review of small slice
 * 16). Accounts carried over keep their kind.
 */
export function kindOf(account: Pick<OwnerAccount, "kind" | "requisites" | "credit" | "closedOn">, origin: AccountOrigin, savings = false): AccountViewKind {
  return origin === "owner" && account.kind === "current" && !account.requisites && !account.credit && (!account.closedOn || savings)
    ? "savings" : account.kind;
}
/** The stored form of what the owner entered: a savings account is a current one without requisites. */
export function storedOf<T extends { kind: AccountViewKind }>(value: T): Omit<T, "kind"> & { kind: z.output<typeof accountKind> } {
  return { ...value, kind: value.kind === "savings" ? "current" : value.kind };
}

/** «BBVA •• 1332»: the bank and the masked number, or the bank alone. */
export const accountTitle = (account: Pick<AccountView, "bank" | "mask">) =>
  account.mask ? `${account.bank} ${account.mask}` : account.bank;

/** The masked view: no full number, BIC, tax codes or contract number. */
export function viewOf(account: OwnerAccount, origin: AccountOrigin, savings = false): AccountView {
  const { requisites: own, credit: loan, archived, ...open } = account;
  return {
    ...open, kind: kindOf(account, origin, savings), origin, archived: Boolean(archived), scheme: own?.scheme ?? null, mask: maskOf(account), complete: Boolean(own),
    credit: loan ? { limitMinor: loan.limitMinor, contractMask: lastFour(loan.contractNumber) } : null,
  };
}

/**
 * Requisites as one text for a transfer to this account. A credit account is topped up through the bank's transit
 * account with the contract number in the purpose; a multi-currency account adds the correspondent of the currency.
 */
export function transferText(account: OwnerAccount, currency?: string) {
  const own = account.requisites;
  if (!own) throw new AccountError("invalid", "У счёта нет полных реквизитов.");
  const topUp = account.credit?.topUp;
  const lines = [`Получатель: ${account.holder ?? "—"}`];
  if (own.scheme === "ru") {
    lines.push(`Счёт: ${topUp?.account ?? own.account}`, `Банк: ${own.bankName}`, `БИК: ${own.bik}`,
      `Корр. счёт: ${own.correspondentAccount}`, `ИНН банка: ${own.inn}`, `КПП банка: ${own.kpp}`);
  } else {
    lines.push(`Банк: ${account.bank}`, `IBAN: ${topUp ? compactIban(topUp.account) : own.iban}`, `BIC: ${own.bic}`);
    if (own.bankAddress) lines.push(`Адрес банка: ${own.bankAddress}`);
    const via = currency === undefined ? undefined : own.correspondents?.find(row => row.currency === currency);
    if (currency !== undefined && !account.currencies.includes(currency)) {
      throw new AccountError("invalid", "У счёта нет такой валюты.");
    }
    if (via) {
      lines.push(`Валюта: ${via.currency}`);
      if (via.bank) lines.push(`Банк-корреспондент: ${via.bank}`);
      lines.push(`BIC корреспондента: ${via.bic}`);
      if (via.account) lines.push(`Счёт у корреспондента: ${via.account}`);
    }
  }
  if (topUp) lines.push(`Назначение платежа: ${topUp.purpose}`);
  return lines.join("\n");
}
