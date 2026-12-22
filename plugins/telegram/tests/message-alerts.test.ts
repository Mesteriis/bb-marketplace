import { expect, test, vi } from "vitest";
import { createAlertClaims, createAlertPresenter, type AlertDelivery } from "../src/core/message-alerts.ts";

const connection = "00000000-0000-4000-8000-000000000001";
const notice = { key: "1:7", chatId: "-42", messageId: "25", title: "Fixture group", preview: "Fixture text" };

test("gives a notification to one document until TDLib removes it or ten minutes pass", () => {
  let time = 0;
  const claims = createAlertClaims(() => time);
  expect(claims.claim("1:7", "-42")).toBe(true);
  expect(claims.claim("1:7", "-42")).toBe(false);
  claims.release(["1:7"]);
  expect(claims.claim("1:7", "-42")).toBe(true);
  time = 599_999;
  expect(claims.claim("1:7", "-42")).toBe(false);
  time = 600_000;
  expect(claims.claim("1:7", "-42")).toBe(true);
});

test("refuses every document while any document has that conversation focused", () => {
  let time = 0;
  const claims = createAlertClaims(() => time);
  claims.view("window-a", "-42");
  expect(claims.claim("1:8", "-42")).toBe(false);
  expect(claims.claim("1:9", "-43")).toBe(true);
  // A forum topic is not covered by the open conversation, as before.
  expect(claims.claim("1:10", "-42", 5)).toBe(true);
  claims.view("window-a", null);
  expect(claims.claim("1:11", "-42")).toBe(true);
  claims.view("window-b", "-42");
  time = 45_000;
  expect(claims.claim("1:12", "-42")).toBe(true);
});

function presenter(options: { available?: boolean; claim?: (key: string) => boolean } = {}) {
  let time = 1_000;
  const shown: { key: string; title: string; body: string; silent: boolean; closed: boolean; click: () => void }[] = [];
  const delivery: AlertDelivery = {
    available: () => options.available ?? true,
    show: (alert, onOpen) => {
      const entry = { ...alert, closed: false, click: onOpen };
      shown.push(entry);
      return { close: () => { entry.closed = true; } };
    },
  };
  const claim = vi.fn(async (_connectionId: string, next: { key: string }) => options.claim?.(next.key) ?? true);
  const open = vi.fn();
  const alerts = createAlertPresenter({ delivery, claim, open, now: () => time, fallback: () => "Новое сообщение" });
  return { alerts, shown, claim, open, at(value: number) { time = value; } };
}

test("shows one claimed notification with the chat name and silent flag, and opens its message", async () => {
  const { alerts, shown, open } = presenter();
  await alerts.receive(connection, notice);
  await alerts.receive(connection, notice);
  await alerts.receive(connection, { key: "1:8", chatId: "-43", messageId: "26", silent: true });
  expect(shown.map(({ key, title, body, silent }) => ({ key, title, body, silent }))).toEqual([
    { key: `${connection}:1:7`, title: "Fixture group", body: "Fixture text", silent: false },
    { key: `${connection}:1:8`, title: "Telegram", body: "Новое сообщение", silent: true },
  ]);
  shown[0]!.click();
  expect(open).toHaveBeenCalledExactlyOnceWith(connection, notice);
});

test("claims nothing without permission and shows nothing another document claimed", async () => {
  const off = presenter({ available: false });
  await off.alerts.receive(connection, notice);
  expect(off.claim).not.toHaveBeenCalled();
  expect(off.shown).toEqual([]);
  const lost = presenter({ claim: () => false });
  await lost.alerts.receive(connection, notice);
  expect(lost.shown).toEqual([]);
});

test("closes removed notifications and those of a replaced connection", async () => {
  const { alerts, shown } = presenter();
  await alerts.receive(connection, notice);
  await alerts.receive(connection, { removed: ["1:7"] });
  expect(shown[0]!.closed).toBe(true);
  await alerts.receive(connection, { ...notice, key: "1:9" });
  await alerts.receive("00000000-0000-4000-8000-000000000002", { removed: ["9:9"] });
  expect(shown[1]!.closed).toBe(true);
});

test("does not show a notification removed or gone stale while it was being claimed", async () => {
  let answer!: (value: boolean) => void;
  const slow = presenter();
  slow.claim.mockImplementation(() => new Promise<boolean>((resolve) => { answer = resolve; }));
  const first = slow.alerts.receive(connection, notice);
  await slow.alerts.receive(connection, { removed: ["1:7"] });
  answer(true);
  await first;
  const second = slow.alerts.receive(connection, { ...notice, key: "1:8" });
  slow.at(16_000);
  answer(true);
  await second;
  expect(slow.shown).toEqual([]);
});

test("waits for a pending push to load before showing it", async () => {
  const { alerts, shown, at } = presenter();
  const pending = { key: "1:7", chatId: "-42", messageId: "25", pendingMessage: true as const };
  await alerts.receive(connection, pending);
  expect(shown).toEqual([]);
  at(3_000);
  await alerts.receive(connection, { refreshed: notice });
  expect(shown.map(({ body }) => body)).toEqual(["Fixture text"]);
  // A later text refresh does not announce the same message twice.
  await alerts.receive(connection, { refreshed: { ...notice, preview: "Edited" } });
  expect(shown).toHaveLength(1);
});
