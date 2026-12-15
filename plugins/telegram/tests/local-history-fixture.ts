import Database from "better-sqlite3";
import { expect, vi } from "vitest";
import { createTelegram } from "../src/adapters/bb/telegram.ts";
import { createLocalStore, localMigrations } from "../src/adapters/bb/local-store.ts";
import type { TdObject } from "../src/adapters/bb/tdjson.ts";

const key = Buffer.alloc(32, 7).toString("base64");
export function fixtureMessage(id: number, extra: Record<string, unknown> = {}) {
  return { "@type": "message", chat_id: 42, id, date: 1700000000, can_be_saved: true, is_outgoing: false,
    content: { "@type": "messageText", text: { "@type": "formattedText", text: "Fixture " + id, entities: [] } }, ...extra };
}
export async function harness() {
  const db = new Database(":memory:");
  for (const sql of localMigrations) db.exec(sql);
  const localStore = createLocalStore(db, key);
  const data = {
    account: 17, protected: false, messages: [fixtureMessage(8), fixtureMessage(7)],
    respond: undefined as ((q: TdObject, signal?: AbortSignal) => Promise<TdObject> | TdObject | undefined) | undefined,
  };
  let update!: (event: TdObject) => void;
  const calls: string[] = [];
  async function connect() {
    const session = createTelegram({ library: "fixture", directory: "fixture", apiId: 1, apiHash: "fixture", key, localStore },
      (_, onUpdate) => {
        update = onUpdate;
        return { close: async () => {}, request: async (q, _timeout, signal) => {
          calls.push(q["@type"]);
          const override = data.respond?.(q, signal);
          if (override) return override;
          switch (q["@type"]) {
            case "getAuthorizationState": return { "@type": "authorizationStateReady" };
            case "getMe": return { "@type": "user", id: data.account };
            case "getChat": return { "@type": "chat", id: q.chat_id, title: "Test", type: { "@type": "chatTypePrivate", user_id: 42 },
              has_protected_content: data.protected, last_message: data.messages[0], unread_count: 0, last_read_inbox_message_id: 100 };
            case "getChats": return { "@type": "chats", chat_ids: [42] };
            case "loadChats": return { "@type": "ok" };
            case "getChatHistory": return { "@type": "messages", messages: data.messages.filter(m =>
              !q.from_message_id || m.id <= Number(q.from_message_id)).slice(0,Number(q.limit)) };
            case "getMessage": return data.messages.find(m => m.id === q.message_id) ?? { "@type": "error" };
            case "getMessages": return { "@type": "messages", messages: (q.message_ids as number[]).map(id => data.messages.find(m => m.id === id) ?? null) };
            default: throw new Error("Unexpected request " + q["@type"]);
          }
        } };
      });
    await vi.waitFor(() => expect(session.status().state).toBe("ready"));
    return session;
  }
  return { db, session: await connect(), connect, local: localStore.account("17"), data, calls, update: (e: TdObject) => update(e) };
}
