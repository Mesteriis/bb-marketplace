import { z } from "zod";
export const fileLimit = 4 * 1024 * 1024;
const data = z
  .string()
  .max(4 * Math.ceil(fileLimit / 3))
  .base64();
export const upload = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(255),
  mime: z.string().max(128),
  data,
});
export const attachment = upload
  .omit({ data: true })
  .extend({ size: z.number().int().nonnegative() });
export const link = z.object({ id: z.string(), text: z.string() });
export const details = z.object({
  files: attachment.array(),
  links: link.array(),
});
export const contents = attachment.extend({ data });
export const byId = z.object({ id: z.string() });
export const pair = byId.extend({ other: z.string() });
