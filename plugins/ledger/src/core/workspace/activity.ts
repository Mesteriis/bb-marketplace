import { z } from "zod";

export const activityRow = z.object({ id: z.string(), title: z.string(), detail: z.string(), at: z.string().nullable() });
export const monthCheck = z.object({
  id: z.enum(["time", "meetings", "expenses", "bank"]),
  title: z.string(), detail: z.string(), completed: z.boolean(),
  /** For «Учесть встречу»: meetings of the month without a task, shown for information. */
  unassigned: z.int().nonnegative().optional(),
});
