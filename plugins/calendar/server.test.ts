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
