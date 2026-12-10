// Tax audit of 10.12.2026: two notes joined the answers of the target and of model 100 and no figure moved — the expenses
// by cash whose day of payment no statement confirms (item 3), and the unknown share of last year's income under
// withholding (item 5). The byte guards of earlier builds leave out these two notes only; every figure is compared as before.
const auditNotes = [/^Кассовый критерий \d{4}: расходов без привязанного списания/u, /^Доля дохода с удержанием IRPF за \d{4} неизвестна/u];
export const withoutAuditNotes = (value: unknown): unknown => Array.isArray(value)
  ? value.filter(item => !(typeof item === "string" && auditNotes.some(note => note.test(item)))).map(withoutAuditNotes)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutAuditNotes(item)])) : value;
