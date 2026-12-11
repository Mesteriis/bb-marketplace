// Tax audit of 10.12.2026: two notes joined the answers of the target and of model 100 and no figure moved — the expenses
// by cash whose day of payment no statement confirms (item 3), and the unknown share of last year's income under
// withholding (item 5). Old tails of the tax audit (11.12.2026, item 6) added a third, again without a figure: a negative
// general base that Ledger does not carry forward (art. 50.3 LIRPF). The byte guards of earlier builds leave out these
// notes only; every figure is compared as before.
const auditNotes = [/^Кассовый критерий \d{4}: расходов без привязанного списания/u, /^Доля дохода с удержанием IRPF за \d{4} неизвестна/u,
  /^Отрицательная база \d{4}: /u];
// The owner's word of 11.12.2026 (one source of an account's balance): a balance line names its origin (`origin`, beside
// `stale`) — a field, not a figure; the balances themselves are compared as before.
const balanceLine = (value: object) => "stale" in value && "debt" in value;
export const withoutAuditNotes = (value: unknown): unknown => Array.isArray(value)
  ? value.filter(item => !(typeof item === "string" && auditNotes.some(note => note.test(item)))).map(withoutAuditNotes)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value)
    .filter(([key]) => !(key === "origin" && balanceLine(value))).map(([key, item]) => [key, withoutAuditNotes(item)])) : value;
