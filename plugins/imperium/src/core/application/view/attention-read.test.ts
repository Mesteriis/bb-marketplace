// P4-14: чтение раундов сверки для панели (`view.attention`). Раунды подаёт двойник читателя; права и проект — настоящая база.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import type { SqlValue } from "../../storage/sql-port.ts";
import { readAttention, type AttentionRound } from "./attention-read.ts";

type Row = Record<string, SqlValue>;
let st: TestStorage;
const put = (table: string, row: Row) => {
  const all = { created_at: 1, updated_at: 1, created_by: "seed", ...row };
  const columns = Object.keys(all);
  st.port.run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(all));
};
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  for (const n of ["1", "2"]) {
    put("project", { id: `p${n}`, name: `П${n}` });
    put("task", { id: `t${n}`, campaign_id: `c${n}`, project_id: `p${n}`, title: "т", phase: "work", availability: "runnable" });
    put("execution_attempt", { id: `at${n}`, task_id: `t${n}`, assignment_id: "a1", attempt_no: 1, node_id: "n1", host_id: `h${n}`, fence_epoch: 1, fence_attempt: 1, execution_state: "unknown" });
  }
});
afterEach(() => st.close());

const round = (over: Partial<AttentionRound> = {}): AttentionRound => ({
  originNodeId: "n1", seq: 41, intentId: "i1", intentKind: "spawn", attemptId: "at1", projectId: "p1",
  candidates: [{ nodeId: "n1", threadId: "th1" }], question: null, ...over,
});
const read = (rounds: readonly AttentionRound[], allowed = ["p1"], input: unknown = { projectId: "p1" }) =>
  readAttention(st.port, new Set(allowed), input, () => ({ ok: true, rounds }));
const items = (rounds: readonly AttentionRound[], projectId = "p1") => {
  const result = read(rounds, [projectId], { projectId });
  if (!result.ok) throw new Error(result.code);
  return result.value.items;
};

describe("view.attention", () => {
  it("запись — литералом по форме панели", () => {
    const asked = round({ question: { text: "Два треда", taskIds: ["t1"], projectId: "p1" } });
    expect(read([asked])).toEqual({
      ok: true,
      value: {
        total: 1, truncated: false,
        items: [{
          id: "i1", dedupeKey: "reconcile:n1:i1", rev: 41, kind: "reconcile", text: "Два треда", options: [], recommendedOptionId: null,
          blockedTaskIds: ["t1"], dangerous: true, source: "reconcile",
          reconcile: { intentId: "i1", intentKind: "spawn", openedSeq: 41, candidates: [{ nodeId: "n1", threadId: "th1" }], advisory: true },
        }],
      },
    });
  });
  it("без вопроса: текста нет, задача — из попытки", () => {
    expect(items([round()])[0]).toMatchObject({ text: "", blockedTaskIds: ["t1"] });
  });
  it.each([
    ["нет прав ни на один проект", [], { projectId: "p1" }, "not_found"],
    ["нет прав на этот проект", ["p2"], { projectId: "p1" }, "not_found"],
    ["проекта нет", ["p9"], { projectId: "p9" }, "not_found"],
    ["лишнее поле", ["p1"], { projectId: "p1", all: true }, "invalid_input"],
    ["пустой вход", ["p1"], {}, "invalid_input"],
  ])("%s", (_name, allowed, input, code) => {
    let asked = 0;
    expect(readAttention(st.port, new Set(allowed), input, () => { asked += 1; return { ok: true, rounds: [round()] }; })).toEqual({ ok: false, code });
    expect(asked).toBe(0);
  });
  it("раунд и вопрос чужого проекта не видны", () => {
    const mine = round({ question: { text: "свой", taskIds: ["t1"], projectId: "p1" } });
    const other = round({ intentId: "i2", attemptId: "at2", projectId: "p2", question: { text: "чужой секрет", taskIds: ["t2"], projectId: "p2" } });
    expect(items([mine, other]).map((item) => item.text)).toEqual(["свой"]);
    expect(JSON.stringify(read([mine, other]))).not.toContain("чужой секрет");
  });
  it("вопрос чужого проекта при своём раунде не показывается, чужие задачи в блокируемых — тоже", () => {
    const mixed = round({ question: { text: "чужой секрет", taskIds: ["t2"], projectId: "p2" } });
    expect(items([mixed])[0]).toMatchObject({ text: "", blockedTaskIds: ["t1"] });
    const tasks = round({ question: { text: "свой", taskIds: ["t2", "t1", "нет такой"], projectId: "p1" } });
    expect(items([tasks])[0]!.blockedTaskIds).toEqual(["t1"]);
  });
  it("проект раунда не записан — берётся из попытки; ни того ни другого — раунда нет", () => {
    expect(items([round({ projectId: null })])).toHaveLength(1);
    expect(items([round({ projectId: null, attemptId: null })])).toEqual([]);
    expect(items([round({ projectId: null, attemptId: "at2" })])).toEqual([]);
  });
  it("попытка другого проекта при записанном своём проекте в блокируемые не попадает", () => {
    expect(items([round({ attemptId: "at2" })])[0]!.blockedTaskIds).toEqual([]);
  });
  it("пометка «не гарантировано» снимается только средой G на host попытки", () => {
    const advisory = () => items([round()])[0]!.reconcile!.advisory;
    put("host_environment", { node_id: "n1", host_id: "h2", env_mode: "G", isolation: "enforced", at: 1 });
    expect(advisory()).toBe(true);
    put("host_environment", { node_id: "n1", host_id: "h1", env_mode: "G", isolation: "enforced", at: 1 });
    expect(advisory()).toBe(false);
  });
  it("пределы: 50 записей из 51, старые раньше; кандидатов 20, задач 50, текст 4000 знаков", () => {
    const many = Array.from({ length: 51 }, (_, at) => round({ seq: at + 1, intentId: `i${at + 1}` }));
    const all = read(many);
    if (!all.ok) throw new Error(all.code);
    expect([all.value.items.length, all.value.total, all.value.truncated]).toEqual([50, 51, true]);
    expect([all.value.items[0]!.id, all.value.items[49]!.id]).toEqual(["i1", "i50"]);
    for (let at = 0; at < 60; at += 1) put("task", { id: `x${at}`, campaign_id: "c1", project_id: "p1", title: "т", phase: "work", availability: "runnable" });
    const [big] = items([round({
      candidates: Array.from({ length: 30 }, (_, at) => ({ nodeId: "n1", threadId: `th${at}` })),
      question: { text: "б".repeat(5000), taskIds: Array.from({ length: 60 }, (_, at) => `x${at}`), projectId: "p1" },
    })]);
    expect([big!.reconcile!.candidates.length, big!.blockedTaskIds.length, big!.text.length]).toEqual([20, 50, 4000]);
  });
  it("повреждённая очередь — не пустой список", () => {
    expect(readAttention(st.port, new Set(["p1"]), { projectId: "p1" }, () => ({ ok: false }))).toEqual({ ok: false, code: "projection_invalid" });
  });
});
