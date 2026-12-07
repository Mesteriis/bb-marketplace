// The books' own depreciation (K2a, review 1) for the book of investment goods (HAC/773/2019 art. 4.3): straight line by
// days at the group's maximum rate of the simplified table (Orden of 27 March 1998), from the day the asset is put to use
// and not before the activity began; a new tangible item within the escaso valor version in force (LIS art. 12.3.e, by
// art. 28.1 LIRPF: EUR 300 a unit, EUR 25,000 a year) written off whole when it starts. The books record the quota of each
// closed quarter as one entry; the quarter still running is shown as an estimate, never recorded.
import type { AssetDocument, WriteOffRule } from "./documents.ts";
import type { BookPeriod } from "./model.ts";

const leap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const dayNumber = (date: string) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000;
const days = (from: string, through: string) => through < from ? 0 : dayNumber(through) - dayNumber(from) + 1;
export const quarterEnd = ({ year, quarter }: BookPeriod) => new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
export const quarterStart = ({ year, quarter }: BookPeriod) => `${year}-${String(quarter * 3 - 2).padStart(2, "0")}-01`;
export const periodOfDay = (date: string): BookPeriod => ({ year: Number(date.slice(0, 4)), quarter: Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1 });

/** Which assets are written off at once: frozen ones as frozen; otherwise the version of top priority covering the asset's
 * day and kind, in order of putting to use, within the year's cap. Two versions of one priority — none (by the table). */
export function freeWriteOffs(assets: readonly AssetDocument[], rules: readonly WriteOffRule[]) {
  const free = new Set<string>();
  const used = new Map<number, bigint>();
  const ordered = [...assets].sort((a, b) => a.inServiceOn.localeCompare(b.inServiceOn) || (a.addedAt ?? "").localeCompare(b.addedAt ?? "") || a.id.localeCompare(b.id));
  for (const asset of ordered) {
    const year = Number(asset.inServiceOn.slice(0, 4));
    const cost = BigInt(asset.costMinor);
    if (asset.writeOff) {
      if (asset.writeOff === "free") {
        free.add(asset.id);
        used.set(year, (used.get(year) ?? 0n) + cost);
      }
      continue;
    }
    if (asset.intangible) continue;
    const acting = rules.filter(rule => rule.from <= asset.inServiceOn && (!rule.until || asset.inServiceOn <= rule.until)
      && (!rule.groups || rule.groups.includes(asset.group))
      && (rule.condition === "any" || (rule.condition === "new") === asset.isNew));
    if (!acting.length) continue;
    const top = Math.max(...acting.map(rule => rule.priority));
    const best = acting.filter(rule => rule.priority === top);
    if (best.length !== 1) continue;
    const rule = best[0];
    const total = (used.get(year) ?? 0n) + cost;
    if (cost > BigInt(rule.unitLimitMinor) || total > BigInt(rule.annualCapMinor)) continue;
    used.set(year, total);
    free.add(asset.id);
  }
  return free;
}

/** Depreciation of an asset from its start through a day, never above its cost. */
export function depreciatedThrough(asset: AssetDocument, through: string, free: boolean, activityFrom: string | null) {
  const cost = BigInt(asset.costMinor);
  const start = activityFrom && activityFrom > asset.inServiceOn ? activityFrom : asset.inServiceOn;
  if (through < start) return 0n;
  if (free) return cost;
  let total = 0n;
  for (let year = Number(start.slice(0, 4)); year <= Number(through.slice(0, 4)); year++) {
    const yearDays = leap(year) ? 366 : 365;
    const count = days(year === Number(start.slice(0, 4)) ? start : `${year}-01-01`, year === Number(through.slice(0, 4)) ? through : `${year}-12-31`);
    // Half a cent up, each year apart (the table's rate is a year's).
    const part = (cost * BigInt(asset.ratePercent) * BigInt(count) * 2n + 100n * BigInt(yearDays)) / (200n * BigInt(yearDays));
    total = total + part > cost ? cost : total + part;
  }
  return total;
}

export type QuarterQuota = { asset: AssetDocument; period: BookPeriod; minor: string; free: boolean;
  /** The quarter is still running: an estimate through today, not an entry. */
  running: boolean };

/** The quota of every asset for every quarter from its start through today's: closed quarters whole, today's to today. */
export function quarterQuotas(assets: readonly AssetDocument[], rules: readonly WriteOffRule[], today: string, activityFrom: string | null): QuarterQuota[] {
  const free = freeWriteOffs(assets, rules);
  const now = periodOfDay(today);
  const result: QuarterQuota[] = [];
  for (const asset of assets) {
    const isFree = free.has(asset.id);
    const start = periodOfDay(activityFrom && activityFrom > asset.inServiceOn ? activityFrom : asset.inServiceOn);
    for (let at = start; at.year < now.year || (at.year === now.year && at.quarter <= now.quarter);
      at = at.quarter === 4 ? { year: at.year + 1, quarter: 1 } : { year: at.year, quarter: at.quarter + 1 }) {
      const running = at.year === now.year && at.quarter === now.quarter;
      const before = depreciatedThrough(asset, new Date(Date.UTC(at.year, (at.quarter - 1) * 3, 0)).toISOString().slice(0, 10), isFree, activityFrom);
      const through = depreciatedThrough(asset, running ? today : quarterEnd(at), isFree, activityFrom);
      if (through - before === 0n) continue;
      result.push({ asset, period: at, minor: (through - before).toString(), free: isFree, running });
    }
  }
  return result;
}
