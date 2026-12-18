/**
 * Divides the subthread limit between families (a main thread and its subthreads) by the
 * priority the owner set on the main thread. Pure arithmetic: no host code.
 */
export type Priority = "high" | "normal" | "background";

export const PRIORITY_WEIGHT: Record<Priority, number> = { high: 2, normal: 1, background: 0 };

interface Family {
  root: string;
  priority: Priority;
}

const byPriorityThenId = (a: Family, b: Family): number =>
  PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority] || (a.root < b.root ? -1 : a.root > b.root ? 1 : 0);

/**
 * Background families get 0. The whole limit goes to the others in proportion to their weights
 * (largest remainders; a tie goes to the higher priority, then the smaller id). Then a family left
 * with 0 takes one place from the family with the largest share, if that share is above 1 (a tie
 * is taken from the lower priority, then the larger id).
 */
export function familyShares(limit: number, families: readonly Family[]): Map<string, number> {
  const shares = new Map<string, number>();
  for (const family of families) shares.set(family.root, 0);
  const active = families.filter((f) => PRIORITY_WEIGHT[f.priority] > 0).sort(byPriorityThenId);
  const total = active.reduce((sum, f) => sum + PRIORITY_WEIGHT[f.priority], 0);
  if (total === 0 || limit <= 0) return shares;

  const remainders = new Map<string, number>();
  let assigned = 0;
  for (const family of active) {
    const scaled = limit * PRIORITY_WEIGHT[family.priority];
    const whole = Math.floor(scaled / total);
    shares.set(family.root, whole);
    remainders.set(family.root, scaled % total);
    assigned += whole;
  }
  // `active` is already in tie-break order and the sort is stable.
  const byRemainder = [...active].sort((a, b) => remainders.get(b.root)! - remainders.get(a.root)!);
  for (const family of byRemainder.slice(0, limit - assigned)) {
    shares.set(family.root, shares.get(family.root)! + 1);
  }

  for (const starved of active) {
    if (shares.get(starved.root) !== 0) continue;
    // Lowest priority, then largest id, among those holding the largest share.
    const donors = [...active].sort(byPriorityThenId).reverse();
    let donor: Family | undefined;
    for (const candidate of donors) {
      if (!donor || shares.get(candidate.root)! > shares.get(donor.root)!) donor = candidate;
    }
    if (!donor || shares.get(donor.root)! <= 1) continue;
    shares.set(donor.root, shares.get(donor.root)! - 1);
    shares.set(starved.root, 1);
  }
  return shares;
}
