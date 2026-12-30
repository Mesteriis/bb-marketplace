// @vitest-environment jsdom
// Окно одобрения отправки: от какого аккаунта, в какую тему и от чьего лица — целыми фразами, имя в именительном.
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { AgentSendApproval } from "../src/ui/agent-send-approval.tsx";

afterEach(cleanup);

test.each([
  ["en", ["Telegram account Work", "Telegram topic Bot topic · ID 17", "Sending as Fixture channel"]],
  ["ru", ["Аккаунт Telegram: Work", "Тема Telegram: Bot topic · ID 17", "Отправитель: Fixture channel"]],
] as const)("says who sends and where in whole phrases (%s)", (language, expected) => {
  const view = render(<TelegramLocaleProvider preference={language}><AgentSendApproval submit={vi.fn()} cancel={vi.fn()} payload={{
    text: "Fixture text", accountLabel: "Work", forumTopic: { id: 17, name: "Bot topic" },
    recipients: [{ id: "-100", name: "Fixture group", kind: "Group", sender: "Fixture channel" }],
  }} /></TelegramLocaleProvider>);
  const paragraphs = Array.from(view.container.querySelectorAll("p"), (node) => node.textContent);
  expect(expected.filter((line) => !paragraphs.includes(line))).toEqual([]);
});
