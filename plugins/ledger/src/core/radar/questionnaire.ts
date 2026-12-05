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

/** Provinces by their INE codes; the agent may see the province (public, coarse), never the address. */
export const provinceLabels = { "01": "Araba/Álava", "02": "Albacete", "03": "Alicante/Alacant", "04": "Almería", "05": "Ávila", "06": "Badajoz",
  "07": "Illes Balears", "08": "Barcelona", "09": "Burgos", "10": "Cáceres", "11": "Cádiz", "12": "Castellón/Castelló", "13": "Ciudad Real",
  "14": "Córdoba", "15": "A Coruña", "16": "Cuenca", "17": "Girona", "18": "Granada", "19": "Guadalajara", "20": "Gipuzkoa", "21": "Huelva",
  "22": "Huesca", "23": "Jaén", "24": "León", "25": "Lleida", "26": "La Rioja", "27": "Lugo", "28": "Madrid", "29": "Málaga", "30": "Murcia",
  "31": "Navarra", "32": "Ourense", "33": "Asturias", "34": "Palencia", "35": "Las Palmas", "36": "Pontevedra", "37": "Salamanca",
  "38": "Santa Cruz de Tenerife", "39": "Cantabria", "40": "Segovia", "41": "Sevilla", "42": "Soria", "43": "Tarragona", "44": "Teruel",
  "45": "Toledo", "46": "Valencia/València", "47": "Valladolid", "48": "Bizkaia", "49": "Zamora", "50": "Zaragoza", "51": "Ceuta", "52": "Melilla" } as const;
export type Province = keyof typeof provinceLabels;
export const province = z.enum(Object.keys(provinceLabels) as [Province, ...Province[]]);

/** A place name that may reach the agent: one line, letters, spaces, hyphens, apostrophes and dots, at most 60 and 6 words. */
export const placeName = /^\p{L}[\p{L}\p{M} '’.-]{0,59}$/u;
const sharable = (value: string) => placeName.test(value) && value.split(/\s+/u).filter(Boolean).length <= 6;
export const safePlaceName = (value: string | null) => value !== null && sharable(value.trim()) ? value.trim() : null;
/** Words of a street address: never a municipality. */
const addressWords = new Set(["calle", "carrer", "avenida", "avinguda", "plaza", "placa", "passeig", "paseo", "numero", "piso"]);
export const looksLikeAddress = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}]+/u)
  .some(word => addressWords.has(word));
const addressError = "Муниципалитет: это похоже на адрес — укажите только название муниципалитета.";
const shareError = "Муниципалитет для агента: до 60 знаков, не больше 6 слов, только буквы, пробел, дефис, апостроф и точка.";

export const citizenship = z.enum(["eu", "non_eu"]);
/** `eu_registration` — certificado de registro de ciudadano UE; `temporary` / `long_term` — TIE; `none` — no residence. */
export const residenceKind = z.enum(["none", "eu_registration", "temporary", "long_term"]);
export const studyLevel = z.enum(["school", "vocational", "bachelor", "master", "doctorate", "other"]);
export type StudyLevel = z.output<typeof studyLevel>;
export const tenure = z.enum(["rent", "own", "other"]);

const person = z.strictObject({ birthYear: year.nullable(), citizenship: citizenship.nullable(), residence: residenceKind.nullable() });

export const questionnaire = z.strictObject({
  region: ccaa.nullable(),
  province: province.nullable().default(null),
  /** Kept in Ledger for matching (one line, never an address); the agent sees only that it is set, unless `shareMunicipality`. */
  municipality: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]+$/u).refine(value => !looksLikeAddress(value), addressError).nullable(),
  /** The owner's explicit choice to give the municipality's name to the agent; off by default. */
  shareMunicipality: z.boolean().default(false),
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
  /** The household's income of a year Ledger does not count (the art. 93 regime, no data), in the owner's words: the
   * agent sees it as a 5 000 € range. Older questionnaires have none. */
  income: z.strictObject({ year, minor: unsignedMinor }).nullable().default(null),
}).superRefine((value, context) => {
  if (value.shareMunicipality && value.municipality !== null && !sharable(value.municipality)) {
    context.addIssue({ code: "custom", path: ["municipality"], message: shareError });
  }
});
export type Questionnaire = z.output<typeof questionnaire>;

/** A stored questionnaire, also of an older form: a municipality that may not go to the agent turns sharing off (the
 * owner keeps the name); one that does not read at all — `null`. */
export function readQuestionnaire(body: unknown): Questionnaire | null {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const row = body as Record<string, unknown>;
    const name = typeof row.municipality === "string" ? row.municipality.trim() : null;
    if (row.shareMunicipality === true && (name === null || !sharable(name))) body = { ...row, shareMunicipality: false };
  }
  return questionnaire.safeParse(body).data ?? null;
}

export const emptyQuestionnaire: Questionnaire = {
  region: null, province: null, municipality: null, shareMunicipality: false, owner: { birthYear: null, citizenship: null, residence: null },
  spouse: { birthYear: null, citizenship: null, residence: null }, otherMembers: 0,
  housing: { tenure: null, contractYear: null, monthlyMinor: null, subscriptionId: null }, studies: [], topics: [], income: null,
};
