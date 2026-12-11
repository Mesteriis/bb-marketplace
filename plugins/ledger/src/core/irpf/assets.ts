// Fixed assets of the autónomo and their depreciation under estimación directa simplificada: the simplified table of
// the Orden of 27 March 1998 (BOE-A-1998-7200), straight-line by days in service, the maximum rate of the group; new
// items up to EUR 300 each are written off in the year they start (art. 12.3.e LIS, EUR 25,000 a year, through art.
// 28.1 LIRPF). An estimate waiting for the accountant.
import { z } from "zod";
import { euro } from "../spain-tax/text.ts";
import { chooseRule, conflictNote, freeNote, lawRules, overCapNote, ruleLabel, usedNote, writeOffSnapshot, type LowValueRule } from "./low-value.ts";

export { assetGroup, assetGroups, type AssetGroup } from "./groups.ts";
import { assetGroup, assetGroups } from "./groups.ts";

const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const id = z.string().min(1).max(256);
export const fixedAsset = z.strictObject({
  id, title: z.string().trim().min(1).max(255), group: assetGroup,
  /** The day it was put to use (puesta en funcionamiento). */
  inServiceOn: z.iso.date(),
  /** The IRPF cost: the price without the IVA deducted in model 303. */
  costMinor: unsignedMinor.refine(value => value !== "0", "Стоимость больше нуля."),
  /** New (not second-hand): only a new item up to EUR 300 is written off at once. */
  isNew: z.boolean(),
  /** Intangible (a software licence): the free write-off of art. 12.3.e LIS is for tangible items only — by the table. */
  intangible: z.boolean().optional(),
  /** The Ledger expense it came from; it leaves the deductions, depreciation takes its place. */
  source: z.strictObject({ projectId: id, expenseId: id }).nullable(),
  review: z.enum(["needs_review", "confirmed"]),
  /** When it entered the register: on one day of putting to use, the earlier one takes the annual cap first. */
  addedAt: z.iso.datetime().optional(),
  /** Frozen when its period closed: written off at once or by the table, whatever versions come later. */
  writeOff: writeOffSnapshot.optional(),
});
export type FixedAsset = z.output<typeof fixedAsset>;


const daysIn = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 366 : 365;
const dayIndex = (date: string) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000;
/** Days from `from` to `through`, both included; 0 when `through` is before `from`. */
const daysBetween = (from: string, through: string) => through < from ? 0 : dayIndex(through) - dayIndex(from) + 1;
/** Half a cent up. */
const share = (cost: bigint, percent: number, days: number, yearDays: number) =>
  (cost * BigInt(percent) * BigInt(days) * 2n + 100n * BigInt(yearDays)) / (200n * BigInt(yearDays));

export type WriteOffDecision = {
  free: boolean; note: string | null;
  /** The version that decided and those it outranked (labels); `conflict` — versions of one priority, no choice made. */
  rule: string | null; overridden: string[]; conflict: boolean;
};

/** How each asset is written off: frozen as it was when its period closed, otherwise by the version in force on its day —
 * new, up to the unit limit, in order of start, until the year's cap. */
export function writeOffs(assets: readonly FixedAsset[], rules: readonly LowValueRule[]) {
  const decided = new Map<string, WriteOffDecision>();
  const used = new Map<string, bigint>();
  // By the day of putting to use, then by the order the owner added them (stable), the id last for copies without it.
  const order = (asset: FixedAsset) => asset.addedAt ?? "";
  for (const asset of [...assets].sort((a, b) => a.inServiceOn.localeCompare(b.inServiceOn) || order(a).localeCompare(order(b))
    || a.id.localeCompare(b.id))) {
    const cost = BigInt(asset.costMinor);
    const year = asset.inServiceOn.slice(0, 4);
    if (asset.writeOff) {
      const free = asset.writeOff.method === "free";
      if (free) used.set(year, (used.get(year) ?? 0n) + cost);
      const snapshot = asset.writeOff;
      const limit = snapshot.unitLimitMinor;
      decided.set(asset.id, { free, note: free && limit && snapshot.ruleFrom ? freeNote({ unitLimitMinor: limit, from: snapshot.ruleFrom,
        source: snapshot.source }) : null,
        rule: `зафиксировано при закрытии периода: ${limit ? `до ${euro(limit)} за единицу, ` : ""}${snapshot.source}`,
        overridden: [], conflict: false });
      continue;
    }
    if (asset.intangible) {
      decided.set(asset.id, { free: false, rule: null, overridden: [], conflict: false,
        note: "Нематериальный актив (программа, лицензия): свободное списание до 300 € — только для материальных (ст. 12.3.e LIS); по таблице." });
      continue;
    }
    const choice = chooseRule(rules, asset);
    const base = { rule: choice.rule ? ruleLabel(choice.rule) : null, overridden: choice.overridden.map(ruleLabel), conflict: false };
    if (choice.conflict.length) {
      decided.set(asset.id, { ...base, free: false, note: conflictNote(choice.conflict), conflict: true });
      continue;
    }
    const rule = choice.rule;
    if (!rule) {
      decided.set(asset.id, { ...base, free: false, note: asset.isNew ? null : usedNote });
      continue;
    }
    if (cost > BigInt(rule.unitLimitMinor)) {
      decided.set(asset.id, { ...base, free: false, note: null });
      continue;
    }
    const total = (used.get(year) ?? 0n) + cost;
    if (total > BigInt(rule.annualCapMinor)) {
      decided.set(asset.id, { ...base, free: false, note: overCapNote(rule.annualCapMinor) });
      continue;
    }
    used.set(year, total);
    decided.set(asset.id, { ...base, free: true, note: freeNote(rule) });
  }
  return decided;
}

/** The day depreciation starts: put to use, and not before the activity began (afectación, the alta). */
const startOf = (asset: FixedAsset, activityFrom: string | null) =>
  activityFrom && activityFrom > asset.inServiceOn ? activityFrom : asset.inServiceOn;

/** Depreciation of one asset through a day: by days of each year from its start, never above what is left. */
function accrued(asset: FixedAsset, through: string, free: boolean, activityFrom: string | null) {
  const cost = BigInt(asset.costMinor);
  const start = startOf(asset, activityFrom);
  if (through < start) return 0n;
  if (free) return cost;
  const rate = assetGroups[asset.group].ratePercent;
  let total = 0n;
  for (let year = Number(start.slice(0, 4)); year <= Number(through.slice(0, 4)); year++) {
    const from = year === Number(start.slice(0, 4)) ? start : `${year}-01-01`;
    const until = year === Number(through.slice(0, 4)) ? through : `${year}-12-31`;
    const part = share(cost, rate, daysBetween(from, until), daysIn(year));
    total = total + part > cost ? cost : total + part;
  }
  return total;
}

export type DepreciationRow = {
  asset: FixedAsset; yearMinor: string; method: "table" | "free";
  /** Why: written off at once by which version, second-hand, over the year's cap, a conflict. */
  note: string | null;
  /** The version that decided (with its priority and basis), the ones it outranked, a conflict of equal priorities. */
  rule: string | null; overridden: string[]; conflict: boolean;
  /** Depreciated before the year and what is left after it. */
  beforeMinor: string; leftMinor: string; daysInYear: number; daysInService: number;
};

/** Each asset's depreciation of a year; `activityFrom` — the alta, nothing is depreciated before it. */
export function depreciationOf(assets: readonly FixedAsset[], year: number, activityFrom: string | null = null,
  rules: readonly LowValueRule[] = lawRules): DepreciationRow[] {
  const decided = writeOffs(assets, rules);
  return assets.map(asset => {
    const isFree = decided.get(asset.id)?.free ?? false;
    const before = accrued(asset, `${year - 1}-12-31`, isFree, activityFrom);
    const after = accrued(asset, `${year}-12-31`, isFree, activityFrom);
    const start = startOf(asset, activityFrom);
    const from = start > `${year}-01-01` ? start : `${year}-01-01`;
    return { asset, yearMinor: (after - before).toString(), method: isFree ? "free" : "table", note: decided.get(asset.id)?.note ?? null,
      rule: decided.get(asset.id)?.rule ?? null, overridden: decided.get(asset.id)?.overridden ?? [], conflict: decided.get(asset.id)?.conflict ?? false,
      beforeMinor: before.toString(),
      leftMinor: (BigInt(asset.costMinor) - after).toString(), daysInYear: daysIn(year), daysInService: daysBetween(from, `${year}-12-31`) };
  });
}

/** Depreciation of the year of `through` from its 1 January to that day (model 130 is cumulative within the year). */
export function depreciationThrough(assets: readonly FixedAsset[], through: string, activityFrom: string | null = null,
  rules: readonly LowValueRule[] = lawRules) {
  const decided = writeOffs(assets, rules);
  const yearStart = `${Number(through.slice(0, 4)) - 1}-12-31`;
  const rows = assets.map(asset => {
    const isFree = decided.get(asset.id)?.free ?? false;
    return { asset, minor: accrued(asset, through, isFree, activityFrom) - accrued(asset, yearStart, isFree, activityFrom) };
  }).filter(row => row.minor > 0n);
  return { minor: rows.reduce((sum, row) => sum + row.minor, 0n), rows };
}
