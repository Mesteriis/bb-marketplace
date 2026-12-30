// @vitest-environment jsdom
// Фразы с именем или числом — целиком на обоих языках; имя стоит в именительном падеже.
import { cleanup, configure, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ChatSendAsSettings } from "../src/ui/chat-send-as.tsx";
import { ChatMembers } from "../src/ui/chat-members.tsx";
import { ChatEvents } from "../src/ui/chat-events.tsx";
import { ChatInvites } from "../src/ui/chat-invites.tsx";
import { ContactProfile } from "../src/ui/contact-profile.tsx";
import { CopyReference } from "../src/ui/copy-message-reference.tsx";
import { MessageChecklist } from "../src/ui/checklist.tsx";
import { Stories } from "../src/ui/stories.tsx";
import { ConversationSearch } from "../src/ui/conversation-search.tsx";
import { ChatWelcomeMessages } from "../src/ui/chat-welcome-messages.tsx";
import { ForumTopics } from "../src/ui/forum-topics.tsx";
import { TelegramPage } from "../src/ui/telegram-page.tsx";
import { MiniAppDialog, MiniAppSessionActions } from "../src/ui/mini-app.tsx";

configure({ asyncUtilTimeout: 8_000 });
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

type Language = "en" | "ru";
// `ui` names the controls on the way; the phrases under test are literals.
function show(language: Language, node: React.ReactNode) {
  const view = render(<TelegramLocaleProvider preference={language}>{node}</TelegramLocaleProvider>);
  return { view, ui: makeTelegramTranslator(language) };
}
/** The whole visible line, wherever the name inside it has an element of its own. */
const line = (text: string) => screen.findByText((_, element) => !!element && element.textContent === text
  && !Array.from(element.children).some((child) => child.textContent === text));
const open = (summary: HTMLElement) => {
  const details = summary.closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
};
const chat = { id: "-42", name: "Group fixture", initials: "G", color: "#246dbd", subtitle: "Group", messages: [] };

test.each([["en", "Current identity Fixture channel"], ["ru", "Отправитель сейчас: Fixture channel"]] as const)(
  "current posting identity (%s)", async (language, text) => {
  const { ui } = show(language, <ChatSendAsSettings id="-42" actions={{ save: vi.fn(),
    load: async () => ({ current: "a", choices: [{ key: "a", name: "Fixture channel", available: true }] }) }} />);
  open(screen.getByText(ui("Send as")));
  expect(await line(text)).toBeTruthy();
});

test.each([["en", "Administrator rights for Fixture member"], ["ru", "Права администратора: Fixture member"]] as const)(
  "administrator rights legend (%s)", async (language, text) => {
  const { view, ui } = show(language, <ChatMembers chatId="-42" saveAdministrator={vi.fn()} load={async () => ({ next: null,
    grantableAdministratorRights: ["can_delete_messages"], members: [{ id: "9", name: "Fixture member", role: "member" as const }] }) as never} />);
  open(view.container.querySelector("summary")!);
  fireEvent.click(await screen.findByRole("button", { name: ui("Make administrator") }));
  expect(await line(text)).toBeTruthy();
});

test.each([["en", "Approved by Fixture approver"], ["ru", "Кто одобрил: Fixture approver"]] as const)(
  "who approved a join request (%s)", async (language, text) => {
  const { ui } = show(language, <ChatEvents chatId="-42" load={async () => ({ next: null,
    events: [{ id: "2", date: 122, actor: "Fixture applicant", action: "Join request approved", approver: "Fixture approver" }] }) as never} />);
  open(screen.getByText(ui("Recent actions")));
  expect(await line(text)).toBeTruthy();
});

test.each([["en", "1 joined", "5 / 10 joined"], ["ru", "Вступили: 1", "Вступили: 5 / 10"]] as const)(
  "invite link use counts (%s)", async (language, one, limited) => {
  const link = { name: "", created: 0, expires: 0, pending: 0, approval: false, primary: false };
  const { view, ui } = show(language, <ChatInvites chatId="-42" actions={{ create: vi.fn(), revoke: vi.fn(), load: async () => ({ next: null,
    links: [{ ...link, link: "https://t.me/+one", uses: 1, limit: 0 }, { ...link, link: "https://t.me/+two", uses: 5, limit: 10 }] }) }} />);
  void ui;
  open(view.container.querySelector("summary")!);
  expect(await line(one)).toBeTruthy();
  expect(await line(limited)).toBeTruthy();
});

test.each([["en", "Location access revoked."], ["ru", "Доступ к геопозиции отозван."]] as const)(
  "revoked bot access (%s)", async (language, text) => {
  const { ui } = show(language, <ContactProfile id="54" revokeLocationAccess={async () => true}
    load={async () => ({ botCanAccessLocation: true, usernames: [], bio: null, birthdate: null })} />);
  fireEvent.click(screen.getByRole("button", { name: ui("Contact profile") }));
  fireEvent.click(await screen.findByRole("button", { name: ui("Revoke location access") }));
  expect(await line(text)).toBeTruthy();
});

test.each([["en", "Fixture reference copied"], ["ru", "Скопировано: Fixture reference"]] as const)(
  "copied reference (%s)", async (language, text) => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } });
  show(language, <CopyReference label="Fixture reference" value="x">#</CopyReference>);
  fireEvent.click(screen.getByText("#"));
  expect(await line(text)).toBeTruthy();
});

test.each([["en", "1 of 2 complete"], ["ru", "Выполнено: 1 из 2"]] as const)("checklist progress (%s)", async (language, text) => {
  show(language, <MessageChecklist chatId="-42" messageId="5" actionable={false} checklist={{ title: { text: "List" },
    tasks: [{ id: 1, label: { text: "First" }, done: true }, { id: 2, label: { text: "Second" }, done: false }] }} />);
  expect(await line(text)).toBeTruthy();
});

test.each([["en", "1 views · 2 forwards · 5 reactions"], ["ru", "1 просмотр · 2 пересылки · 5 реакций"],
])("story counts (%s)", async (language, text) => {
  const { view, ui } = show(language as Language, <Stories actions={{
    feed: async () => ({ groups: [{ id: "42", title: "Fixture author", stories: [{ id: 8, unread: true }] }], more: false }),
    view: async () => ({ kind: "photo" as const, caption: "", url: "/fixture", counts: { views: 1, forwards: 2, reactions: 5 } }),
    viewing: async () => true }} />);
  const dialog = view.container.querySelector("dialog")!;
  dialog.showModal = () => { dialog.open = true; };
  fireEvent.click(screen.getByRole("button", { name: ui("Stories") }));
  fireEvent.click(await screen.findByRole("button", { name: /^Fixture author/ }));
  fireEvent.load(await screen.findByRole("img", { name: ui("Telegram story photo") }));
  expect(await line(text)).toBeTruthy();
});

test.each([["en", "Load earlier messages", "Could not load earlier messages."], ["ru", "Загрузить предыдущие сообщения", "Не удалось загрузить предыдущие сообщения."],
  ["en", "Load newer messages", "Could not load newer messages."], ["ru", "Загрузить следующие сообщения", "Не удалось загрузить следующие сообщения."],
] as const)("failed context page (%s: %s)", async (language, button, text) => {
  show(language, <ConversationSearch chatId="42" initialMessage="5" close={vi.fn()}
    loadContext={async () => [{ id: "5", text: "Linked fixture", author: "Fixture", time: "" }]}
    loadContextPage={async () => { throw new Error("down"); }} />);
  await screen.findByText("Linked fixture");
  fireEvent.click(screen.getByRole("button", { name: button }));
  expect(await line(text)).toBeTruthy();
});

test.each([["en", "Selected sticker 🐱", "Selected GIF Fixture"], ["ru", "Выбран стикер: 🐱", "Выбран GIF: Fixture"]] as const)(
  "chosen welcome sticker and GIF (%s)", async (language, sticker, gif) => {
  const { view, ui } = show(language, <ChatWelcomeMessages chatId="-42" actions={{ load: async () => [], change: vi.fn(),
    stickers: { list: async () => [{ id: "1", title: "Pack" }], page: async () => ({ choices: [{ id: 7, label: "🐱" }], next: null }), artwork: vi.fn() } as never,
    upload: vi.fn(), listGifs: (async () => [{ id: 3, label: "Fixture" }]) as never }} />);
  open(view.container.querySelector("summary")!);
  fireEvent.click(screen.getByRole("button", { name: ui("Load welcome messages") }));
  fireEvent.click(await screen.findByRole("button", { name: ui("Add welcome sticker") }));
  fireEvent.click(await screen.findByRole("button", { name: ui("Use sticker {0}", ["🐱"]) }));
  expect(await line(sticker)).toBeTruthy();
  fireEvent.click(within(screen.getByRole("form", { name: ui("Add welcome sticker") })).getByRole("button", { name: ui("Cancel") }));
  fireEvent.click(await screen.findByRole("button", { name: ui("Add welcome GIF") }));
  fireEvent.click(await screen.findByRole("button", { name: ui("Use {0}", ["Fixture"]) }));
  expect(await line(gif)).toBeTruthy();
});

test.each([["en", "Sending as Fixture channel"], ["ru", "Отправитель: Fixture channel"]] as const)(
  "posting sender beside the composer (%s)", async (language, text) => {
  const { ui } = show(language, <TelegramPage live={{ chats: [chat], folders: [], list: "main", selectList: () => {}, refresh: () => {},
    loading: false, liveRevision: 0, error: "", findChats: async () => [], sendText: vi.fn(),
    loadHistory: async () => ({ before: null, messages: [] }),
    postingPermissions: async () => ({ text: true, photo: true, document: true, postingSender: "Fixture channel", postingSenderKey: "chat:-80" }) }} />);
  void ui;
  fireEvent.click(screen.getByRole("button", { name: /Group fixture/ }));
  expect(await line(text)).toBeTruthy();
});

test.each([["en", "Sending as Fixture channel"], ["ru", "Отправитель: Fixture channel"]] as const)(
  "posting sender in a forum topic (%s)", async (language, text) => {
  show(language, <ForumTopics chatId="-43" topics={[{ id: 17, name: "Topic", closed: false }]} loadPhoto={vi.fn()} saveDocument={vi.fn()} postingSender="Fixture channel" close={vi.fn()} initialTopic={{ id: 17, name: "Topic", closed: false, pinned: undefined }}
    loadForumTopics={async () => [{ id: 17, name: "Topic", closed: false }]}
    loadTopicHistory={async () => ({ before: null, messages: [] })} sendTopicText={vi.fn()} />);
  expect(await line(text)).toBeTruthy();
});

test.each([["en", "Allow @FixtureBot to change your Telegram emoji status after you close this Mini App?"],
  ["ru", "Бот @FixtureBot сможет менять ваш эмодзи-статус после закрытия мини-приложения. Разрешить?"]] as const)(
  "Mini App emoji status question (%s)", async (language, text) => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(navigator, "userActivation", { configurable: true, value: { isActive: true } });
  try {
    const { ui } = show(language, <MiniAppSessionActions.Provider value={{ close: async () => true, writeAccess: async () => "unavailable",
      previewEmojiAccess: async () => ({ kind: "review" as const, confirmation: "c", bot: "@FixtureBot" }), confirmEmojiAccess: async () => true }}>
      <MiniAppDialog target={{ label: "Fixture" }} launch={async () => ({ url: "https://fixture.example.com/app", session: "fixture" })} close={vi.fn()} />
    </MiniAppSessionActions.Provider>);
    fireEvent.click(screen.getByRole("button", { name: ui("Open Mini App") }));
    const frame = await screen.findByTitle<HTMLIFrameElement>(ui("Telegram Mini App content"));
    vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    fireEvent(window, new MessageEvent("message", { origin: "null", source: frame.contentWindow,
      data: JSON.stringify({ eventType: "web_app_request_emoji_status_access", eventData: null }) }));
    expect(await line(text)).toBeTruthy();
  } finally {
    Reflect.deleteProperty(navigator, "userActivation");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  }
});

test.each([["en", "Affected member Fixture participant", "Original sender Fixture author"],
  ["ru", "Участник: Fixture participant", "Исходный отправитель: Fixture author"]] as const)(
  "names the people in a recent action (%s)", async (language, member, author) => {
  const { ui } = show(language, <ChatEvents chatId="-42" load={async () => ({ next: null,
    events: [{ id: "1", date: 121, actor: "Fixture moderator", action: "Message deleted", member: "Fixture participant",
      deleted: { text: "Removed text", author: "Fixture author" } }] }) as never} />);
  open(screen.getByText(ui("Recent actions")));
  expect(await line(member)).toBeTruthy();
  expect(await line(author)).toBeTruthy();
});
