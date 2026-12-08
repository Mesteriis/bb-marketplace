// The one list of personal fields Ledger keeps out of its journals. A journal says what changed and who changed it; the
// values of these fields live only in their own records (the registry, the family questionnaire, residence, the year's
// decisions), never in a journal or a backup of one.

/**
 * Free text of registry records — a name, a contract's reference, a source, a file name — may carry a person's name: its
 * values are not journalled at all, only that it changed (review 1 of the second queue, finding 10). «История» names the
 * object from the current record. A company client's name stays (a company is no person).
 */
export const freeTextFields = {
  business: ["name"], project: ["name"], contract: ["reference"], contractVersion: ["source"], rate: ["source"],
  personalIncome: ["source"], signedFile: ["name"], employmentDocument: ["name"],
} as const satisfies Record<string, readonly string[]>;

/** Per kind of record: its personal fields (and the free text above, kept out of journals the same way). */
export const personalFields = {
  /** The owner's business: its name, NIF and bank details, the address, the organisation card. */
  business: ["name", "taxId", "address", "bankName", "iban", "bic", "card"],
  project: freeTextFields.project, contract: freeTextFields.contract, contractVersion: freeTextFields.contractVersion,
  rate: freeTextFields.rate, personalIncome: freeTextFields.personalIncome, signedFile: freeTextFields.signedFile,
  employmentDocument: freeTextFields.employmentDocument,
  /** A client known to be a company (es_business, eu_business, non_eu_business). */
  client: ["legalName", "address", "taxId", "card"],
  /** A client who is a person (es_individual, eu_individual) or of no type yet: the name too (the owner's word, 06.12.2026). */
  personClient: ["name", "legalName", "address", "taxId", "card"],
  /** The owner's account: its holder, as the bank writes it (the owner's word, 06.12.2026). */
  account: ["holder"],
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
export const hiddenPlaceholders: Partial<Record<string, unknown>> = { email: "hidden@ledger.invalid", name: "Скрыто", reference: "Скрыто", source: "Скрыто" };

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

const companyKinds: readonly unknown[] = ["es_business", "eu_business", "non_eu_business"];

/**
 * The kind of a registry record whose fields are listed above; `null` — it has none. A client is a company only when
 * every version given says so: a person, a client of no type and a change of type keep the name out (fail closed).
 */
export function registryPersonalKind(kind: string, ...versions: readonly (Record<string, unknown> | null)[]): PersonalKind | null {
  if (kind === "client") return versions.some(body => body) && versions.every(body => !body || companyKinds.includes(body.taxKind))
    ? "client" : "personClient";
  return kind === "jiraConnection" || kind in freeTextFields ? kind as PersonalKind : null;
}
