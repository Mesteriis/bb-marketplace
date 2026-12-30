// P4-14: раунды сверки, ждущие владельца. События — той формы, что пишет `openReconcileRound` рядом.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { appendEvent } from "../../storage/journal.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { openRounds } from "./open-rounds.ts";

let st: TestStorage;
let seq = 0;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => st.close());

const event = (action: string, payload: unknown, node = "n1") => {
  createUnitOfWork(st.port, () => null).run((tx) => appendEvent(tx, {
    id: `e${++seq}`, originNodeId: node, sourceTs: 1, receivedTs: 1, confidence: "reconciled", actor: { kind: "system", id: "orchestration" },
    action, correlationId: "cr", entityRefs: [], result: "ok", payload,
  }));
};
const opened = (intent: string, over: Record<string, unknown> = {}, node = "n1") => event("reconcile.opened", {
  intent_id: intent, kind: "spawn", attempt_id: "at1", dispatch_id: "d1", dispatch_rev: 1, question_id: null, scope: { project_id: "p1" },
  candidates: [{ node_id: "n1", thread_id: "th1", verdict: "owned", deleted: false }], ...over,
}, node);
const question = (id: string, status: string, text = "Два треда") => st.port.run(
  "INSERT INTO question (id, campaign_id, addressee, text, options_json, blocks_json, status, created_at, updated_at, created_by) VALUES (?, 'c1', 'owner', ?, '{}', '[\"t1\"]', ?, 1, 1, 'seed')",
  [id, text, status],
);
const rounds = () => {
  const read = openRounds(st.port);
  if (!read.ok) throw new Error("invalid");
  return read.rounds;
};

describe("раунды, ждущие владельца", () => {
  it("раунд без вопроса — литералом", () => {
    st.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'к', 'active', 1, 1, 'seed')");
    opened("i1");
    expect(rounds()).toEqual([{
      originNodeId: "n1", seq: expect.any(Number), intentId: "i1", intentKind: "spawn", attemptId: "at1", projectId: "p1",
      candidates: [{ nodeId: "n1", threadId: "th1" }], question: null,
    }]);
  });
  it("открытый вопрос идёт с раундом: текст, задачи и проект его кампании", () => {
    st.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c1', 'p2', 'к', 'active', 1, 1, 'seed')");
    question("q1", "open");
    opened("i1", { question_id: "q1" });
    expect(rounds()[0]!.question).toEqual({ text: "Два треда", taskIds: ["t1"], projectId: "p2" });
  });
  it.each(["answered", "expired", "superseded"])("вопрос %s — раунда нет", (status) => {
    question("q1", status);
    opened("i1", { question_id: "q1" });
    expect(rounds()).toEqual([]);
  });
  it("строки вопроса нет — раунд виден без вопроса", () => {
    opened("i1", { question_id: "gone" });
    expect(rounds()).toHaveLength(1);
    expect(rounds()[0]!.question).toBeNull();
  });
  it("у намерения берётся последний раунд; узлы различаются", () => {
    opened("i1");
    opened("i1", { kind: "send" });
    opened("i1", {}, "n2");
    expect(rounds().map((r) => [r.originNodeId, r.intentKind])).toEqual([["n1", "send"], ["n2", "spawn"]]);
  });
  describe("закрытый вопрос последнего раунда не скрывает прежний открытый (D979)", () => {
    const two = () => {
      question("q-dup", "open", "Дубликат");
      question("q-state", "superseded", "Состояние");
    };
    const last = () => st.port.get<{ seq: number }>("SELECT MAX(seq) AS seq FROM event", [])!.seq;
    it("виден последний раунд (его номер и кандидаты) с прежним открытым вопросом", () => {
      two();
      opened("i1", { question_id: "q-dup" });
      opened("i1", { question_id: "q-state", candidates: [{ node_id: "n1", thread_id: "th2", verdict: "owned", deleted: false }] });
      expect(rounds()).toMatchObject([{ seq: last(), intentId: "i1", candidates: [{ nodeId: "n1", threadId: "th2" }], question: { text: "Дубликат" } }]);
    });
    it("из двух прежних открытых берётся более поздний", () => {
      two();
      question("q-conflict", "open", "Конфликт");
      opened("i1", { question_id: "q-dup" });
      opened("i1", { question_id: "q-conflict" });
      opened("i1", { question_id: "q-state" });
      expect(rounds().map((round) => round.question?.text)).toEqual(["Конфликт"]);
    });
    it("прежний раунд без вопроса и прежний закрытый вопрос раунд не возвращают", () => {
      two();
      question("q-done", "answered");
      opened("i1");
      opened("i1", { question_id: "q-done" });
      opened("i1", { question_id: "q-state" });
      expect(rounds()).toEqual([]);
    });
    it("прежний решённый раунд вопроса не возвращает", () => {
      two();
      opened("i1", { question_id: "q-dup" });
      event("reconcile.resolve", { opened_seq: last() });
      opened("i1", { question_id: "q-state" });
      expect(rounds()).toEqual([]);
    });
    it("открытый вопрос другого намерения или узла не переносится", () => {
      two();
      opened("i2", { question_id: "q-dup" });
      opened("i1", { question_id: "q-dup" }, "n2");
      opened("i1", { question_id: "q-state" });
      expect(rounds().map((round) => [round.originNodeId, round.intentId])).toEqual([["n1", "i2"], ["n2", "i1"]]);
    });
  });
  it("решённый раунд пропадает; решение чужого узла и прежнего раунда его не снимает", () => {
    opened("i1");
    const first = rounds()[0]!.seq;
    opened("i1", { kind: "send" });
    event("reconcile.resolve", { opened_seq: first });
    const current = rounds()[0]!.seq;
    event("reconcile.resolve", { opened_seq: current }, "n2");
    expect(rounds()).toHaveLength(1);
    event("reconcile.resolve", { opened_seq: current });
    expect(rounds()).toEqual([]);
  });
  it("удалённые треды в кандидаты не идут", () => {
    opened("i1", { candidates: [
      { node_id: "n1", thread_id: "gone", verdict: "owned", deleted: true },
      { node_id: "n1", thread_id: "th2", verdict: "forged", deleted: false },
    ] });
    expect(rounds()[0]!.candidates).toEqual([{ nodeId: "n1", threadId: "th2" }]);
  });
  it("проекта у раунда нет — null", () => {
    opened("i1", { scope: {} });
    expect(rounds()[0]!.projectId).toBeNull();
  });
  it.each([["reconcile.opened", { intent_id: "i2" }], ["reconcile.resolve", {}]])("повреждённое тело %s отклоняет всю очередь", (action, body) => {
    opened("i1");
    event(action, body);
    expect(openRounds(st.port)).toEqual({ ok: false });
  });
});
