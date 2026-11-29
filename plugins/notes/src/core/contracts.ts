import { z } from "zod";
export const project = z.object({ id: z.string(), name: z.string() });
export type Project = z.infer<typeof project>;
const text = z.string().trim().min(1).max(4000);
export const note = z.object({
  id: z.string(),
  text,
  projectId: z.string().nullable(),
  done: z.boolean(),
});
export type Note = z.infer<typeof note>;
export const add = z.object({
  text,
  done: z.boolean().optional(),
  projectId: z.string().min(1).optional(),
});
export const list = z.object({
  done: z.boolean().optional(),
  personal: z.boolean().optional(),
  query: z.string().max(4000).optional(),
  projectId: z.string().optional(),
  offset: z.number().int().nonnegative().optional(),
});
export const update = z
  .object({
    id: z.string(),
    text: text.optional(),
    done: z.boolean().optional(),
    projectId: z.string().min(1).nullable().optional(),
  })
  .refine(
    (v) =>
      v.done !== undefined || v.text !== undefined || v.projectId !== undefined,
  );
export const countGroup = z.object({
  projectId: z.string().nullable(),
  done: z.boolean(),
  count: z.number().int().nonnegative(),
});
export type CountGroup = z.infer<typeof countGroup>;
export const batchSize = 50;
