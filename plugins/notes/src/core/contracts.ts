import { z } from "zod";
const text = z.string().trim().min(1).max(4000);
export const note = z.object({
  id: z.string(),
  text,
  projectId: z.string().nullable(),
  done: z.boolean(),
});
export type Note = z.infer<typeof note>;
export const add = z.object({ text, projectId: z.string().min(1).optional() });
export const list = z.object({
  query: z.string().max(4000).optional(),
  projectId: z.string().optional(),
  offset: z.number().int().nonnegative().optional(),
});
export const update = z
  .object({
    id: z.string(),
    text: text.optional(),
    done: z.boolean().optional(),
  })
  .refine((v) => v.done !== undefined || v.text !== undefined);
export const batchSize = 50;
