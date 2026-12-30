// P7-08b (ревью T1452): строки, которые сравниваются буквально, — не свободный текст. Форма закрыта на входе, а известное
// значение в них при записи — отказ: заменить его нельзя, иначе разойдутся связи. Контрольные значения выдуманы.
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseEnvelope } from "../../src/core/application/envelope.ts";
import { createSanitizer } from "../../src/core/context/sanitizer.ts";
import { isClosedQuestion } from "../../src/core/storage/closed-question.ts";
import type { SecretEntry } from "../../src/core/context/sensitive/value-ref.ts";
import { openQuestion } from "../../src/core/observability/attention/questions.ts";
import { appendEvent, type EventInput } from "../../src/core/storage/journal.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { enqueue } from "../../src/core/storage/outbox.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import { recordCandidates } from "../../src/core/upstreams/candidate.ts";
import { registerComponent, type Write } from "../../src/core/upstreams/component.ts";
import { recordDecision } from "../../src/core/upstreams/decision.ts";
import { createTestStorage, type TestStorage } from "../support/sqlite-port.ts";

const C1 = "SECRET-CANARY-1";
const WIDE = `a.b:c_d-${"9".repeat(120)}`; // ровно 128 знаков всех разрешённых классов

let st: TestStorage;
let known: SecretEntry[] | null;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  known = [{ ref: "mcp_token", value: C1 }];
  uow = createUnitOfWork(st.port, () => null, createSanitizer(() => known));
});
afterEach(() => st.close());

/** `ok` либо код отказа единицы. */
const run = (fn: (tx: Tx) => unknown): string => {
  const done = uow.run(fn);
  return done.ok ? "ok" : (done.error.reason ?? done.error.code);
};
const count = (table: string): number => st.port.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;

const envelope = (over: Record<string, unknown>) => parseEnvelope({
  command_id: "01930000-0000-7000-8000-000000000001", name: "task.create", scope: {}, payload: {}, issued_at: 1, correlation_id: "c-1", ...over,
}, { kind: "user", id: "owner", via: "ui", assurance: "A2" });

describe("конверт: correlation_id и causation_id — закрытая форма", () => {
  it("128 знаков из букв, цифр, `.:_-` принимаются", () => {
    expect(envelope({ correlation_id: WIDE, causation_id: WIDE })).toMatchObject({ ok: true });
  });

  it.each(["correlation_id", "causation_id"])("%s: пробел, косая черта, не латиница и 129 знаков — отказ по полю", (field) => {
    for (const bad of [`c ${C1}`, "a/b", "ключ", `${WIDE}9`, "a\n", ""]) expect(envelope({ [field]: bad })).toEqual({ ok: false, detail: field });
  });
});

const event = (over: Partial<EventInput>): EventInput => ({
  id: "e1", originNodeId: "n1", actor: { kind: "system", id: "orchestration" }, action: "x", correlationId: "c-1", entityRefs: [], result: "ok",
  confidence: "observed", sourceTs: 1, receivedTs: 1, ...over,
});

describe("журнал и очередь: известное значение в идентификаторе — отказ, без списка значений идентификатор пишется", () => {
  it.each(["correlationId", "causationId"] as const)("event.%s", (field) => {
    expect(run((tx) => appendEvent(tx, event({ [field]: `c-${C1}` })))).toBe("sensitive_payload");
    expect(count("event")).toBe(0);
    known = null;
    expect(run((tx) => appendEvent(tx, event({ [field]: "c-2" })))).toBe("ok");
  });

  it.each(["correlationId", "causationId"] as const)("outbox.%s", (field) => {
    const intent = { id: "o1", kind: "thread.stop" as const, effectClass: "idempotent" as const, payload: { threadId: "t" }, dedupeKey: "k", createdAt: 1, createdBy: "x", origin: { kind: "internal" as const, nodeId: "n1", step: "test" } };
    expect(run((tx) => enqueue(tx, { ...intent, [field]: `c-${C1}` }))).toBe("sensitive_payload");
    expect(count("outbox")).toBe(0);
    known = null;
    expect(run((tx) => enqueue(tx, { ...intent, [field]: "c-2" }))).toBe("ok");
  });
});

describe("короткое значение настройки в идентификаторах не ищется (D923)", () => {
  it.each([["1", "ok"], ["c-", "ok"], ["abcdefg", "ok"], ["abcdefgh", "sensitive_payload"]])("значение «%s» внутри correlation_id — %s", (value, outcome) => {
    known = [{ ref: "mcp_token", value }];
    expect(run((tx) => appendEvent(tx, event({ correlationId: `c-1-${value}` })))).toBe(outcome);
  });
});

describe("короткое значение: в записях и идентификаторах не ищется, в тексте заменяется", () => {
  it("событие с ним пишется дословно, вопрос — с заменой", () => {
    known = [{ ref: "mcp_token", value: "th" }];
    expect(run((tx) => appendEvent(tx, event({ payload: { thread_id: "th-1" } })))).toBe("ok");
    expect(st.port.get("SELECT payload_json FROM event")).toEqual({ payload_json: '{"thread_id":"th-1"}' });
    expect(run((tx) => openQuestion(tx, ctx, question({ text: "тред th ждёт" })))).toBe("ok");
    expect(st.port.get("SELECT text FROM question")).toEqual({ text: "тред credential_ref:mcp_token ждёт" });
  });
});

let ids = 0;
const ctx = { now: 5, actor: { kind: "user", id: "u1" }, originNodeId: "n1", correlationId: "c1", newId: () => `q-${++ids}` };
const question = (over: Record<string, unknown>) => ({
  campaign_id: "c1", dedupe_key: "k", text: "Продолжать?", options: [{ id: "a", label: "Да", consequence: "идём" }], blocks: ["t1"], kind: "routine", ...over,
});

describe("вопрос владельцу: dedupe_key и blocks", () => {
  it.each([["dedupe_key", { dedupe_key: "k k" }], ["blocks", { blocks: ["t1", "t/2"] }]])("%s вне формы — invalid_payload, строк нет", (_name, over) => {
    const done = uow.run((tx) => openQuestion(tx, ctx, question(over)));
    expect(done).toEqual({ ok: true, value: { ok: false, code: "invalid_payload" } });
    expect(count("question")).toBe(0);
  });

  it.each([["dedupe_key", { dedupe_key: `k-${C1}` }], ["blocks", { blocks: ["t1", C1] }]])("%s со значением — отказ, в базе ничего", (_name, over) => {
    expect(run((tx) => openQuestion(tx, ctx, question(over)))).toBe("sensitive_payload");
    expect([count("question"), count("event")]).toEqual([0, 0]);
  });
});

describe("решение по коммиту: accepted_in_release", () => {
  const COMMIT = "2".repeat(40);
  const inCommand: Write = { at: 300, actor: { kind: "user", id: "owner-1" }, journal: "command" };
  const decide = (release: string) => {
    let result: unknown;
    const outcome = run((tx) => void (result = recordDecision(tx, {
      componentId: "donor", candidateId: `donor@${COMMIT}`, decisionId: "d1", decision: "ported", analysis: "перенесено", migration: false, acceptedInRelease: release,
    }, inCommand)));
    return { outcome, result };
  };
  beforeEach(() => {
    expect(run((tx) => {
      registerComponent(tx, { id: "donor", sourceUrl: "https://example.test/a.git", subdir: ".", baselineCommit: "1".repeat(40), license: { spdx: "MIT", fileHash: "a".repeat(64) }, importedPaths: [], variant: "mechanism", localPatchesRef: null }, inCommand);
      recordCandidates(tx, { componentId: "donor", commits: [{ commitId: COMMIT, summary: "s" }] }, inCommand);
    })).toBe("ok");
  });

  it("вне формы — отказ по полю", () => {
    expect(decide("1.0 beta").result).toMatchObject({ ok: false, error: { code: "upstream_invalid" } });
    expect(count("upstream_decision")).toBe(0);
  });

  it("со значением — отказ записи; обычная версия проходит", () => {
    expect(decide(`v-${C1}`).outcome).toBe("sensitive_payload");
    expect(count("upstream_decision")).toBe(0);
    expect(decide("1.2.0").result).toMatchObject({ ok: true });
  });

  it("версия сборки с `+` принимается здесь и только здесь", () => {
    expect(decide("1.2.0+3").result).toMatchObject({ ok: true });
    expect(envelope({ correlation_id: "1.2.0+3" })).toEqual({ ok: false, detail: "correlation_id" });
  });
});

// D913: фразы вопросов сверки перечислены литералом; новая фраза в коде либо подстановка в неё требуют решения здесь.
describe("фразы вопросов сверки", () => {
  const root = new URL("../../src/core/orchestration/dispatch/", import.meta.url);
  /** Соседи по каталогу, чьи строки вопросами сверки не являются: текст поручения исполнителю (P3D-10) проходит очистку сам. */
  const NOT_QUESTIONS: readonly string[] = ["assignment-brief.ts", "profile-trial.ts", "profile-trial-runner.ts"];
  /** Русские строковые литералы модулей сверки, кроме текстов ошибок программы; подстановки заменены образцом. */
  const written = (): string[] => readdirSync(root).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !NOT_QUESTIONS.includes(file)).flatMap((file) => {
    const code = readFileSync(new URL(file, root), "utf8").replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "$1")
      .split("\n").filter((line) => !line.includes("InvalidArgument(") && !line.includes("new Error(")).join("\n");
    return (code.match(/"[^"\n]*[а-яё][^"\n]*"|`[^`\n]*[а-яё][^`\n]*`/gi) ?? [])
      .map((literal) => literal.slice(1, -1).replace("${named.notice}", "").replace(/\$\{[^}]*\}/g, "1"));
  });
  /** Хвост вопроса о подделке: дописывается к фразе, числа — сколько тредов показано и сколько всего. */
  const NOTICE = " Показаны не все треды: 1 из 1.";
  const FORGED = "На хосте обнаружен тред, заявляющий этот запуск, но его метаданные не прошли проверку: привязать, считать подделкой или отменить?";

  it("каждая русская строка модулей сверки есть в перечне", () => {
    const found = written();
    expect(found).toHaveLength(9);
    expect(found).toContain(NOTICE);
    expect(found.filter((text) => text !== NOTICE && !isClosedQuestion("code", text, {}))).toEqual([]);
    expect(isClosedQuestion("code", `${FORGED}${NOTICE}`, {})).toBe(true);
  });

  it("ключи каталога и подстановки идентификаторов принимаются, иное — нет", () => {
    for (const text of ["orchestration.reconcile_stuck", "orchestration.thread_gone.not_found", "Возможный дубликат запуска. Проверьте треды: n1:th1, n1:th-2."]) {
      expect(isClosedQuestion("code", text, {})).toBe(true);
    }
    for (const text of ["orchestration.thread_gone.", "orchestration.other", `${FORGED} Показаны не все треды: все из 2.`, `${FORGED} и ещё`]) {
      expect(isClosedQuestion("code", text, {})).toBe(false);
    }
  });
});
