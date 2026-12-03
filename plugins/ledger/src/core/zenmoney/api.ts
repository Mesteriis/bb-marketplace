// The ZenMoney API as Ledger reads it: OAuth2 authorization code and `/v8/diff/`. Ledger never writes: the diff body
// carries timestamps only. Responses are checked here; unknown fields pass, the fields Ledger reads must have their type.
import { z } from "zod";

export const zenmoneyOrigin = "https://api.zenmoney.ru";
export const authorizePath = "/oauth2/authorize/";
export const tokenPath = "/oauth2/token/";
export const diffPath = "/v8/diff/";

export function authorizeUrl(input: { clientId: string; redirectUri: string; state: string }) {
  const query = new URLSearchParams({ response_type: "code", client_id: input.clientId, redirect_uri: input.redirectUri, state: input.state });
  return `${zenmoneyOrigin}${authorizePath}?${query}`;
}

/**
 * The return address registered with ZenMoney: https anywhere (e.g. a relay that answers 302 to Ledger's own route), or
 * plain http only to this machine. No fragment, no credentials, 500 characters at most. `null` when it does not pass.
 */
export function checkRedirectUri(value: string): string | null {
  const text = value.trim();
  // Control characters, a fragment or more than 500 characters: refused before parsing.
  if (!text || text.length > 500 || text.includes("#") || /[\u0000-\u001f\u007f]/u.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  // Plain http only to the loopback written literally: not «127.1», «0x7f000001» or «[::1]».
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?(\/|\?|$)/iu.test(text);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  return url.href.length > 500 ? null : url.href;
}

export function tokenForm(input: { clientId: string; clientSecret: string; code: string; redirectUri: string }) {
  return new URLSearchParams({ grant_type: "authorization_code", client_id: input.clientId, client_secret: input.clientSecret,
    code: input.code, redirect_uri: input.redirectUri }).toString();
}

/** RFC 6749 §6; the ZenMoney wiki does not show it — to be confirmed on the live service. */
export function refreshForm(input: { clientId: string; clientSecret: string; refreshToken: string }) {
  return new URLSearchParams({ grant_type: "refresh_token", client_id: input.clientId, client_secret: input.clientSecret,
    refresh_token: input.refreshToken }).toString();
}

export const tokenResponse = z.looseObject({
  access_token: z.string().min(1).max(4096), token_type: z.string().max(64).optional(),
  expires_in: z.number().int().positive().max(10 * 365 * 86_400).optional(), refresh_token: z.string().min(1).max(4096).optional(),
}).transform(({ access_token, token_type, expires_in, refresh_token }) => ({
  access_token, ...(token_type === undefined ? {} : { token_type }), ...(expires_in === undefined ? {} : { expires_in }),
  ...(refresh_token === undefined ? {} : { refresh_token }),
}));

export type DiffRequest = { currentClientTimestamp: number; serverTimestamp: number };

/** The only body Ledger ever sends to `/v8/diff/`. */
export function diffRequest(serverTimestamp: number, nowMs: number): DiffRequest {
  return { currentClientTimestamp: Math.floor(nowMs / 1000), serverTimestamp };
}

const id = z.string().min(1).max(64);
const text = z.string().max(10_000);
/** Above a trillion is not a payment but a broken record. */
export const maxAmount = 1e12;
const amount = z.number().finite().nonnegative().max(maxAmount);
const instrumentId = z.int().nonnegative();

// Any code of ZenMoney's own catalogue (USDT and the like); only codes an owner account has ever reach the bank ledger.
export const instrument = z.looseObject({ id: instrumentId, shortTitle: z.string().trim().min(1).max(16) })
  .transform(({ id, shortTitle }) => ({ id, shortTitle }));
export const zmAccount = z.looseObject({
  id, title: text, type: z.string().max(32), instrument: instrumentId.nullable().optional(),
  balance: z.number().finite().nullable().optional(), archive: z.boolean().optional(),
  syncID: z.array(z.string().max(64)).max(50).nullable().optional(),
}).transform(row => ({ id: row.id, title: row.title, type: row.type, instrument: row.instrument ?? null,
  balance: row.balance ?? null, archive: row.archive ?? false, syncID: row.syncID ?? null }));
export type ZmAccount = z.output<typeof zmAccount>;
export const zmTag = z.looseObject({ id, title: text, parent: id.nullable().optional() })
  .transform(row => ({ id: row.id, title: row.title, parent: row.parent ?? null }));
export type ZmTag = z.output<typeof zmTag>;

const optionalAmount = amount.nullable().optional().transform(value => value ?? null);
const optionalInstrument = instrumentId.nullable().optional().transform(value => value ?? null);
const optionalText = text.nullable().optional().transform(value => value ?? null);
export const storedTransaction = z.strictObject({
  id, changed: z.number().int(), deleted: z.boolean(), hold: z.boolean().nullable(), date: z.iso.date(),
  income: amount, outcome: amount, incomeAccount: id, outcomeAccount: id, incomeInstrument: instrumentId, outcomeInstrument: instrumentId,
  opIncome: amount.nullable(), opIncomeInstrument: instrumentId.nullable(), opOutcome: amount.nullable(), opOutcomeInstrument: instrumentId.nullable(),
  tag: z.array(id).max(50).nullable(), payee: text.nullable(), originalPayee: text.nullable(), comment: text.nullable(),
});
export type ZmTransaction = z.output<typeof storedTransaction>;
export const zmTransaction = z.looseObject({
  id, changed: z.number().int(), deleted: z.boolean(), hold: z.boolean().nullable().optional().transform(value => value ?? null),
  date: z.iso.date(), income: amount, outcome: amount, incomeAccount: id, outcomeAccount: id,
  incomeInstrument: instrumentId, outcomeInstrument: instrumentId,
  opIncome: optionalAmount, opIncomeInstrument: optionalInstrument, opOutcome: optionalAmount, opOutcomeInstrument: optionalInstrument,
  tag: z.array(id).max(50).nullable().optional().transform(value => value ?? null),
  payee: optionalText, originalPayee: optionalText, comment: optionalText,
}).transform(row => storedTransaction.parse({
  id: row.id, changed: row.changed, deleted: row.deleted, hold: row.hold, date: row.date, income: row.income, outcome: row.outcome,
  incomeAccount: row.incomeAccount, outcomeAccount: row.outcomeAccount, incomeInstrument: row.incomeInstrument,
  outcomeInstrument: row.outcomeInstrument, opIncome: row.opIncome, opIncomeInstrument: row.opIncomeInstrument,
  opOutcome: row.opOutcome, opOutcomeInstrument: row.opOutcomeInstrument, tag: row.tag, payee: row.payee,
  originalPayee: row.originalPayee, comment: row.comment,
}));
const deletion = z.looseObject({ id, object: z.string().max(64) }).transform(({ id, object }) => ({ id, object }));

export const diffResponse = z.looseObject({
  serverTimestamp: z.int().nonnegative(),
  instrument: z.array(instrument).optional(),
  account: z.array(zmAccount).optional(),
  tag: z.array(zmTag).optional(),
  transaction: z.array(zmTransaction).optional(),
  deletion: z.array(deletion).optional(),
});
export type DiffResponse = z.output<typeof diffResponse>;

const objectNames: Record<string, string> = {
  instrument: "валюта", account: "счёт", tag: "тег", transaction: "операция", deletion: "удаление",
};
const fieldNames: Record<string, string> = {
  date: "дата", income: "сумма", outcome: "сумма", opIncome: "сумма", opOutcome: "сумма", shortTitle: "код валюты",
  incomeAccount: "счёт", outcomeAccount: "счёт", incomeInstrument: "валюта", outcomeInstrument: "валюта", instrument: "валюта",
  title: "название", type: "тип", changed: "время изменения", deleted: "признак удаления",
};
const shown = (value: unknown) => {
  const text = typeof value === "string" ? value : value === undefined ? "нет" : JSON.stringify(value) ?? String(value);
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
};

/**
 * The diff answer entity by entity: a record that does not pass is left out with its reason («операция <id>: дата
 * 2026-02-30»), the rest and `serverTimestamp` stand. Only an answer without a valid `serverTimestamp` is refused.
 */
/** How the owner finds a transaction in ZenMoney: its date, sum, account and payee, not its UUID. */
function describeTransaction(raw: Record<string, unknown>, title: (id: string) => string | undefined) {
  const outcome = raw.outcome;
  const income = raw.income;
  const sum = typeof outcome === "number" && outcome > 0 ? `−${outcome}` : typeof income === "number" && income > 0 ? String(income)
    : shown(typeof outcome === "number" && outcome !== 0 ? outcome : income);
  const account = typeof raw.outcomeAccount === "string" ? raw.outcomeAccount : typeof raw.incomeAccount === "string" ? raw.incomeAccount : "";
  const payee = [raw.payee, raw.originalPayee].find(value => typeof value === "string" && value.trim());
  return [shown(raw.date), sum, account ? title(account) ?? account : "", typeof payee === "string" ? shown(payee.trim()) : ""]
    .filter(Boolean).join(" · ");
}

export function parseDiff(value: unknown, accountTitle: (id: string) => string | undefined = () => undefined):
  { diff: DiffResponse; problems: string[]; rejected: { key: string; text: string }[] } | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const stamp = z.int().nonnegative().safeParse(record.serverTimestamp);
  if (!stamp.success) return null;
  const rejected: { key: string; text: string }[] = [];
  const diff: DiffResponse = { serverTimestamp: stamp.data };
  const kinds = { instrument, account: zmAccount, tag: zmTag, transaction: zmTransaction, deletion } as const;
  // Titles of accounts in this same answer, for the descriptions of rejected transactions.
  const titles = new Map((Array.isArray(record.account) ? record.account : []).flatMap(item => item && typeof item === "object"
    && typeof (item as Record<string, unknown>).id === "string" && typeof (item as Record<string, unknown>).title === "string"
    ? [[(item as Record<string, string>).id, (item as Record<string, string>).title] as const] : []));
  for (const [name, schema] of Object.entries(kinds) as [keyof typeof kinds, z.ZodType][]) {
    const list = record[name];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      rejected.push({ key: `${name}:*`, text: `${objectNames[name]}: в ответе не список` });
      continue;
    }
    const valid: unknown[] = [];
    for (const item of list) {
      const parsed = schema.safeParse(item);
      if (parsed.success) {
        valid.push(parsed.data);
        continue;
      }
      const issue = parsed.error.issues[0];
      const field = String(issue?.path[0] ?? "");
      const raw = item !== null && typeof item === "object" ? (item as Record<string, unknown>) : {};
      const id = typeof raw.id === "string" || typeof raw.id === "number" ? String(raw.id).slice(0, 64) : "без id";
      const what = name === "transaction" ? describeTransaction(raw, account => titles.get(account) ?? accountTitle(account)) : id;
      rejected.push({ key: `${name}:${id}`, text: `${objectNames[name]} ${what}: ${fieldNames[field] ?? field} ${shown(raw[field])}` });
    }
    (diff as Record<string, unknown>)[name] = valid;
  }
  return { diff, problems: rejected.map(row => row.text), rejected };
}
