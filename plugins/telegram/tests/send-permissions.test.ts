import { beforeEach, expect, test, vi } from "vitest";
import { createTelegram } from "../src/adapters/bb/telegram.ts";
import type { connectTdJson, TdObject } from "../src/adapters/bb/tdjson.ts";

// Подмена общего правила «вид содержимого → право»: пока `broken`, любое действие, которое спрашивает его, получает отказ.
const rule = vi.hoisted(() => ({ broken: false }));
vi.mock("../src/core/posting-rights.ts", async (original) => {
  const real = await original<typeof import("../src/core/posting-rights.ts")>();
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
      type: { "@type": "chatTypeSupergroup", supergroup_id: 177, is_channel: false }, permissions: { "@type": "chatPermissions", ...rights } };
    if (query["@type"] === "getSupergroup") return { "@type": "supergroup", id: 177, is_channel: false,
      status: { "@type": "chatMemberStatusMember" } };
    throw new Error(`Unexpected fixture query ${query["@type"]}`);
  });
  let update!: (event: TdObject) => void;
  const open: typeof connectTdJson = (_, onUpdate) => {
    update = onUpdate;
    return { request, close: async () => {} };
  };
  const logOut = () => update({ "@type": "updateAuthorizationState", authorization_state: { "@type": "authorizationStateLoggingOut" } });
  const session = createTelegram({ library: "fixture", directory: "fixture", key: "fixture", apiId: 1, apiHash: "fixture" },
    open, vi.fn(), vi.fn());
  const sent = (type: string) => request.mock.calls.filter(([query]) => query["@type"] === type);
  const ready = () => vi.waitFor(() => expect(session.status().state).toBe("ready"));
  return { session, request, rights, sent, ready, logOut };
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

const source = 42, friend = 43, saved = 7;
const toGroup = { id: String(group), name: "Fixture group", kind: "Group" as const };
const toFriend = { id: String(friend), name: "Fixture friend", kind: "Direct message" as const };
const toSaved = { id: String(saved), name: "Saved Messages", kind: "Direct message" as const };

/** Пересылка сообщения 12 из чата 42; вид исходного сообщения — `content.kind`. */
function forwarding() {
  const content = { kind: "messageText" };
  const fixture = world((query) => {
    switch (query["@type"]) {
      case "getChat": return query.chat_id === group ? undefined : { "@type": "chat", id: query.chat_id,
        title: query.chat_id === friend ? "Fixture friend" : query.chat_id === saved ? "Me" : "Fixture source",
        type: { "@type": "chatTypePrivate", user_id: query.chat_id } };
      case "getOption": return { "@type": "optionValueString", value: "1.8.0" };
      case "getMe": return { "@type": "user", id: saved };
      case "getMessage": return { "@type": "message", id: 12, chat_id: source, content: { "@type": content.kind } };
      case "getMessageProperties": return { "@type": "messageProperties", can_be_forwarded: true };
      case "forwardMessages": return { "@type": "messages", messages: [{ "@type": "message", id: 25, chat_id: query.chat_id }] };
      case "sendMessage": return { "@type": "message", id: 26, chat_id: query.chat_id, is_outgoing: true, date: 1700000000,
        content: { "@type": "messageText", text: { "@type": "formattedText", text: "Synthetic", entities: [] } } };
      default: return undefined;
    }
  });
  return { ...fixture, content };
}

test.each([
  ["messagePhoto", "can_send_photos"], ["messageDocument", "can_send_documents"],
  ["messagePoll", "can_send_polls"], ["messageVoiceNote", "can_send_voice_notes"],
])("forwarding %s into a group follows its %s right, though text is allowed", async (kind, right) => {
  const { session, rights, content, sent, ready } = forwarding();
  content.kind = kind;
  rights[right] = false;
  try {
    await ready();
    await expect(session.forwardMessage(String(source), "12", toGroup)).resolves.toBe("refused");
    await expect(session.forwardSelectedMessages(String(source), ["12"], toGroup)).resolves.toBe("refused");
    expect(sent("forwardMessages")).toHaveLength(0);
    rights[right] = true;
    await expect(session.forwardMessage(String(source), "12", toGroup)).resolves.toBe("sent");
    expect(sent("forwardMessages")).toHaveLength(1);
  } finally { await session.close(); }
});

test("a forward the destination forbids does not send its comment either", async () => {
  const { session, rights, content, sent, ready } = forwarding();
  content.kind = "messagePhoto";
  rights.can_send_photos = false;
  try {
    await ready();
    await expect(session.forwardMessage(String(source), "12", toGroup, undefined, undefined, undefined, "Synthetic comment"))
      .resolves.toBe("refused");
    expect(sent("sendMessage")).toHaveLength(0);
    expect(sent("forwardMessages")).toHaveLength(0);
  } finally { await session.close(); }
});

test("a right lost while the comment was being sent refuses the forward", async () => {
  const fixture = forwarding();
  const { session, rights, content, sent, ready, request } = fixture;
  content.kind = "messagePhoto";
  const respond = request.getMockImplementation()!;
  request.mockImplementation(async (query) => {
    const result = await respond(query);
    if (query["@type"] === "sendMessage") rights.can_send_photos = false;
    return result;
  });
  try {
    await ready();
    await expect(session.forwardMessage(String(source), "12", toGroup, undefined, undefined, undefined, "Synthetic comment"))
      .resolves.toBe("forwardRefusedAfterComment");
    expect(sent("forwardMessages")).toHaveLength(0);
  } finally { await session.close(); }
});

test.each([["a private chat", toFriend], ["Saved Messages", toSaved]])("an existing poll is forwarded to %s", async (_, target) => {
  const { session, content, sent, ready } = forwarding();
  content.kind = "messagePoll";
  try {
    await ready();
    await expect(session.forwardMessage(String(source), "12", target)).resolves.toBe("sent");
    expect(sent("forwardMessages")).toHaveLength(1);
  } finally { await session.close(); }
});

test("a new poll is still refused in a private chat", async () => {
  const { session, sent, ready } = forwarding();
  try {
    await ready();
    await expect(session.sendPoll(String(friend), { question: "Synthetic question", options: ["Yes", "No"], multiple: false }))
      .resolves.toMatchObject({ state: "failed" });
    expect(sent("sendMessage")).toHaveLength(0);
    await session.sendPoll(String(group), { question: "Synthetic question", options: ["Yes", "No"], multiple: false });
    expect(sent("sendMessage")).toHaveLength(1);
  } finally { await session.close(); }
});

test("an existing message of an unknown kind is not forwarded", async () => {
  const { session, content, sent, ready } = forwarding();
  content.kind = undefined as unknown as string;
  try {
    await ready();
    await expect(session.forwardMessage(String(source), "12", toFriend)).resolves.toBe("refused");
    expect(sent("forwardMessages")).toHaveLength(0);
  } finally { await session.close(); }
});

test("an existing photo is checked as usual in a private chat", async () => {
  const { session, content, sent, ready, request } = forwarding();
  content.kind = "messagePhoto";
  const respond = request.getMockImplementation()!;
  request.mockImplementation(async (query) => query["@type"] === "getChat" && query.chat_id === friend
    ? { "@type": "chat", id: friend, title: "Fixture friend", type: { "@type": "chatTypePrivate", user_id: friend } }
    : respond(query));
  try {
    await ready();
    rule.broken = true;
    await expect(session.forwardMessage(String(source), "12", toFriend)).resolves.toBe("refused");
    expect(sent("forwardMessages")).toHaveLength(0);
    rule.broken = false;
    await expect(session.forwardMessage(String(source), "12", toFriend)).resolves.toBe("sent");
  } finally { await session.close(); }
});

test("forwarding asks the shared rule", async () => {
  const { session, sent, ready } = forwarding();
  try {
    await ready();
    rule.broken = true;
    await expect(session.forwardMessage(String(source), "12", toGroup)).resolves.toBe("refused");
    expect(sent("forwardMessages")).toHaveLength(0);
  } finally { await session.close(); }
});

const bot = 42;
const botLink = "tg://resolve?domain=FixtureBot&start=Fixture_42";

function linkedBot() {
  const chat = { "@type": "chat", id: bot, title: "Fixture Bot", type: { "@type": "chatTypePrivate", user_id: bot } };
  return world((query) => {
    switch (query["@type"]) {
      case "searchPublicChat": return chat;
      case "getChat": return chat;
      case "getUser": return { "@type": "user", id: bot, type: { "@type": "userTypeBot" },
        usernames: { "@type": "usernames", active_usernames: ["FixtureBot"] } };
      case "sendBotStartMessage": return { "@type": "message", chat_id: bot, id: 9 };
      default: return undefined;
    }
  });
}

// Боту всегда пишут в личный чат, где текст разрешён: отказ здесь достижим только поломкой общего правила.
test("starting a linked bot is refused by the shared rule without a start request", async () => {
  const { session, sent, ready } = linkedBot();
  try {
    await ready();
    rule.broken = true;
    await expect(session.startLinkedBot(botLink, String(bot), "Fixture Bot")).resolves.toBe("failed");
    expect(sent("sendBotStartMessage")).toHaveLength(0);
    rule.broken = false;
    await expect(session.startLinkedBot(botLink, String(bot), "Fixture Bot")).resolves.toBe("sent");
    expect(sent("sendBotStartMessage")).toHaveLength(1);
  } finally { await session.close(); }
});

/** Неудавшееся сообщение 5 в группе. */
function failed(kind: string) {
  return world((query) => {
    switch (query["@type"]) {
      case "getMessage": return { "@type": "message", id: 5, chat_id: group, is_outgoing: true,
        sending_state: { "@type": "messageSendingStateFailed", can_retry: true }, content: { "@type": kind, text: { "@type": "formattedText", text: "Synthetic", entities: [] } } };
      case "getChatHistory": return { "@type": "messages", messages: [{ "@type": "message", id: 5, chat_id: group, is_outgoing: true,
        sending_state: { "@type": "messageSendingStateFailed", can_retry: true },
        content: { "@type": kind, text: { "@type": "formattedText", text: "Synthetic", entities: [] } } }] };
      case "resendMessages": return { "@type": "messages", messages: [{ "@type": "message", id: 5, chat_id: group }] };
      default: return undefined;
    }
  });
}

test.each([
  ["messageText", "can_send_basic_messages"], ["messagePhoto", "can_send_photos"], ["messagePoll", "can_send_polls"],
])("retrying a failed %s follows its %s right", async (kind, right) => {
  const { session, rights, sent, ready } = failed(kind);
  rights[right] = false;
  try {
    await ready();
    await expect(session.retryFailedMessage(String(group), "5")).resolves.toBe("failed");
    expect(sent("resendMessages")).toHaveLength(0);
    rights[right] = true;
    await expect(session.retryFailedMessage(String(group), "5")).resolves.toBe("sent");
    expect(sent("resendMessages")).toHaveLength(1);
  } finally { await session.close(); }
});

test("retrying asks the shared rule", async () => {
  const { session, sent, ready } = failed("messageText");
  try {
    await ready();
    rule.broken = true;
    await expect(session.retryFailedMessage(String(group), "5")).resolves.toBe("failed");
    expect(sent("resendMessages")).toHaveLength(0);
  } finally { await session.close(); }
});

/** Отложенное фото 22 в группе. */
function scheduled() {
  const at = Math.floor(Date.now() / 1000) + 3600;
  const current = () => ({ "@type": "message", id: 22, chat_id: group, is_outgoing: true,
    scheduling_state: { "@type": "messageSchedulingStateSendAtDate", send_date: at },
    content: { "@type": "messagePhoto", photo: { "@type": "photo", sizes: [] },
      caption: { "@type": "formattedText", text: "Synthetic caption", entities: [] } } });
  const fixture = world((query) => {
    switch (query["@type"]) {
      case "getMessage": return current();
      case "getChatScheduledMessages": return { "@type": "messages", messages: [current()] };
      case "getMessageProperties": return { "@type": "messageProperties", can_edit_scheduling_state: true };
      case "editMessageSchedulingState": return { "@type": "ok" };
      default: return undefined;
    }
  });
  return { ...fixture, at };
}

test.each([["sent now", null], ["rescheduled", 7200]])("a scheduled photo is not %s without the photo right", async (_, delay) => {
  const { session, rights, sent, ready, at } = scheduled();
  const next = delay === null ? null : at + delay;
  try {
    await ready();
    const [reviewed] = await session.scheduledMessages(String(group));
    rights.can_send_photos = false;
    await expect(session.changeScheduledMessage(String(group), reviewed!, next)).resolves.toBe("unavailable");
    expect(sent("editMessageSchedulingState")).toHaveLength(0);
    rights.can_send_photos = true;
    await expect(session.changeScheduledMessage(String(group), reviewed!, next)).resolves.toBe("updated");
    expect(sent("editMessageSchedulingState")).toHaveLength(1);
  } finally { await session.close(); }
});

test("changing a scheduled message asks the shared rule", async () => {
  const { session, sent, ready } = scheduled();
  try {
    await ready();
    const [reviewed] = await session.scheduledMessages(String(group));
    rule.broken = true;
    await expect(session.changeScheduledMessage(String(group), reviewed!, null)).resolves.toBe("unavailable");
    expect(sent("editMessageSchedulingState")).toHaveLength(0);
  } finally { await session.close(); }
});

/** Быстрый ответ «hours» из одного сообщения вида `kind` в личный чат. */
function quickReply(kind: string) {
  return world((query) => {
    switch (query["@type"]) {
      case "getChat": return { "@type": "chat", id: friend, title: "Fixture friend", type: { "@type": "chatTypePrivate", user_id: friend } };
      case "getMe": return { "@type": "user", id: saved };
      case "getUser": return { "@type": "user", id: friend, type: { "@type": "userTypeRegular" } };
      case "loadQuickReplyShortcuts": case "loadQuickReplyShortcutMessages": return { "@type": "ok" };
      case "getCurrentState": return { "@type": "updates", updates: [
        { "@type": "updateQuickReplyShortcuts", shortcut_ids: [2] },
        { "@type": "updateQuickReplyShortcut", shortcut: { "@type": "quickReplyShortcut", id: 2, name: "hours", message_count: 1 } },
        { "@type": "updateQuickReplyShortcutMessages", shortcut_id: 2,
          messages: [{ "@type": "quickReplyMessage", id: 1, content: { "@type": kind } }] },
      ] };
      case "sendQuickReplyShortcutMessages": return { "@type": "messages", messages: [{ "@type": "message", id: 9, chat_id: friend }] };
      default: return undefined;
    }
  });
}

test("a quick reply with a poll is sent to a private chat", async () => {
  const { session, sent, ready } = quickReply("messagePoll");
  try {
    await ready();
    await expect(session.sendQuickReply(String(friend), 2, "hours", 1)).resolves.toBe("submitted");
    expect(sent("sendQuickReplyShortcutMessages")).toHaveLength(1);
  } finally { await session.close(); }
});

// Быстрые ответы идут только в личный чат с обычным человеком, где всё разрешено: отказ достижим только поломкой общего правила.
test("a quick reply is refused by the shared rule without a send request", async () => {
  const { session, sent, ready } = quickReply("messagePhoto");
  try {
    await ready();
    rule.broken = true;
    await expect(session.sendQuickReply(String(friend), 2, "hours", 1)).resolves.toBe("unavailable");
    expect(sent("sendQuickReplyShortcutMessages")).toHaveLength(0);
    rule.broken = false;
    await expect(session.sendQuickReply(String(friend), 2, "hours", 1)).resolves.toBe("submitted");
  } finally { await session.close(); }
});

test("a failed message tells the page which kind a retry would send", async () => {
  const { session, ready } = failed("messageText");
  try {
    await ready();
    expect((await session.history(String(group))).messages).toMatchObject([
      { id: "5", failedDelivery: { retryAt: 0, contentType: "messageText" } },
    ]);
  } finally { await session.close(); }
});

test.each([["messagePhoto", "refused", 0], ["messagePoll", "sent", 1]] as const)(
  "a forward of a text and a %s into a group without the photo right is %s", async (kind, result, requests) => {
    const { session, rights, sent, ready, request } = forwarding();
    const respond = request.getMockImplementation()!;
    request.mockImplementation(async (query) => {
      if (query["@type"] === "getMessage") return { "@type": "message", id: query.message_id, chat_id: source,
        content: { "@type": query.message_id === 12 ? "messageText" : kind } };
      if (query["@type"] === "forwardMessages") return { "@type": "messages",
        messages: (query.message_ids as number[]).map((id) => ({ "@type": "message", id: id + 100, chat_id: query.chat_id })) };
      return respond(query);
    });
    rights.can_send_photos = false;
    try {
      await ready();
      await expect(session.forwardSelectedMessages(String(source), ["12", "13"], toGroup)).resolves.toBe(result);
      expect(sent("forwardMessages")).toHaveLength(requests);
    } finally { await session.close(); }
  });

test("a scheduled message is not changed when the session ends while its rights are read", async () => {
  const { session, sent, ready, logOut, request, at } = scheduled();
  try {
    await ready();
    const [reviewed] = await session.scheduledMessages(String(group));
    const respond = request.getMockImplementation()!;
    request.mockImplementation(async (query) => {
      const result = await respond(query);
      if (query["@type"] === "getSupergroup") logOut();
      return result;
    });
    await expect(session.changeScheduledMessage(String(group), reviewed!, at + 7200)).resolves.toBe("unavailable");
    expect(sent("editMessageSchedulingState")).toHaveLength(0);
  } finally { await session.close(); }
});

const channel = -100500, inbox = -100188;

/** Входящие своего канала: чат -100188 принадлежит каналу -100500, `canManage` — право отвечать в них. */
function ownInbox(canManage: boolean, respond: (query: TdObject) => TdObject | undefined) {
  return world((query) => {
    const own = respond(query);
    if (own) return own;
    switch (query["@type"]) {
      case "getChat": return query.chat_id === inbox ? { "@type": "chat", id: inbox, title: "Fixture inbox",
        type: { "@type": "chatTypeSupergroup", supergroup_id: 188, is_channel: false }, permissions: { "@type": "chatPermissions" } }
        : query.chat_id === channel ? { "@type": "chat", id: channel, title: "Fixture channel",
          type: { "@type": "chatTypeSupergroup", supergroup_id: 500, is_channel: true } } : undefined;
      case "getSupergroup": return query.supergroup_id === 188 ? { "@type": "supergroup", id: 188, is_channel: false,
        is_direct_messages_group: true, is_administered_direct_messages_group: true, paid_message_star_count: 0,
        status: { "@type": "chatMemberStatusMember" } }
        : { "@type": "supergroup", id: 500, is_channel: true,
          status: { "@type": "chatMemberStatusAdministrator", rights: { "@type": "chatAdministratorRights", can_manage_direct_messages: canManage } } };
      case "getSupergroupFullInfo": return { "@type": "supergroupFullInfo", direct_messages_chat_id: query.supergroup_id === 188 ? channel : inbox };
      default: return undefined;
    }
  });
}

const inboxReply = { "@type": "message", id: 5, chat_id: inbox, is_outgoing: true,
  sending_state: { "@type": "messageSendingStateFailed", can_retry: true }, content: { "@type": "messageText" } };

test.each([[true, "sent", 1], [false, "failed", 0]] as const)(
  "a failed reply in the own channel's inbox, managing it %s, retries as %s", async (canManage, result, requests) => {
    const { session, sent, ready } = ownInbox(canManage, (query) => query["@type"] === "getMessage" ? inboxReply
      : query["@type"] === "resendMessages" ? { "@type": "messages", messages: [{ "@type": "message", id: 5, chat_id: inbox }] } : undefined);
    try {
      await ready();
      await expect(session.retryFailedMessage(String(inbox), "5")).resolves.toBe(result);
      expect(sent("resendMessages")).toHaveLength(requests);
    } finally { await session.close(); }
  });

test.each([[true, "sent", 1], [false, "refused", 0]] as const)(
  "a forward into the own channel's inbox, managing it %s, is %s", async (canManage, result, requests) => {
    const { session, sent, ready } = ownInbox(canManage, (query) => {
      switch (query["@type"]) {
        case "getChat": return query.chat_id === source ? { "@type": "chat", id: source } : undefined;
        case "getMessage": return { "@type": "message", id: 12, chat_id: source, content: { "@type": "messageText" } };
        case "getMessageProperties": return { "@type": "messageProperties", can_be_forwarded: true };
        case "forwardMessages": return { "@type": "messages", messages: [{ "@type": "message", id: 25, chat_id: inbox }] };
        default: return undefined;
      }
    });
    try {
      await ready();
      await expect(session.forwardMessage(String(source), "12", { id: String(inbox), name: "Fixture inbox", kind: "Group" }))
        .resolves.toBe(result);
      expect(sent("forwardMessages")).toHaveLength(requests);
    } finally { await session.close(); }
  });

test.each([[true, "updated", 1], [false, "unavailable", 0]] as const)(
  "a scheduled message in the own channel's inbox, managing it %s, changes as %s", async (canManage, result, requests) => {
    const at = Math.floor(Date.now() / 1000) + 3600;
    const current = { "@type": "message", id: 22, chat_id: inbox, is_outgoing: true,
      scheduling_state: { "@type": "messageSchedulingStateSendAtDate", send_date: at },
      content: { "@type": "messageText", text: { "@type": "formattedText", text: "Synthetic", entities: [] } } };
    const { session, sent, ready } = ownInbox(canManage, (query) => {
      switch (query["@type"]) {
        case "getMessage": return current;
        case "getChatScheduledMessages": return { "@type": "messages", messages: [current] };
        case "getMessageProperties": return { "@type": "messageProperties", can_edit_scheduling_state: true };
        case "editMessageSchedulingState": return { "@type": "ok" };
        default: return undefined;
      }
    });
    try {
      await ready();
      const [reviewed] = await session.scheduledMessages(String(inbox));
      await expect(session.changeScheduledMessage(String(inbox), reviewed!, null)).resolves.toBe(result);
      expect(sent("editMessageSchedulingState")).toHaveLength(requests);
    } finally { await session.close(); }
  });
