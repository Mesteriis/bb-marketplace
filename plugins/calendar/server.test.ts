import { DatabaseSync } from "node:sqlite";
import { it, expect, vi } from "vitest";
import plugin from "./server";
it("разрешает клиенту BB настройки и отказывает другому плагину до записи", async () => {
  let values = {
    googleAccountId: "",
    googleAuthSource: "mail",
    meetingCalendar: "",
    firstRun: true,
    macEnabled: false,
  };
  let handlers: Record<string, (input: unknown, ctx: unknown) => unknown> = {};
  const settings = {
    get: async () => values,
    experimental_set: vi.fn(async (patch: Partial<typeof values>) => {
      values = { ...values, ...patch };
    }),
    onChange: vi.fn(),
  };
  const db = new DatabaseSync(":memory:");
  const bb = {
    storage: { database: () => db },
    settings: { define: () => settings },
    rpc: {
      register: (_contract: unknown, h: typeof handlers) => {
        handlers = h;
      },
    },
    background: { service: vi.fn() },
    onDispose: vi.fn(),
  };
  await plugin(bb as never);
  expect(
    await handlers.preferences(null, {
      experimental_caller: { kind: "client" },
    }),
  ).toMatchObject({ firstRun: true });
  expect(() =>
    handlers.savePreferences(
      { firstRun: false },
      { experimental_caller: { kind: "plugin", pluginId: "foreign" } },
    ),
  ).toThrow("Доступно только владельцу календаря");
  expect(settings.experimental_set).not.toHaveBeenCalled();
  expect(values.firstRun).toBe(true);
  db.close();
});
it("первичный запрос доступа Mail выполняется только по кнопке клиента", async () => {
  let handlers: Record<string, (input: unknown, ctx: unknown) => unknown> = {};
  const callRpc = vi.fn().mockResolvedValue({ ok: true });
  const settings = {
    get: async () => ({
      googleAccountId: "",
      googleAuthSource: "mail",
      meetingCalendar: "",
      firstRun: true,
      macEnabled: false,
    }),
    onChange: vi.fn(),
    experimental_set: vi.fn(),
  };
  const db = new DatabaseSync(":memory:");
  const bb = {
    storage: { database: () => db },
    settings: { define: () => settings },
    rpc: {
      register: (_c: unknown, h: typeof handlers) => {
        handlers = h;
      },
    },
    background: { service: vi.fn() },
    onDispose: vi.fn(),
    sdk: { plugins: { callRpc } },
  };
  await plugin(bb as never);
  expect(callRpc).not.toHaveBeenCalled();
  await handlers.requestMailAccess(null, {
    experimental_caller: { kind: "client" },
  });
  expect(callRpc).toHaveBeenCalledWith(
    expect.objectContaining({
      pluginId: "makosh-mail",
      method: "plugin_access_request",
      input: expect.objectContaining({ rights: ["google.calendar"] }),
    }),
  );
  db.close();
});

it("отзыв права Mail блокирует обычный запрос календарей при ещё живом токене", async () => {
  let handlers: Record<string, (input: unknown, ctx: unknown) => any> = {};
  let granted = true;
  const callRpc = vi.fn(async (args: { method: string }) => {
    if (args.method === "plugin_access_info") return { grants: granted ? [{ right: "google.calendar", accountId: "acct" }] : [] };
    if (args.method === "plugin_google_token") return { accessToken: "synthetic", expiresAt: "2099-01-01T00:00:00Z", scope: "https://www.googleapis.com/auth/calendar" };
    throw new Error("unexpected RPC");
  });
  const request = vi.fn(async () => new Response(JSON.stringify({ items: [{ id: "cal", summary: "Calendar", accessRole: "owner" }] })));
  vi.stubGlobal("fetch", request);
  const db = new DatabaseSync(":memory:");
  const settings = { get: async () => ({ googleAccountId: "acct", googleAuthSource: "mail", meetingCalendar: "", firstRun: false, macEnabled: false }), onChange: vi.fn(), experimental_set: vi.fn() };
  const bb = { storage: { database: () => db }, settings: { define: () => settings }, rpc: { register: (_c: unknown, h: typeof handlers) => { handlers = h; } }, background: { service: vi.fn() }, onDispose: vi.fn(), sdk: { plugins: { callRpc } } };
  try {
    await plugin(bb as never);
    const ctx = { experimental_caller: { kind: "client" } };
    expect(await handlers.calendars(null, ctx)).toMatchObject({ calendars: [{ calendarId: "cal" }] });
    granted = false;
    expect(await handlers.calendars(null, ctx)).toMatchObject({ calendars: [], failures: [{ source: "google" }] });
    expect(request).toHaveBeenCalledTimes(1);
    expect(callRpc.mock.calls.filter(([arg]) => arg.method === "plugin_google_token")).toHaveLength(1);
  } finally { vi.unstubAllGlobals(); db.close(); }
});

it("сервер не доверяет поддельному праву удаления гостей", async () => {
  let handlers: Record<string, (input: unknown, ctx: unknown) => any> = {};
  const callRpc = vi.fn(async (args: { method: string }) => args.method === "plugin_access_info" ? { grants: [{ right: "google.calendar", accountId: "acct" }] } : { accessToken: "synthetic", expiresAt: "2099-01-01T00:00:00Z", scope: "https://www.googleapis.com/auth/calendar" });
  const request = vi.fn(async (url: string, _init?: RequestInit) => new Response(JSON.stringify(url.includes("calendarList") ? { items: [{ id: "cal", summary: "Calendar", accessRole: "writer" }] } : { id: "event", etag: "v1", organizer: { self: false }, guestsCanModify: false, guestsCanInviteOthers: true, attendees: [{ email: "guest@example.invalid" }, { email: "self@example.invalid", self: true }] })));
  vi.stubGlobal("fetch", request);
  const db = new DatabaseSync(":memory:");
  const settings = { get: async () => ({ googleAccountId: "acct", googleAuthSource: "mail", meetingCalendar: "", firstRun: false, macEnabled: false }), onChange: vi.fn(), experimental_set: vi.fn() };
  const bb = { storage: { database: () => db }, settings: { define: () => settings }, rpc: { register: (_c: unknown, h: typeof handlers) => { handlers = h; } }, background: { service: vi.fn() }, onDispose: vi.fn(), sdk: { plugins: { callRpc } } };
  try {
    await plugin(bb as never);
    const calendar = { source: "google", accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
    const event = { provider: "google", accountId: "acct", calendarId: "cal", id: "event", version: "v1", start: "2026-01-01", end: "2026-01-02", allDay: true, title: "A", canRemoveGuests: true };
    await expect(handlers.update({ calendar, event, changes: { attendees: [{ email: "self@example.invalid" }] } }, { experimental_caller: { kind: "client" } })).rejects.toThrow("permission");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(([, init]) => !init || init.method !== "PATCH")).toBe(true);
  } finally { vi.unstubAllGlobals(); db.close(); }
});

it("передаёт подтверждённый Google 400 как типизированный отказ через обычный RPC", async () => {
  let handlers: Record<string, (input: unknown, ctx: unknown) => any> = {};
  const callRpc = vi.fn(async (args: { method: string }) => args.method === "plugin_access_info" ? { grants: [{ right: "google.calendar", accountId: "acct" }] } : { accessToken: "synthetic", expiresAt: "2099-01-01T00:00:00Z", scope: "https://www.googleapis.com/auth/calendar" });
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("calendarList")) return new Response(JSON.stringify({ items: [{ id: "cal", summary: "Calendar", accessRole: "writer" }] }));
    return new Response(null, { status: init?.method === "POST" ? 400 : 404 });
  });
  vi.stubGlobal("fetch", request);
  const data = new Map<string, unknown>();
  const db = new DatabaseSync(":memory:");
  const settings = { get: async () => ({ googleAccountId: "acct", googleAuthSource: "mail", meetingCalendar: "", firstRun: false, macEnabled: false }), onChange: vi.fn(), experimental_set: vi.fn() };
  const bb = { storage: { database: () => db, kv: { get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => { data.set(key, value); }, delete: async (key: string) => { data.delete(key); } } }, settings: { define: () => settings }, rpc: { register: (_c: unknown, h: typeof handlers) => { handlers = h; } }, background: { service: vi.fn() }, onDispose: vi.fn(), sdk: { plugins: { callRpc } } };
  try {
    await plugin(bb as never);
    const calendar = { source: "google", accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
    const draft = { accountId: "acct", calendarId: "cal", idempotencyKey: "draft", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A", attendees: [{ email: "bad@example.invalid" }] };
    await expect(handlers.create({ calendar, draft }, { experimental_caller: { kind: "client" } })).resolves.toEqual({ status: "rejected", reason: "invalid" });
    expect(data.size).toBe(0);
  } finally { vi.unstubAllGlobals(); db.close(); }
});
