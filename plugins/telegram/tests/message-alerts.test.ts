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
  time = 24_999;
  expect(claims.claim("1:13", "-42")).toBe(false);
  time = 25_000;
  expect(claims.claim("1:12", "-42")).toBe(true);
});

test("an open forum topic covers its own messages and no others", () => {
  const claims = createAlertClaims(() => 0);
  claims.view("window-a", "-42", 17);
  expect(claims.claim("1:1", "-42", 17)).toBe(false);
  expect(claims.claim("1:2", "-42", 18)).toBe(true);
  expect(claims.claim("1:3", "-42")).toBe(true);
  expect(claims.claim("1:4", "-43", 17)).toBe(true);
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
  const alerts = createAlertPresenter({ delivery, claim, release: () => {}, open, now: () => time, fallback: () => "Новое сообщение" });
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

test("only the document that claimed a notification can give it up", () => {
  const claims = createAlertClaims(() => 0);
  expect(claims.claim("1:7", "-42", undefined, "window-a")).toBe(true);
  expect(claims.giveUp("1:7", "window-b")).toBe(false);
  expect(claims.claim("1:7", "-42", undefined, "window-b")).toBe(false);
  expect(claims.giveUp("1:7", "window-a")).toBe(true);
  expect(claims.claim("1:7", "-42", undefined, "window-b")).toBe(true);
  // A conversation on screen is nobody's claim: it cannot be handed to another document.
  claims.view("window-a", "-42");
  expect(claims.claim("1:8", "-42", undefined, "window-b")).toBe(false);
  expect(claims.giveUp("1:8", "window-b")).toBe(false);
});

// Documents of one BB server: one registry, and a release is told to every one of them.
function documents(options: { delayMs?: number; broken?: boolean }[]) {
  const claims = createAlertClaims(() => Date.now());
  const shown: number[] = [];
  const all = options.map(({ delayMs, broken }, index) => createAlertPresenter({
    delivery: {
      available: () => true,
      show: () => {
        if (broken) return undefined;
        shown.push(index);
        return { close: () => {} };
      },
    },
    claim: async (_connection, next) => claims.claim(next.key, next.chatId, next.topicId, String(index)),
    release: (connectionId, next) => {
      if (claims.giveUp(next.key, String(index))) for (const other of all) void other.released(connectionId, next.key);
    },
    open: () => {}, now: () => Date.now(), fallback: () => "New message", delayMs,
  }));
  return { shown, receive: () => { for (const one of all) void one.receive(connection, notice); } };
}

test.each([
  ["the next document takes over when the claimer cannot show", [{ broken: true }, {}], [1]],
  ["the desktop app wins over another document", [{ delayMs: 400 }, { delayMs: 0 }], [1]],
  ["two ordinary documents show it once", [{ delayMs: 400 }, { delayMs: 400 }], [0]],
  ["an ordinary document alone still shows it", [{ delayMs: 400 }], [0]],
  ["ordinary documents take over from a desktop app that cannot show", [{ delayMs: 400 }, { delayMs: 0, broken: true }], [0]],
  ["nobody loops when no document can show", [{ broken: true }, { broken: true }], []],
])("%s", async (_name, options, expected) => {
  vi.useFakeTimers();
  try {
    const host = documents(options);
    host.receive();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.shown).toEqual(expected);
  } finally { vi.useRealTimers(); }
});

test("gives a claim back when the notification went stale while it was claimed", async () => {
  let time = 0;
  const release = vi.fn();
  const alerts = createAlertPresenter({ delivery: { available: () => true, show: () => ({ close: () => {} }) },
    claim: async () => { time = 15_000; return true; }, release, open: () => {}, now: () => time, fallback: () => "" });
  await alerts.receive(connection, notice);
  expect(release).toHaveBeenCalledExactlyOnceWith(connection, notice);
});

// Every release is told to every document, the one that released included, as the server does.
function echoing(count: number, onClaim: () => void = () => {}) {
  let time = 0;
  const claims = createAlertClaims(() => time);
  let claimed = 0;
  let shown = 0;
  const all: ReturnType<typeof createAlertPresenter>[] = Array.from({ length: count }, (_, index) => createAlertPresenter({
    delivery: { available: () => true, show: () => { shown++; return { close: () => {} }; } },
    claim: async (_connection, next) => {
      claimed++;
      // Stops a regression from looping for ever instead of failing.
      if (claimed > 20) throw new Error("claim loop");
      await Promise.resolve(); // Both documents have received it before either claim lands.
      const granted = claims.claim(next.key, next.chatId, next.topicId, String(index));
      onClaim();
      return granted;
    },
    release: (connectionId, next) => {
      if (claims.giveUp(next.key, String(index))) for (const one of all) void one.released(connectionId, next.key);
    },
    open: () => {}, now: () => time, fallback: () => "",
  }));
  return { all, at(value: number) { time = value; }, counts: () => ({ claimed, shown }),
    settle: () => new Promise((resolve) => setTimeout(resolve, 20)) };
}
const push = { key: "1:7", chatId: "-42", messageId: "25", pendingMessage: true as const };

test.each([1, 2])("never claims a push that loaded too late to announce (%s documents)", async (count) => {
  const host = echoing(count);
  for (const one of host.all) await one.receive(connection, push);
  host.at(20_000);
  for (const one of host.all) await one.receive(connection, { refreshed: notice });
  await host.settle();
  expect(host.counts()).toEqual({ claimed: 0, shown: 0 });
});

test.each([[1, 1], [2, 2]])("gives back a claim that went stale and does not take it again (%s documents)", async (count, claimed) => {
  // The Mac sleeps between the claim and its answer.
  const host = echoing(count, () => host.at(20_000));
  await Promise.all(host.all.map((one) => one.receive(connection, notice)));
  await host.settle();
  expect(host.counts()).toEqual({ claimed, shown: 0 });
});
