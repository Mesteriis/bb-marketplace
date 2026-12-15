import { z } from "zod";

const id = z.string().regex(/^-?[1-9]\d{0,15}$/).refine(value => Number.isSafeInteger(Number(value)));
const bytes = z.number().int().nonnegative();
const limits = z.object({
  cacheMb: z.number().int().min(1).max(2048),
  mediaMb: z.number().int().min(1).max(102400),
  paused: z.boolean(),
});
export const storageCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("configure"), id, enabled: z.boolean(), media: z.boolean() }).strict(),
  z.object({ action: z.literal("remove"), id, confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("clearCache") }).strict(),
  z.object({ action: z.literal("limits"), ...limits.shape }).strict(),
]);
export const storageSummary = limits.extend({
  cacheMessages: bytes, cacheBytes: bytes,
  archives: z.array(z.object({
    id, name: z.string(), enabled: z.boolean(), media: z.boolean(), messages: bytes, bytes,
    mediaBytes: bytes, mediaPending: bytes, mediaBlocked: bytes,
    state: z.enum(["partial", "checking", "complete", "waiting", "stopped", "blocked"]),
  })),
});
export type StorageCommand = z.infer<typeof storageCommand>;
export type StorageSummary = z.infer<typeof storageSummary>;
export type StorageActions = {
  status: () => Promise<StorageSummary>;
  change: (command: StorageCommand) => Promise<StorageSummary>;
};
