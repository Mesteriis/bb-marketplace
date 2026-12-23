import { beforeEach, expect, test, vi } from "vitest";
import { createTelegram } from "../src/adapters/bb/telegram.ts";
import type { connectTdJson, TdObject } from "../src/adapters/bb/tdjson.ts";

// Подмена общего правила «вид содержимого → право»: пока `broken`, любое действие, которое спрашивает его, получает отказ.
const rule = vi.hoisted(() => ({ broken: false }));
vi.mock("../src/adapters/bb/posting-rights.ts", async (original) => {
  const real = await original<typeof import("../src/adapters/bb/posting-rights.ts")>();
  return { allowsContent: (...args: Parameters<typeof real.allowsContent>) => !rule.broken && real.allowsContent(...args) };
});
beforeEach(() => { rule.broken = false; });

const group = -100177;
const all = { can_send_basic_messages: true, can_send_photos: true, can_send_documents: true, can_send_polls: true,
  can_send_voice_notes: true };

/** Супергруппа «Fixture group», в которой участнику можно только то, что перечислено в `rights`. */
function world(respond: (query: TdObject) => TdObject | undefined = () => undefined) {
  const rights: Record<string, boolean> = { ...all };
  const request = vi.fn(async (query: TdObject): Promise<TdObject> => {
    const own = respond(query);
    if (own) return own;
    if (query["@type"] === "getAuthorizationState") return { "@type": "authorizationStateReady" };
    if (query["@type"] === "getChat" && query.chat_id === group) return { "@type": "chat", id: group, title: "Fixture group",
      type: { "@type": "chatTypeSupergroup", supergroup_id: 177, is_channel: false }, permissions: { ...rights } };
    if (query["@type"] === "getSupergroup") return { "@type": "supergroup", id: 177, is_channel: false,
      status: { "@type": "chatMemberStatusMember" } };
    throw new Error(`Unexpected fixture query ${query["@type"]}`);
  });
  const open: typeof connectTdJson = () => ({ request, close: async () => {} });
  const session = createTelegram({ library: "fixture", directory: "fixture", key: "fixture", apiId: 1, apiHash: "fixture" },
    open, vi.fn(), vi.fn());
  const sent = (type: string) => request.mock.calls.filter(([query]) => query["@type"] === type);
  const ready = () => vi.waitFor(() => expect(session.status().state).toBe("ready"));
  return { session, request, rights, sent, ready };
}

test("an ordinary send asks the shared rule", async () => {
  const { session, sent, ready } = world((query) => query["@type"] === "sendMessage"
    ? { "@type": "message", id: 9, chat_id: group } : undefined);
  try {
    await ready();
    rule.broken = true;
    await expect(session.sendText(String(group), "Synthetic text")).resolves.toMatchObject({ state: "failed" });
    expect(sent("sendMessage")).toHaveLength(0);
  } finally { await session.close(); }
});
