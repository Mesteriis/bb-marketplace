// @vitest-environment jsdom
// Вложения: вид вложения не подставляется словом — на каждый вид своя фраза.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test } from "vitest";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { MediaSendControls } from "../src/ui/media-send-controls.tsx";

afterEach(cleanup);
const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);

test.each([
  [undefined, "Исходное качество видео"],
  ["Original quality for unedited videos", "Исходное качество для неизменённых видео"],
])("names the original quality switch in Russian", (label, expected) => {
  russian(<MediaSendControls kind="video" options={{} as never} hasCaption={false} allowOriginalVideo {...(label && { originalVideoLabel: label })} disabled={false} change={() => {}} />);
  expect(screen.getByRole("checkbox", { name: expected })).toBeTruthy();
});

test("has a whole Russian phrase for every attachment label", () => {
  const ru = makeTelegramTranslator("ru");
  const keys = ["Document", "Video", "Audio", "Voice note", "Video note", "Document file", "Video file", "Audio file", "GIF file", "Voice note file", "Video note file",
    "This file or caption is invalid for document.", "This file or caption is invalid for video.", "This file or caption is invalid for audio.", "This file or caption is invalid for gif.",
    "This file or caption is invalid for voice note.", "This file or caption is invalid for video note.", "Remove photo", "Remove video", "Remove document",
    "Left edge", "Top edge", "Right edge", "Bottom edge", "album video {0}", "block {0}", "Could not read a Motion Photo.", "Choose a JPEG, PNG, WebP or HEIC image.", "Choose an MP4 or MOV clip."];
  expect(keys.filter((key) => ru(key) === key)).toEqual([]);
  expect([ru("Remove photo"), ru("Remove video"), ru("Remove document")]).toEqual(["Удалить фото", "Удалить видео", "Удалить документ"]);
  expect([ru("{0} for {1}", ["Изменить видео", "блок 1"]), ru("Reset video edits for {0}", ["блок 1"])]).toEqual(["Изменить видео: блок 1", "Сбросить правки видео: блок 1"]);
});
