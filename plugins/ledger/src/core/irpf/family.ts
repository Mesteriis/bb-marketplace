// The family for model 100: the owner's questionnaire (married since, the spouse's residence and income, children) and
// the year's filing — individual or joint (tributación conjunta). Art. 84 LIRPF (BOE-A-2006-20764, checked 2026-12-04):
// 84.2.3.º — spouses reduce the base by 3 400 € a year, the general base first without going below zero, the rest from
// the savings base, also not below zero; 84.2.2.º — one personal minimum of art. 57.1 whatever the number of members.
// Joint filing is not open in the years of the art. 93 regime (2023–2025, model 151 — the owner's word, waits for the accountant).
import { z } from "zod";

const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,17})$/u);

export const familyStatus = z.strictObject({
  /** The wedding day; `null` — not married. */
  marriedOn: z.iso.date().nullable(),
  /** The spouse is a tax resident of Spain (the unit of art. 82 needs it). */
  spouseResident: z.boolean(),
  /** The spouse's income of the year, EUR cents (0 by the questionnaire). */
  spouseIncomeMinor: unsignedMinor,
  children: z.strictObject({ birthYear: z.int().min(1950).max(2100) }).array().max(20),
});
export type FamilyStatus = z.output<typeof familyStatus>;

/** The narrow read port of the questionnaire: «Фискальный радар» reads the same. */
export interface FamilyStatusReader {
  familyStatus(): FamilyStatus | null;
}

export const filingKind = z.enum(["individual", "joint"]);
export type FilingKind = z.output<typeof filingKind>;

/** Art. 84.2.3.º LIRPF: the first kind of family unit (spouses), cents. */
export const jointReductionMinor = 340_000n;
/** The years of the art. 93 regime (impatriados): joint filing is not open. */
export const article93Years: ReadonlySet<number> = new Set([2023, 2024, 2025]);

/** The reduction taken from the general base first, the rest from the savings base; neither goes below zero. */
export function jointReduction(general: bigint, savings: bigint) {
  const fromGeneral = general < jointReductionMinor ? (general > 0n ? general : 0n) : jointReductionMinor;
  const rest = jointReductionMinor - fromGeneral;
  const fromSavings = savings < rest ? (savings > 0n ? savings : 0n) : rest;
  return { generalMinor: general - fromGeneral, savingsMinor: savings - fromSavings, unusedMinor: rest - fromSavings };
}

/**
 * Whether joint filing is open in `year` and the variant in force: the owner's word, else joint when open. Open only with
 * a stored questionnaire married by 31 December of the year with a resident spouse; without one — individual and an
 * invitation, so an update never changes the year's result by itself.
 */
export function filingFor(year: number, family: FamilyStatus | null, chosen: FilingKind | null):
  { available: boolean; selected: FilingKind; reason: string | null } {
  let reason: string | null = null;
  if (article93Years.has(year)) reason = "Общая подача недоступна в годы режима ст. 93 LIRPF (2023–2025, модель 151) — ждёт бухгалтера.";
  else if (!family) reason = "Общая подача: заполните анкету семьи.";
  else if ((family.marriedOn === null || family.marriedOn > `${year}-12-31`)) reason = `По анкете на 31.12.${year} брака нет: общая подача не предлагается.`;
  else if (!family.spouseResident) reason = "По анкете супруг(а) не налоговый резидент Испании: общая подача не предлагается.";
  if (reason) return { available: false, selected: "individual", reason };
  return { available: true, selected: chosen ?? "joint", reason: null };
}
