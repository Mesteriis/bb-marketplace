// A savings goal of the family: what is saved for, in which region and currency, where the money lies and how much goes
// in a month. A cushion's sum is N months of the region's mandatory payments and budget. Spain (EUR) and Russia (RUB)
// apart: a goal has its region's currency only.
import { z } from "zod";

const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,17})$/u);
const positiveMinor = z.string().regex(/^[1-9][0-9]{0,17}$/u);
export const goalId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u, "Идентификатор цели — латиница, цифры, «-» и «_».");
export const goalRegion = z.enum(["ES", "RU"]);
export const goalCurrency = { ES: "EUR", RU: "RUB" } as const;

export const goalBody = z.strictObject({
  title: z.string().trim().min(1, "Назовите цель.").max(80),
  kind: z.enum(["target", "cushion"]),
  region: goalRegion,
  /** The sum of a `target` goal; a cushion counts its own. */
  targetMinor: positiveMinor.nullable(),
  /** N months of a cushion. */
  cushionMonths: z.int().min(1).max(24).nullable(),
  deadline: z.iso.date().nullable(),
  /** The owner's account or wallet the money lies on. */
  account: z.string().min(1).max(256),
  /** The owner's monthly contribution; `null` — counted from the deadline. */
  contributionMinor: positiveMinor.nullable(),
  /** What of the account's balance is this goal's; `null` — the whole balance when the goal is alone on the account. */
  allocatedMinor: unsignedMinor.nullable(),
  /** The day the goal started: the even schedule counts from it. */
  startedOn: z.iso.date(),
  archived: z.boolean(),
}).superRefine((row, ctx) => {
  if (row.kind === "target" && (row.targetMinor === null || row.cushionMonths !== null)) {
    ctx.addIssue({ code: "custom", path: ["targetMinor"], message: "Цели нужна сумма." });
  }
  if (row.kind === "cushion" && (row.cushionMonths === null || row.targetMinor !== null)) {
    ctx.addIssue({ code: "custom", path: ["cushionMonths"], message: "Подушке нужно число месяцев." });
  }
});
export const goal = z.intersection(z.strictObject({ id: goalId }), goalBody);
export type Goal = { id: string } & z.output<typeof goalBody>;
