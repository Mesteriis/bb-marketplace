// Разбор адреса сообщения: ровно три сегмента, всё остальное — как корень страницы.
import { expect, test } from "vitest";
import { parseMessageAddress } from "../src/core/message-address.ts";

const uuid = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

test.each([
  ["primary/1001/5", { accountId: "primary", chatId: "1001", messageId: "5" }],
  ["primary/-1001234567890/1048576", { accountId: "primary", chatId: "-1001234567890", messageId: "1048576" }],
  [`${uuid}/1001/5`, { accountId: uuid, chatId: "1001", messageId: "5" }],
  ["primary/1234567890123456/1234567890123456", { accountId: "primary", chatId: "1234567890123456", messageId: "1234567890123456" }],
])("reads %s", (path, expected) => {
  expect(parseMessageAddress(path)).toEqual(expected);
});

test.each(["", "settings", "primary", "primary/1001", "primary/1001/5/6", "primary/1001/5/", "/primary/1001/5", "primary//5",
  "primary/1001/", "primary/0/5", "primary/1001/0", "primary/01001/5", "primary/1001/05", "primary/+1001/5", "primary/1001/+5",
  "primary/1001/-5", "primary/1001/5.0", "primary/1.5/5", "primary/1001 /5", "primary/1001/5%20", "primary/ 1001/5",
  "primary/12345678901234567/5", "primary/1001/12345678901234567", "Primary/1001/5", "secondary/1001/5",
  "3f2504e0/1001/5", "primary/--5/5", "primary/abc/5",
])("treats %j as the page root", (path) => {
  expect(parseMessageAddress(path)).toBeUndefined();
});
