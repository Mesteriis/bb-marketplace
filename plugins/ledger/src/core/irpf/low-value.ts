// «Escaso valor» (art. 12.3.e LIS) as versions in time: a new item up to the unit limit is written off at once, up to the
// annual cap. The law's version and the owner's own ones; an asset takes the version in force on its day of putting to
// use, never today's. A closed period (a filed 130 or 100, a year the owner closed) keeps its deductions: no version may
// start inside it, and the decision of an asset of a closed period is frozen into the asset.
import { z } from "zod";
import { dayText, euro } from "../spain-tax/text.ts";
import { writeOffs, type FixedAsset } from "./assets.ts";

const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const day = z.iso.date();

export const lowValueRule = z.strictObject({
  /** A version is never rewritten: a change is a new version with its own id. */
  id: z.string().min(1).max(256),
  /** The day the version is meant from (the law's or the owner's word). */
  from: day,
  /** «Применить с даты»: when the version reaches into a closed period, it applies only from this day on. */
  appliedFrom: day.nullable(),
  unitLimitMinor: unsignedMinor, annualCapMinor: unsignedMinor,
  source: z.string().trim().min(1).max(500),
  setBy: z.enum(["law", "owner"]),
});
export type LowValueRule = z.output<typeof lowValueRule>;
/** What the owner sends: the id is given by the store. */
export const lowValueRuleInput = lowValueRule.omit({ id: true });
export type LowValueRuleInput = z.output<typeof lowValueRuleInput>;

/** The law in force: LIS art. 12.3.e since the Ley 27/2014 (periods from 1 January 2015), unchanged by RDL 43/2026. */
export const lawRules: readonly LowValueRule[] = [{ id: "law-2015-01-01", from: "2015-01-01", appliedFrom: null, unitLimitMinor: "30000", annualCapMinor: "2500000",
  source: "LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)", setBy: "law" }];

/** The decision of an asset of a closed period, kept with it. */
export const writeOffSnapshot = z.strictObject({
  method: z.enum(["free", "table"]), unitLimitMinor: unsignedMinor, ruleFrom: day, source: z.string(), frozenOn: day,
});
export type WriteOffSnapshot = z.output<typeof writeOffSnapshot>;

export const effectiveFrom = (rule: LowValueRuleInput) => rule.appliedFrom ?? rule.from;

/** The version in force on a day: the latest that started on or before it. */
export function ruleFor(rules: readonly LowValueRule[], date: string): LowValueRule {
  const found = [...rules].filter(rule => effectiveFrom(rule) <= date)
    .sort((a, b) => effectiveFrom(a).localeCompare(effectiveFrom(b)) || (a.setBy === "owner" ? 1 : -1)).at(-1);
  return found ?? lawRules[0];
}

const quarterEnd = (year: number, quarter: number) => `${year}-${String(quarter * 3).padStart(2, "0")}-${quarter === 1 || quarter === 4 ? "31" : "30"}`;
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The last day of the closed periods: a quarter of a filed 130, a year of a filed 100 or one the owner closed. */
export function closedThrough(input: { declarations: readonly { model: string; year: number; quarter: number | null }[]; closedYears: readonly number[] }) {
  const ends = [
    ...input.declarations.flatMap(row => row.model === "130" && row.quarter ? [quarterEnd(row.year, row.quarter)]
      : row.model === "100" ? [`${row.year}-12-31`] : []),
    ...input.closedYears.map(year => `${year}-12-31`),
  ].sort();
  return ends.at(-1) ?? null;
}

/** May an owner's version be saved or removed: limits above zero; it starts on the first open day or later — after the
 * closed periods, or without them not before `floor` (the start of the activity): the law's past is never rewritten. */
export function checkRule(rule: LowValueRuleInput, closed: string | null, floor: string | null):
  { ok: boolean; firstOpenDay: string | null; reason: string | null } {
  const firstOpenDay = closed ? nextDay(closed) : floor;
  if (rule.unitLimitMinor === "0" || rule.annualCapMinor === "0") {
    return { ok: false, firstOpenDay, reason: "Порог за единицу и годовой лимит — больше нуля." };
  }
  if (!firstOpenDay || effectiveFrom(rule) >= firstOpenDay) return { ok: true, firstOpenDay, reason: null };
  if (!closed) {
    return { ok: false, firstOpenDay, reason: `Версия владельца не может начинаться раньше ${dayText(firstOpenDay)} (начало деятельности или первый открытый день): прошлое по закону не переписывается.` };
  }
  return { ok: false, firstOpenDay, reason: `Период по ${dayText(closed)} закрыт (поданы декларации): версия с ${dayText(effectiveFrom(rule))} изменила бы его вычеты. Укажите «применить с даты» не раньше ${dayText(firstOpenDay)}.` };
}

/** Words for a free write-off by a version. */
export const freeNote = (rule: { unitLimitMinor: string; from: string; source: string }) =>
  `Списано сразу, escaso valor: до ${euro(rule.unitLimitMinor)} за единицу, с ${dayText(rule.from)} (${rule.source}).`;
export const usedNote = "Б/у: libertad de amortización ст. 12.3.e LIS только для новых — по таблице.";
export const overCapNote = (cap: string) => `Сверх годового лимита escaso valor ${euro(cap)} — по таблице.`;

/** Assets of the closed periods keep their decision: frozen into the asset the first time its period is closed. */
export function freezeClosed(assets: readonly FixedAsset[], rules: readonly LowValueRule[], closed: string | null, today: string): FixedAsset[] {
  if (!closed) return [...assets];
  const decided = writeOffs(assets, rules);
  return assets.map(asset => {
    if (asset.writeOff || asset.inServiceOn > closed) return asset;
    const rule = ruleFor(rules, asset.inServiceOn);
    return { ...asset, writeOff: { method: decided.get(asset.id)?.free ? "free" : "table", unitLimitMinor: rule.unitLimitMinor,
      ruleFrom: rule.from, source: rule.source, frozenOn: today } };
  });
}
