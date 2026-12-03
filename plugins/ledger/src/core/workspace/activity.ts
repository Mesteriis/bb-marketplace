import { z } from "zod";

export const activityRow = z.object({ id: z.string(), title: z.string(), detail: z.string(), at: z.string().nullable() });
export const monthCheck = z.object({
  id: z.enum(["time", "meetings", "expenses", "bank"]),
  title: z.string(), detail: z.string(), completed: z.boolean(),
});
