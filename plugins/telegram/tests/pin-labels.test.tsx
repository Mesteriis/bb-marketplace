// @vitest-environment jsdom
// Подписи кнопок закрепления для экранного чтения собираются на языке интерфейса.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { SavedSources } from "../src/ui/saved-sources.tsx";
import { ProfileStories } from "../src/ui/stories.tsx";

afterEach(cleanup);

test.each([[false, "Закрепить Fixture source"], [true, "Открепить Fixture source"]])(
  "names the pin button of a saved source (pinned: %s)", async (pinned, name) => {
    render(<TelegramLocaleProvider preference="ru"><SavedSources chatId="42" close={() => {}} media={{}} actions={{
      list: async () => ({ sources: [{ id: "-97", title: "Fixture source", pinned }], next: null }),
      history: async () => ({ messages: [], before: null }), setPinned: vi.fn(async () => "updated" as const),
    }} /></TelegramLocaleProvider>);
    expect(await screen.findByRole("button", { name })).toBeTruthy();
  });

test.each([[false, [], /^История от .+: Закрепить$/], [true, [12], /^История от .+: Открепить$/]])(
  "names the pin button of a profile story (pinned: %s)", async (pinned, pinnedOrder, name) => {
    render(<TelegramLocaleProvider preference="ru"><ProfileStories id="42" actions={{
      profile: async () => ({ stories: [{ id: 12, pinned, date: 1700000012 }], before: null, pinnedOrder }),
      view: async () => ({ kind: "photo" as const, caption: "", url: "/fixture" }), viewing: async () => true,
      profileEditable: async () => true, feed: async () => ({ groups: [], more: false }), setProfileOrder: async () => "saved" as const,
    }} /></TelegramLocaleProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Показать профильные истории" }));
    expect(await screen.findByRole("button", { name })).toBeTruthy();
  });
