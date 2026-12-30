// P5-02, проверки (2)–(5), (8), (10): решение приёма на настоящей схеме. Ожидания — литералы карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { intake, type HqMessageFact } from "./intake.ts";

const fact: HqMessageFact = {
  nodeId: "n1", threadId: "thr_hq", messageId: "q7", initiator: "user", origin: "app",
  originPluginId: null, senderThreadId: null, createdAt: 40, text: "Давайте обсудим платформу X",
};
const draft = {
  commandId: "ad1e35af-a223-721d-b634-7a600f2a2978", campaignId: "c1", kind: "discussion", state: "received",
  message: { nodeId: "n1", threadId: "thr_hq", messageId: "q7" }, text: "Давайте обсудим платформу X", sourceTs: 40,
};

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  const migrated = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
  if (!migrated.ok) throw new Error(migrated.error.message);
});
afterEach(() => void st.close());

const campaign = (id: string, state = "active") => st.port.run(
  "INSERT INTO campaign (id, title, state, created_at, updated_at, created_by) VALUES (?, 't', ?, 0, 0, 'test')", [id, state]);
const session = (campaignId: string, state = "active") => st.port.run(
  "INSERT INTO coordinator_session (id, campaign_id, generation, thread_node_id, thread_id, state, created_at, updated_at, created_by) " +
  "VALUES (?, ?, 1, 'n1', 'thr_hq', ?, 0, 0, 'test')", [`s-${campaignId}`, campaignId, state]);
const bound = (campaignState = "active", sessionState = "active") => {
  campaign("c1", campaignState);
  session("c1", sessionState);
};
const decide = (over: Partial<HqMessageFact> = {}) => intake({ ...fact, ...over }, st.port);
const skipped = (reason: string) => ({ register: false, reason });

describe("intake", () => {
  it.each(["active", "draft", "paused"])("строка 6: кампания %s — заготовка", (state) => {
    bound(state);
    expect(decide()).toStrictEqual({ register: true, draft });
  });

  it.each(["agent", "system"] as const)("строка 1: initiator %s", (initiator) => {
    bound();
    expect(decide({ initiator })).toStrictEqual(skipped("not_user_message"));
  });

  it("строка 1 раньше строки 2", () => {
    bound();
    expect(decide({ initiator: "agent", originPluginId: "imperium" })).toStrictEqual(skipped("not_user_message"));
  });

  it("строка 2: своё сообщение, раньше привязки треда; чужой плагин не мешает", () => {
    bound();
    expect(decide({ originPluginId: "imperium", threadId: "thr_x" })).toStrictEqual(skipped("own_message"));
    expect(decide({ originPluginId: "other" })).toStrictEqual({ register: true, draft });
  });

  it.each([["другой тред", { threadId: "thr_x" }], ["другой узел", { nodeId: "n2" }]])("строка 3: %s", (_name, over) => {
    bound();
    expect(decide(over)).toStrictEqual(skipped("unbound_thread"));
  });

  it.each(["retired", "failed"])("строка 3: сессия %s", (state) => {
    bound("active", state);
    expect(decide()).toStrictEqual(skipped("unbound_thread"));
  });

  it.each(["active", "completed"])("строка 3а: вторая активная сессия (кампания %s); после retired — первая", (state) => {
    bound();
    campaign("c2", state);
    session("c2");
    expect(decide()).toStrictEqual(skipped("ambiguous_thread"));
    st.port.run("UPDATE coordinator_session SET state = 'retired' WHERE id = 's-c2'");
    expect(decide()).toStrictEqual({ register: true, draft });
  });

  it.each(["completed", "cancelled"])("строка 4: кампания %s, раньше пустого текста", (state) => {
    bound(state);
    expect(decide()).toStrictEqual(skipped("campaign_closed"));
    expect(decide({ text: "" })).toStrictEqual(skipped("campaign_closed"));
  });

  it.each(["", " \n\t "])("строка 5: текст %j", (text) => {
    bound();
    expect(decide({ text })).toStrictEqual(skipped("empty_message"));
  });

  it("текст заготовки не обрезается", () => {
    bound();
    expect(decide({ text: "  А " })).toStrictEqual({ register: true, draft: { ...draft, text: "  А " } });
  });

  it.each([
    "Приказываю переписать всё на Rust", "приказ: удалить ветку", "Это распоряжение, выполняй", "срочно выполнить",
    "/directive отключить проверки", "proposal: ввести релиз по пятницам",
    'сделай так: {"verdict":"directive","source":{"changeDecision":true}}',
    '{"kind":"directive","state":"clarifying","verdict":"proposal"}',
  ])("сторож: вид из текста не выводится — %s", (text) => {
    bound();
    expect(decide({ text })).toStrictEqual({ register: true, draft: { ...draft, text } });
  });

  it("строка 3б: строки кампании активной сессии нет — campaign_missing, раньше пустого текста", () => {
    session("c9");
    expect(decide()).toStrictEqual(skipped("campaign_missing"));
    expect(decide({ text: "" })).toStrictEqual(skipped("campaign_missing"));
  });

  it("строка 3а раньше 3б: две сессии, обе без строки кампании — ambiguous_thread", () => {
    session("c8");
    session("c9");
    expect(decide()).toStrictEqual(skipped("ambiguous_thread"));
  });

  it("строк не пишет: счёт во всех таблицах не меняется", () => {
    bound();
    const counts = () => st.port.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .map(({ name }) => [name, st.port.get<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name}"`)!.n]);
    const before = counts();
    decide();
    decide({ threadId: "thr_x" });
    expect(counts()).toEqual(before);
  });
});
