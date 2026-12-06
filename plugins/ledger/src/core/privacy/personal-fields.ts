// The one list of personal fields Ledger keeps out of its journals. A journal says what changed and who changed it; the
// values of these fields live only in their own records (the registry, the family questionnaire, residence, the year's
// decisions), never in a journal or a backup of one.

/** Per kind of record: its personal fields. */
export const personalFields = {
  /** The owner's business: NIF and bank details, the address. */
  business: ["taxId", "address", "bankName", "iban", "bic"],
  /** A client (may be a person: es_individual, eu_individual). */
  client: ["legalName", "address", "taxId"],
  /** The Atlassian account's e-mail. */
  jiraConnection: ["email"],
  /** «Анкета семьи»: marriage, the spouse's residence and income, the children's birth years. */
  family: ["marriedOn", "spouseResident", "spouseIncomeMinor", "children"],
  /** Tax residence of a year: statuses, days in Russia, the source document. */
  residence: ["es", "ru", "source"],
  /** The year's decisions: withholdings and the income from Russia. */
  yearSettings: ["withholdingMinor", "foreign"],
} as const satisfies Record<string, readonly string[]>;
export type PersonalKind = keyof typeof personalFields;

/** A required field cannot be dropped from a record that must still read: it gets this placeholder instead. */
export const hiddenPlaceholders: Partial<Record<string, unknown>> = { email: "hidden@ledger.invalid" };

/** The record without its personal fields (required ones as a placeholder). */
export function withoutPersonal<T extends Record<string, unknown>>(value: T, kind: PersonalKind, required: readonly string[] = []): T {
  const result: Record<string, unknown> = { ...value };
  for (const field of personalFields[kind]) {
    if (!(field in result)) continue;
    if (required.includes(field)) result[field] = hiddenPlaceholders[field] ?? null;
    else delete result[field];
  }
  return result as T;
}

/** The personal fields whose values differ between two versions of a record (an absent version — every one present). */
export function changedPersonal(before: Record<string, unknown> | null, after: Record<string, unknown> | null, kind: PersonalKind): string[] {
  return personalFields[kind].filter(field => JSON.stringify(before?.[field] ?? null) !== JSON.stringify(after?.[field] ?? null));
}

/** The kind of a registry record whose fields are listed above; `null` — it has none. */
export function registryPersonalKind(kind: string): PersonalKind | null {
  return kind === "business" || kind === "client" || kind === "jiraConnection" ? kind : null;
}
