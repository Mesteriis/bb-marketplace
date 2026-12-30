import { expect, it } from "vitest";
import { emptyUsage } from "../../domain/thread-usage.ts";
import type { AttemptView } from "./pipeline-attempts.ts";
import { buildUsage } from "./pipeline-usage.ts";

const attempt = (id: string, patch: Partial<AttemptView> = {}): AttemptView => ({
  attemptId: id, taskId: "card", cardId: "card", stageKey: "dev", kind: "work", round: 1, step: null,
  roleId: "author", provider: "codex", model: "model", state: "finished", attemptNo: 1, startedAt: 1,
  threadRef: { nodeId: "node", threadId: id }, report: null, lateReports: [], ...patch,
});
function measured(threadId: string, total: number, cacheRead = 0) {
  return { round: 1, unavailable: false, shared: false, snapshot: {
    ...emptyUsage(threadId), at: 20, cursor: 9, tokens: {
      seq: 9, at: 20, session: "session", turn: "turn", last: null,
      total: { total, input: total - cacheRead, cacheWrite: 0, cacheRead, output: 0 },
    },
  } };
}
const main = { nodeId: "node", threadId: "main" };
const roles = new Map([["author", "Автор"], ["review", "Проверка"]]);

it("сумма, покрытие и разрезы учитывают главный один раз, проверку относят к исходной карточке", () => {
  const attempts = [attempt("a1"), attempt("a2"), attempt("v", { kind: "verify", roleId: "review", taskId: "verify" }), attempt("missing")];
  const result = buildUsage(attempts, {
    attempts: new Map([["a1", measured("a1", 100, 20)], ["a2", measured("a2", 60)], ["v", measured("v", 40)]]),
    mains: [{ threadId: "main", ...measured("main", 15) }],
  }, main, roles);
  expect(result.usage.total).toMatchObject({ knownTokens: 215, newTokens: 195, cacheRead: 20, incomplete: true, observedAt: 20 });
  expect(result.usage.attempts).toMatchObject({ knownTokens: 200, measured: 3, sources: 4 });
  expect(result.usage.mains.total).toMatchObject({ knownTokens: 15, measured: 1, sources: 1 });
  expect(result.usage.stages).toMatchObject([{ key: "dev", knownTokens: 200 }]);
  expect(result.usage.cards).toMatchObject([{ key: "card", knownTokens: 200 }]);
  expect(result.usage.roles).toMatchObject([{ label: "Автор", knownTokens: 160 }, { label: "Проверка", knownTokens: 40 }]);
  expect(result.attempts.map(({ attemptId }) => attemptId)).toEqual(["a1", "a2", "v", "missing"]);
});

it.each([
  [[100, 100, 100, 199, 200], []],
  [[10, 10, 10, 900], []],
  [[100, 100, 100, 100, 100, 100, 199, 200], ["a7"]],
  [[20, 20, 20, 20, 40, 40, 40, 60], ["a7"]],
] as const)("выбросы сравниваются с медианой новых токенов от восьми похожих попыток: %j", (values, expected) => {
  const attempts = values.map((_, i) => attempt(`a${i}`));
  const result = buildUsage(attempts, {
    attempts: new Map(values.map((value, i) => [`a${i}`, measured(`a${i}`, value + 1_000, 1_000)])), mains: [],
  }, null, roles);
  expect(result.attempts.filter(({ unusual }) => unusual).map(({ attemptId }) => attemptId)).toEqual(expected);
  expect(result.usage.largest[0]).toBe(`a${values.length - 1}`);
});

it("не распределяет общий тред, сохраняет ссылки и отличает отсутствие данных от нуля", () => {
  const threadRef = { nodeId: "node", threadId: "shared" };
  const result = buildUsage([attempt("a", { threadRef }), attempt("b", { threadRef }), attempt("zero")], {
    attempts: new Map([["a", { ...measured("shared", 70), shared: true }], ["b", { ...measured("shared", 70), shared: true }], ["zero", measured("zero", 0)]]), mains: [{ threadId: "main", round: null, shared: false, unavailable: false, snapshot: emptyUsage("main") }],
  }, main, roles);
  expect(result.attempts.map(({ threadRef, reading }) => [threadRef?.threadId, reading.newTokens, reading.reasons])).toEqual([
    ["shared", null, ["shared_thread"]], ["shared", null, ["shared_thread"]], ["zero", 0, []],
  ]);
  expect(result.usage.mains.rows[0]?.reading).toMatchObject({ knownTokens: null, reasons: ["no_turns"] });
  expect(result.usage.total).toMatchObject({ knownTokens: 0, incomplete: true, measured: 1 });
});

it("смешанные модели и неполные срезы не дополняют выборку до восьми", () => {
  const attempts = Array.from({ length: 10 }, (_, i) => attempt(`a${i}`));
  const readings = attempts.map(({ attemptId }, i) => {
    const row = measured(attemptId, i === 6 ? 900 : 100);
    return [attemptId, { ...row, snapshot: { ...row.snapshot, gaps: i >= 7 ? ["model_changed" as const] : [] } }] as const;
  });
  const result = buildUsage(attempts, { attempts: new Map(readings), mains: [] }, null, roles);
  expect(result.attempts.filter(({ unusual }) => unusual)).toEqual([]);
  expect(result.usage.largest[0]).toBe("a6");
});


it("карточка №19 из контрольного примера даёт 6 078 800 по трём собственным попыткам", () => {
  const author = attempt("a1", { cardId: "c19" });
  const review = attempt("v1", { cardId: "c19", kind: "verify" });
  const test = attempt("v2", { cardId: "c19", kind: "verify" });
  const small = attempt("extra", { cardId: "c20" });
  const result = buildUsage([small, author, review, test], { mains: [], attempts: new Map([
    ["extra", measured("extra", 10)],
    ["a1", measured("a1", 3_053_278)], ["v1", measured("v1", 902_816)], ["v2", measured("v2", 2_122_706)],
  ]) }, null, roles);
  expect(result.usage.cards).toMatchObject([
    { knownTokens: 6_078_800, key: "c19", measured: 3, sources: 3 }, { knownTokens: 10, key: "c20" },
  ]);
  expect(result.attempts.map(({ threadRef }) => threadRef?.threadId)).toEqual(["extra", "a1", "v1", "v2"]);
});


it("имя удалённой роли не подменяется её кодом", () => {
  const result = buildUsage([attempt("a1", { roleId: "deleted-id" }), attempt("a2")], { attempts: new Map(), mains: [] }, null, roles);
  expect(result.attempts.map(({ roleTitle }) => roleTitle)).toEqual(["Роль удалена", "Автор"]);
  expect(result.usage.roles.map(({ label }) => label)).toEqual(["Роль удалена", "Автор"]);
});
