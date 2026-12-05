// Wire contract of the savings goals. Spain (EUR) and Russia (RUB) apart; every sum carries its goal's currency.
import { z } from "zod";
import { goalFields, goalId, goalRegion } from "./model.ts";

const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const positiveMinor = z.string().regex(/^[1-9][0-9]{0,17}$/u);
const day = z.iso.date();

/** What the owner sends: the goal without its start and archive (the service keeps them). */
export const goalInput = z.strictObject({
  id: goalId, title: z.string().trim().min(1, "Назовите цель.").max(80), kind: z.enum(["target", "cushion"]), region: goalRegion,
  targetMinor: positiveMinor.nullable(), cushionMonths: z.int().min(1).max(24).nullable(), deadline: day.nullable(),
  account: z.string().min(1).max(256), contributionMinor: positiveMinor.nullable(),
});
export type GoalInput = z.output<typeof goalInput>;

const storage = z.strictObject({ id: z.string(), balanceMinor: z.string().nullable(), on: day.nullable(), goals: z.int().nonnegative(),
  allocatedMinor: unsignedMinor, unallocatedMinor: unsignedMinor.nullable(), over: z.boolean() });
export const goalView = goalFields.extend({
  id: z.string(), targetMinor: unsignedMinor.nullable(), currency: z.string(), accountTitle: z.string(),
  cushion: z.strictObject({ mandatoryMinor: unsignedMinor, budgetMinor: unsignedMinor }).nullable(),
  savedMinor: unsignedMinor.nullable(), leftMinor: unsignedMinor.nullable(),
  contribution: z.strictObject({ minor: unsignedMinor, source: z.enum(["owner", "computed"]) }).nullable(),
  expectedByTodayMinor: unsignedMinor.nullable(), state: z.enum(["reached", "overdue", "behind", "on_track"]),
  storage, note: z.string().nullable(), version: z.int().positive(),
});
export type GoalViewWire = z.output<typeof goalView>;
export const goalAccount = z.strictObject({ id: z.string(), title: z.string(), region: goalRegion, currency: z.string() });

export const goalsListView = z.strictObject({ today: day, goals: goalView.array(), accounts: goalAccount.array() });
export type GoalsListView = z.output<typeof goalsListView>;
export const goalVersionView = z.strictObject({ version: z.int().positive(), at: z.iso.datetime(), author: z.string(),
  body: goalFields });

export const goalsRpcSchemas = {
  "goals.list": { input: z.strictObject({ includeArchived: z.boolean().optional() }), output: goalsListView },
  /** Creates or changes a goal by its id; the same goal again changes nothing. */
  "goals.save": { input: goalInput, output: z.strictObject({ id: z.string(), version: z.int().positive(), changed: z.boolean() }) },
  /** «В архив» / «Вернуть»: goals are never deleted. */
  "goals.archive": { input: z.strictObject({ id: goalId, archived: z.boolean() }), output: z.strictObject({ id: z.string(), changed: z.boolean() }) },
  /** What of an account's balance is each goal's; the sum may not pass the balance; `null` — the whole balance when alone. */
  "goals.allocate": {
    input: z.strictObject({ account: z.string().min(1).max(256), rows: z.strictObject({ goal: goalId, minor: unsignedMinor.nullable() }).array().min(1).max(50) }),
    output: z.strictObject({ changed: z.int().nonnegative() }),
  },
  "goals.history": { input: z.strictObject({ id: goalId }), output: z.strictObject({ rows: goalVersionView.array() }) },
};
