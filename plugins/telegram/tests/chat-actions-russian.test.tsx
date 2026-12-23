// @vitest-environment jsdom
// Подтверждения и итоги действий сведений о чате целиком, как они выходят на экран вместе с именем.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ChatInfoPanel } from "../src/ui/chat-info.tsx";
import { ChatLeave } from "../src/ui/chat-leave.tsx";
import { ChatReport } from "../src/ui/chat-report.tsx";
import { ContactProfile } from "../src/ui/contact-profile.tsx";

afterEach(cleanup);

const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);
const paragraphs = (label: string) => Array.from(screen.getByRole("group", { name: label }).querySelectorAll("p"), (p) => p.textContent);

test.each([
  { kind: "group" as const, name: "Дача", leave: "Выйти из группы", question: "Выйти из группы Дача?", leaving: "Подтверждение выхода: группа",
    remove: "Удалить группу", deleting: "Подтверждение удаления: группа" },
  { kind: "channel" as const, name: "Новости", leave: "Выйти из канала", question: "Выйти из канала Новости?", leaving: "Подтверждение выхода: канал",
    remove: "Удалить канал", deleting: "Подтверждение удаления: канал" },
])("asks in Russian before leaving or deleting a $kind", async ({ kind, name, leave, question, leaving, remove, deleting }) => {
  russian(<ChatLeave id="-42" name={name} kind={kind} onLeft={() => {}}
    actions={{ load: async () => ({ owner: false, basic: false, canDelete: true }), leave: vi.fn(), deleteOwned: vi.fn() }} />);
  fireEvent.click(await screen.findByRole("button", { name: leave }));
  expect(paragraphs(leaving)).toEqual([question]);
  fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
  fireEvent.click(screen.getByRole("button", { name: remove }));
  expect(paragraphs(deleting)).toEqual([`Удалить ${name} и все сообщения у всех участников?`]);
});

test("reports a chat and selected messages in Russian", async () => {
  const report = vi.fn(async () => ({ state: "sent" as const }));
  russian(<ChatReport id="-42" name="Дача" actions={{ available: async () => true, report }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Пожаловаться на чат" }));
  expect(screen.getByRole("form").querySelector("p")?.textContent).toBe("Пожаловаться на Дача модераторам Telegram");
  fireEvent.submit(screen.getByRole("form"));
  expect((await screen.findByRole("status")).textContent).toBe("Жалоба отправлена в Telegram.");
  cleanup();
  russian(<ChatReport id="-42" name="Дача" messageIds={["1", "2"]} actions={{ report: async () => ({ state: "unavailable" }) }} />);
  expect(screen.getByRole("form").querySelector("p")?.textContent).toBe("Пожаловаться на 2 выбранных сообщения в Дача модераторам Telegram");
  fireEvent.submit(screen.getByRole("form"));
  expect((await screen.findByRole("status")).textContent).toBe("Telegram не принял жалобу на эти сообщения.");
});

test("asks before converting a group and names the boost result in Russian", async () => {
  const now = Math.floor(Date.now() / 1000);
  const load = async () => ({ title: "Дача", description: "", editable: false, canUpgrade: true as const,
    boosts: { level: 1, count: 1, next: 2, applied: 0, storiesPerDay: 1, features: [] } });
  russian(<ChatInfoPanel chatId="-42" startExpanded actions={{ load, save: vi.fn(), upgradeGroup: vi.fn(),
    boosts: { list: async () => [{ slot: 1, source: "-43", sourceName: "Кино", expiresAt: now + 3600, cooldownUntil: 0 }],
      apply: async () => "applied" as const } }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Сделать супергруппой" }));
  expect(paragraphs("Подтверждение преобразования группы"))
    .toEqual(["Преобразовать Дача в супергруппу? Telegram навсегда отключит исходную группу."]);
  fireEvent.click(screen.getByRole("button", { name: "Распределить голоса" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /^Переносится из: Кино · Истекает/ }));
  expect(screen.getByText(/супергрупп|Голоса, которые/, { selector: "fieldset p" }).textContent)
    .toBe("Отдать 1 голос чату Дача? Голоса, которые перейдут из других чатов: 1.");
  fireEvent.click(screen.getByRole("button", { name: "Отдать выбранные голоса" }));
  expect(await screen.findByText("Голоса отданы.")).toBeTruthy();
});

test("names a revoked bot permission in Russian", async () => {
  russian(<ContactProfile id="54" startExpanded revokeLocationAccess={async () => true} revokeEmojiAccess={async () => false}
    load={async () => ({ botCanManageEmojiStatus: true, botCanAccessLocation: true, usernames: ["fixture_bot"], bio: null, birthdate: null })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Запретить менять эмодзи-статус" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Не удалось отозвать: доступ к эмодзи-статусу.");
  fireEvent.click(screen.getByRole("button", { name: "Запретить доступ к геопозиции" }));
  expect((await screen.findByText(/отозван\.$/)).textContent).toBe("Доступ к геопозиции отозван.");
});
