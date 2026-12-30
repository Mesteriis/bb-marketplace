// P5-02, проверки (1), (7), (11): разбор message.dispatched в факт и сквозной литерал. Ожидания — литералы карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { intake } from "../../core/planning/intake/intake.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { parseHqMessage } from "./hq-events.ts";

const text = (value: string, extra: object = {}) => ({ type: "text", text: value, mentions: [], ...extra });
const entry = {
  id: "q7", threadId: "thr_hq", createdAt: 40, updatedAt: 41, initiator: "user", origin: "app",
  originPluginId: null, senderThreadId: null, content: [text("Давайте обсудим платформу X")],
};
const fact = {
  nodeId: "n1", threadId: "thr_hq", messageId: "q7", initiator: "user", origin: "app",
  originPluginId: null, senderThreadId: null, createdAt: 40, text: "Давайте обсудим платформу X",
};

let lines: string[];
const parse = (payload: unknown) => parseHqMessage(payload, "n1", (line) => lines.push(line));
beforeEach(() => void (lines = []));

describe("parseHqMessage: факт", () => {
  it("сквозной литерал", () => {
    expect(parse({ entry })).toStrictEqual(fact);
    expect(lines).toEqual([]);
  });

  it("текст: части по порядку через перевод строки, без agent-only и нетекстовых, без обрезки", () => {
    const content = [text("А"), text("служебное", { visibility: "agent-only" }), { type: "image", url: "u" }, text("Б")];
    expect(parse({ entry: { ...entry, content } })?.text).toBe("А\nБ");
    expect(parse({ entry: { ...entry, content: [text("  А ")] } })?.text).toBe("  А ");
    expect(parse({ entry: { ...entry, content: [text("x", { visibility: "agent-only" })] } })?.text).toBe("");
  });

  it.each([
    ["не объект", null],
    ["нет entry", {}],
    ["нет entry.id", { entry: { ...entry, id: undefined } }],
    ["пустой threadId", { entry: { ...entry, threadId: "" } }],
    ["content не список", { entry: { ...entry, content: "секретный текст" } }],
    ["часть не объект", { entry: { ...entry, content: ["секретный текст"] } }],
    ["текстовая часть без текста", { entry: { ...entry, content: [{ type: "text" }] } }],
    ["неизвестный инициатор", { entry: { ...entry, initiator: "owner" } }],
    ["время не число", { entry: { ...entry, createdAt: "40" } }],
    ["бросающий геттер", { get entry(): unknown { throw new Error("секретный текст"); } }],
  ])("%s: факта нет, одна строка журнала без содержимого", (_name, payload) => {
    expect(parse(payload)).toBeNull();
    expect(lines).toEqual(["event message.dispatched skipped: unreadable payload"]);
  });

  it("сбой журнала разбор не роняет", () => {
    expect(parseHqMessage({}, "n1", () => { throw new Error("нет журнала"); })).toBeNull();
  });
});

describe("сквозной путь: событие → факт → заготовка", () => {
  let st: TestStorage;
  beforeEach(() => {
    st = createTestStorage();
    const migrated = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
    if (!migrated.ok) throw new Error(migrated.error.message);
    st.port.run("INSERT INTO campaign (id, title, state, created_at, updated_at, created_by) VALUES ('c1', 't', 'active', 0, 0, 'test')");
    st.port.run("INSERT INTO coordinator_session (id, campaign_id, generation, thread_node_id, thread_id, state, created_at, updated_at, created_by) VALUES ('s1', 'c1', 1, 'n1', 'thr_hq', 'active', 0, 0, 'test')");
  });
  afterEach(() => void st.close());

  const run = (over: object = {}) => intake(parse({ entry: { ...entry, ...over } })!, st.port);

  it("заготовка целиком; иное updatedAt и иное createdAt дают тот же commandId", () => {
    expect(run()).toStrictEqual({
      register: true,
      draft: {
        commandId: "ad1e35af-a223-721d-b634-7a600f2a2978", campaignId: "c1", kind: "discussion", state: "received",
        message: { nodeId: "n1", threadId: "thr_hq", messageId: "q7" }, text: "Давайте обсудим платформу X", sourceTs: 40,
      },
    });
    for (const over of [{ updatedAt: 99 }, { createdAt: 7 }]) {
      expect(run(over)).toMatchObject({ draft: { commandId: "ad1e35af-a223-721d-b634-7a600f2a2978" } });
    }
    expect(run({ id: "q8" })).toMatchObject({ draft: { commandId: "fd7f5fa4-0960-70c0-a1d6-ba9c51d9f907" } });
  });

  it("content без слов пользователя — empty_message", () => {
    expect(run({ content: [{ type: "image", url: "u" }] })).toStrictEqual({ register: false, reason: "empty_message" });
    expect(run({ content: [text("x", { visibility: "agent-only" })] })).toStrictEqual({ register: false, reason: "empty_message" });
  });
});
