// @vitest-environment jsdom
// Все пункты меню вложений названы на языке интерфейса.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { MediaComposer } from "../src/ui/media-composer.tsx";

afterEach(cleanup);

test("names every attachment entry in Russian", () => {
  const send = vi.fn(async () => "sent" as const);
  const view = render(<TelegramLocaleProvider preference="ru"><MediaComposer photos audio albumVideo albumDocuments basicMedia checklistAllowed voice videoNote otherMedia actions={{
    choices: async () => [], sendChoice: send, sendVoice: send, sendVideoNote: send, sendAlbum: send, sendMixedAlbum: send, sendMediaFile: send, sendLivePhoto: send,
    sendRichMessage: send, richMessageLimits: async () => ({ text: 100, blocks: 16, columns: 3, media: 2 }), sendChecklist: send,
    checklistAvailability: async () => ({ enabled: true }) as never, sendContactCard: send, sendLocation: send,
  } as never} /></TelegramLocaleProvider>);
  const trigger = screen.queryByRole("button", { name: "Вложения и действия" });
  if (trigger?.getAttribute("aria-expanded") === "false") fireEvent.click(trigger);
  const advanced = view.container.querySelector("details");
  if (advanced) advanced.open = true;
  const names = Array.from(view.container.querySelectorAll("button.mtg-action"), (button) => button.textContent!.trim());
  expect(names).toEqual(expect.arrayContaining(["Видеосообщение", "Голосовое сообщение", "Стикеры", "GIF", "Аудиофайл", "GIF-файл", "Медиаальбом",
    "Live-фотография", "Аудиоальбом", "Альбом документов", "Сообщение с оформлением", "Список задач", "Карточка контакта", "Геопозиция"]));
  expect(names.filter((name) => /^[A-Za-z][A-Za-z ]+$/.test(name) && name !== "GIF")).toEqual([]);
});
