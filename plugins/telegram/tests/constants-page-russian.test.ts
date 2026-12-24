// Статусы главной страницы приходят константами: перевод делается в месте вывода, поэтому ключ нужен на каждую строку.
import { expect, test } from "vitest";
import { makeTelegramTranslator } from "../src/ui/i18n/index.tsx";

const statuses = [
  ...["game link", "managed bot link", "boost link", "bot link", "emoji pack", "sticker pack", "invitation", "story album", "story", "message", "destination"].map((kind) => `This Telegram ${kind} is unavailable.`),
  "This shared Telegram folder is unavailable.", "Could not load Telegram chats. Try refreshing.", "Could not load more chats. Try again.", "Could not load this conversation.",
  "Joining…", "Joined.", "Join request sent.", "Open Telegram to complete the join verification.", "Subscription paid. Telegram will add the channel to your chats.",
  "Telegram declined the join request.", "Telegram did not confirm membership. Check before trying again.",
  "Loading…", "Saving…", "Draft saved to Telegram.", "Could not reload the Telegram draft.", "Could not save the Telegram draft.", "Review newer Telegram draft", "Telegram draft cleared.",
  "The Telegram draft changed. Check it and try again.", "This Telegram draft cannot be replaced from BB.",
  "Checking whether the reply can move here…", "Open the original chat or topic to restore the stashed reply.", "This chat cannot send the stashed draft.", "This reply can only be restored in its original conversation.",
  "Choose a non-empty JPEG, PNG, or WebP photo up to 64 MiB. Use Attach document to send the original.", "Could not prepare this JPEG. Use Attach document to send the original.",
  "Could not prepare this photo.", "Select the original photo as the reply, or remove the drawing.", "A folder requires an available document attachment.",
  "Choose one file at a time, or use an album for supported attachments.", "This file type cannot be attached here.",
];

test("has a Russian text for every status of the main page", () => {
  const ru = makeTelegramTranslator("ru");
  expect(statuses.filter((status) => !/[а-яё]/i.test(ru(status)))).toEqual([]);
});
