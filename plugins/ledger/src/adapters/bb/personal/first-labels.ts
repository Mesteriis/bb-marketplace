// The first label of an operation no rule pass has seen yet (a new import, a restored copy, a row an earlier version left):
// the rule in force now, or none. Kept by the writes that bring operations (an import's hook, a restore, a rule's change),
// and worked out in memory by a read, which keeps nothing (small slice 12).
import { categoryList } from "../../../core/personal/categories.ts";
import type { RuleLabel } from "../../../core/personal/label.ts";
import { ruleMatcher, type Rule } from "../../../core/personal/rules.ts";
import type { LabelRow, PersonalStore } from "./store.ts";

export const labelOf = (found: Rule | null): RuleLabel | null => found ? {
  sphere: found.action.sphere ?? null, category: found.action.category ?? null, ruleId: found.id,
  ...found.action.reason ? { reason: found.action.reason } : {},
} : null;

/** The first labels of the operations no pass has seen; none — an empty list. */
export function firstLabels(store: Pick<PersonalStore, "unseen" | "rules" | "categories">): LabelRow[] {
  const unseen = store.unseen();
  if (!unseen.length) return [];
  const match = ruleMatcher(store.rules(), categoryList(store.categories()));
  return unseen.map(operation => ({ account: operation.account, id: operation.id, owner: null, rule: labelOf(match(operation)) }));
}

/** Keeps the first labels; runs inside the caller's transaction. */
export function keepFirstLabels(store: Pick<PersonalStore, "unseen" | "rules" | "categories" | "saveLabel">) {
  for (const row of firstLabels(store)) store.saveLabel(row);
}
