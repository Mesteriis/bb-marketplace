// The owner's questionnaire for «Фискальный радар» (R2): what the opportunities are matched against, beyond the family
// questionnaire of «IRPF» (marriage, the spouse's income, children — read through its narrow port, never copied here).
// It stays in Ledger's database; the agent sees only the anonymized profile built from it.
import { z } from "zod";
import { opportunityTopic } from "./opportunity.ts";

const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,17})$/u);
const year = z.int().min(1900).max(2100);

/** The autonomous communities and cities of Spain by their ISO 3166-2:ES codes. */
export const ccaa = z.enum(["AN", "AR", "AS", "IB", "CN", "CB", "CL", "CM", "CT", "EX", "GA", "MD", "MC", "NC", "PV", "RI", "VC", "CE", "ML"]);
export type Ccaa = z.output<typeof ccaa>;
export const ccaaLabels: Record<Ccaa, string> = { AN: "Андалусия", AR: "Арагон", AS: "Астурия", IB: "Балеарские острова", CN: "Канарские острова",
  CB: "Кантабрия", CL: "Кастилия и Леон", CM: "Кастилия — Ла-Манча", CT: "Каталония", EX: "Эстремадура", GA: "Галисия", MD: "Мадрид",
  MC: "Мурсия", NC: "Наварра", PV: "Страна Басков", RI: "Риоха", VC: "Валенсия", CE: "Сеута", ML: "Мелилья" };

export const citizenship = z.enum(["eu", "non_eu"]);
/** `eu_registration` — certificado de registro de ciudadano UE; `temporary` / `long_term` — TIE; `none` — no residence. */
export const residenceKind = z.enum(["none", "eu_registration", "temporary", "long_term"]);
export const studyLevel = z.enum(["school", "vocational", "bachelor", "master", "doctorate", "other"]);
export type StudyLevel = z.output<typeof studyLevel>;
export const tenure = z.enum(["rent", "own", "other"]);

const person = z.strictObject({ birthYear: year.nullable(), citizenship: citizenship.nullable(), residence: residenceKind.nullable() });

export const questionnaire = z.strictObject({
  region: ccaa.nullable(),
  municipality: z.string().trim().min(1).max(80).nullable(),
  owner: person,
  /** Read only while the family questionnaire says married. */
  spouse: person,
  /** Members of the household besides the owner, the spouse and the children of the family questionnaire. */
  otherMembers: z.int().min(0).max(20),
  housing: z.strictObject({
    tenure: tenure.nullable(),
    /** The year the rent contract was signed. */
    contractYear: year.nullable(),
    /** The rent a month, typed; a chosen regular payment wins over it. */
    monthlyMinor: unsignedMinor.nullable(),
    /** A regular payment of «Подписки» the rent is read from. */
    subscriptionId: z.string().min(1).max(256).nullable(),
  }),
  /** Who studies: the owner, the spouse or a child of the family questionnaire (`child` — its index there). */
  studies: z.strictObject({
    who: z.enum(["owner", "spouse", "child"]), child: z.int().min(0).max(19).nullable(),
    institution: z.enum(["public", "private"]), region: ccaa.nullable(), level: studyLevel,
    /** The first calendar year of the academic year the studies started (2025 — 2025/2026). */
    since: year,
    feeMinor: unsignedMinor.nullable(),
  }).array().max(10),
  topics: opportunityTopic.array().max(7),
});
export type Questionnaire = z.output<typeof questionnaire>;

export const emptyQuestionnaire: Questionnaire = {
  region: null, municipality: null, owner: { birthYear: null, citizenship: null, residence: null },
  spouse: { birthYear: null, citizenship: null, residence: null }, otherMembers: 0,
  housing: { tenure: null, contractYear: null, monthlyMinor: null, subscriptionId: null }, studies: [], topics: [],
};
