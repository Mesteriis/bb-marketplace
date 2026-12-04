// Fixed assets of the autónomo and their depreciation under estimación directa simplificada: the simplified table of
// the Orden of 27 March 1998 (BOE-A-1998-7200), straight-line by days in service, the maximum rate of the group; new
// items up to EUR 300 each are written off in the year they start (art. 12.3.e LIS, EUR 25,000 a year, through art.
// 28.1 LIRPF). An estimate waiting for PBA.
import { z } from "zod";

/** The groups of the simplified table that an autónomo's activity uses (1–6; livestock and crops are left out). */
export const assetGroups = {
  buildings: { number: 1, label: "Edificios y otras construcciones", ratePercent: 3, maxYears: 68 },
  furniture: { number: 2, label: "Instalaciones, mobiliario, enseres y resto del inmovilizado material", ratePercent: 10, maxYears: 20 },
  machinery: { number: 3, label: "Maquinaria", ratePercent: 12, maxYears: 18 },
  transport: { number: 4, label: "Elementos de transporte", ratePercent: 16, maxYears: 14 },
  information: { number: 5, label: "Equipos para tratamiento de la información y sistemas y programas informáticos", ratePercent: 26, maxYears: 10 },
  tools: { number: 6, label: "Útiles y herramientas", ratePercent: 30, maxYears: 8 },
} as const;
export const assetGroup = z.enum(["buildings", "furniture", "machinery", "transport", "information", "tools"]);
export type AssetGroup = z.output<typeof assetGroup>;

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
  /** The Ledger expense it came from; it leaves the deductions, depreciation takes its place. */
  source: z.strictObject({ projectId: id, expenseId: id }).nullable(),
  review: z.enum(["needs_review", "confirmed"]),
});
export type FixedAsset = z.output<typeof fixedAsset>;

/** New items up to this cost each are written off at once (art. 12.3.e LIS). */
export const lowValueMinor = 30_000n;
/** At most this much of them a year. */
export const lowValueYearMinor = 2_500_000n;

const daysIn = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 366 : 365;
const dayIndex = (date: string) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000;
/** Days from `from` to `through`, both included; 0 when `through` is before `from`. */
const daysBetween = (from: string, through: string) => through < from ? 0 : dayIndex(through) - dayIndex(from) + 1;
/** Half a cent up. */
const share = (cost: bigint, percent: number, days: number, yearDays: number) =>
  (cost * BigInt(percent) * BigInt(days) * 2n + 100n * BigInt(yearDays)) / (200n * BigInt(yearDays));

/** The ids written off at once in their year: new, up to EUR 300, in order of start, until the year's limit. */
function freeIds(assets: readonly FixedAsset[]) {
  const free = new Set<string>();
  const used = new Map<string, bigint>();
  for (const asset of [...assets].sort((a, b) => a.inServiceOn.localeCompare(b.inServiceOn) || a.id.localeCompare(b.id))) {
    const cost = BigInt(asset.costMinor);
    if (!asset.isNew || cost > lowValueMinor) continue;
    const year = asset.inServiceOn.slice(0, 4);
    const total = (used.get(year) ?? 0n) + cost;
    if (total > lowValueYearMinor) continue;
    used.set(year, total);
    free.add(asset.id);
  }
  return free;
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
  /** Depreciated before the year and what is left after it. */
  beforeMinor: string; leftMinor: string; daysInYear: number; daysInService: number;
};

/** Each asset's depreciation of a year; `activityFrom` — the alta, nothing is depreciated before it. */
export function depreciationOf(assets: readonly FixedAsset[], year: number, activityFrom: string | null = null): DepreciationRow[] {
  const free = freeIds(assets);
  return assets.map(asset => {
    const isFree = free.has(asset.id);
    const before = accrued(asset, `${year - 1}-12-31`, isFree, activityFrom);
    const after = accrued(asset, `${year}-12-31`, isFree, activityFrom);
    const start = startOf(asset, activityFrom);
    const from = start > `${year}-01-01` ? start : `${year}-01-01`;
    return { asset, yearMinor: (after - before).toString(), method: isFree ? "free" : "table", beforeMinor: before.toString(),
      leftMinor: (BigInt(asset.costMinor) - after).toString(), daysInYear: daysIn(year), daysInService: daysBetween(from, `${year}-12-31`) };
  });
}

/** Depreciation of the year of `through` from its 1 January to that day (model 130 is cumulative within the year). */
export function depreciationThrough(assets: readonly FixedAsset[], through: string, activityFrom: string | null = null) {
  const free = freeIds(assets);
  const yearStart = `${Number(through.slice(0, 4)) - 1}-12-31`;
  const rows = assets.map(asset => {
    const isFree = free.has(asset.id);
    return { asset, minor: accrued(asset, through, isFree, activityFrom) - accrued(asset, yearStart, isFree, activityFrom) };
  }).filter(row => row.minor > 0n);
  return { minor: rows.reduce((sum, row) => sum + row.minor, 0n), rows };
}
