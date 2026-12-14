import { z } from "zod";

export const chatUpdate = z.object({
  connectionId: z.string(),
  ids: z.array(z.string().regex(/^-?[1-9]\d{0,15}$/)).max(128).optional(),
});

export const initialUpdates = { revision: 0, all: 0, chats: new Map<string, number>() };

export function applyUpdates(previous: typeof initialUpdates, ids?: string[]) {
  const revision = previous.revision + 1;
  const chats = new Map(previous.chats);
  for (const id of ids ?? []) chats.set(id, revision);
  if (!ids || chats.size > 512) return { revision, all: revision, chats: new Map<string, number>() };
  return { revision, all: previous.all, chats };
}
