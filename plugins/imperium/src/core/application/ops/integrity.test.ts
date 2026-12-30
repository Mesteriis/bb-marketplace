import { factHandler, transitionDefinition } from "./register.ts";
import { expect, it } from "vitest";
import { agent, createOpsKit, type Kit, REAL_FREEZE, PINNED, REAL_ATTEMPTS } from "../../../../tests/support/ops-kit.ts";
import { OperationError } from "../errors.ts";
import { resultReport } from "./report.ts";

const damage = {
  foreign: "UPDATE task SET current_attempt_id='b' WHERE id='x'",
  missing: "UPDATE task SET current_attempt_id='ghost' WHERE id='x'",
  nested: "UPDATE execution_attempt SET assignment_id='as-y' WHERE id='a'",
  dangling: "UPDATE execution_attempt SET assignment_id='ghost' WHERE id='a'",
  assignment: "UPDATE task SET current_assignment_id='as-y' WHERE id='x'",
  absent: "UPDATE task SET current_assignment_id='ghost' WHERE id='x'",
};

type Damage = keyof typeof damage;

/** Задача `x` с завершённой попыткой `a` и чужая `y` с попыткой `b`; `active` — попытка `a` ещё идёт: автор действует от неё. */
function world(active: boolean, phase: string): Kit {
  const k = createOpsKit();
  k.seedCampaign("c1");
  k.seedCampaign("c2", { project_id: "p2" });
  k.seedTask("x", { phase });
  k.seedTask("y", { campaign_id: "c2", project_id: "p2" });
  k.seedAttempt("y", "b", "running");
  k.seedAttempt("x", "a", active ? "running" : "finished", { fenceAttempt: 7 });
  return k;
}

/** Ссылки повреждены так, что у попытки `a` нет действующего назначения: основания агенту она не даёт. */
const noBasis = (kind: string, source: string): boolean => source === "author" && (kind === "nested" || kind === "dangling");

for (const [name, payload, code, source] of [
  ["task.transition", { to: "review" }, "attempt_mismatch", "author"],
  ["result.report", { result: "pass" }, "attempt_mismatch", "author"],
  ["task.transition", { to: "work" }, "attempt_not_creatable", "task"],
  ["task.cancel", {}, "scope_mismatch", "task"],
] as const) {
  for (const [kind, sql] of Object.entries(damage)) {
    // Несуществующая попытка через `execute` непредставима: защита обработчика проверяется прямым вызовом ниже.
    if (source === "author" && ["assignment", "absent", "missing"].includes(kind)) continue;
    it([name, JSON.stringify(payload), kind].join(" "), () => {
      const k = world(source === "author", source === "task" && name === "task.transition" ? "review" : "work");
      try {
        const foreign = source === "author" && kind === "foreign";
        if (!foreign) k.st.port.run(sql);
        // Автор действует от попытки `a` либо чужой `b`; в остальных случаях агент посторонний — от служебной задачи.
        const actor = source === "author" ? { ...agent("dev"), attempt_id: foreign ? "b" : "a" } : agent("dev");
        k.seat(actor);
        const snapshot = () => ["task", "assignment", "execution_attempt"].map(t => k.rows("SELECT * FROM " + t));
        const before = snapshot();
        const r = k.execute(name, { actor, scope: { task: "x", project: "p1" }, payload });
        expect(r).toMatchObject({ status: "rejected", error: { code: noBasis(kind, source) ? "permission_denied" : code, retryable: false }, entity_refs: [] });
        expect(snapshot()).toEqual(before);
        expect(["command_log", "event", "evidence", "outbox"].map(t => k.rows("SELECT * FROM " + t).length)).toEqual([1, 0, 0, 0]);
      } finally {
        k.close();
      }
    });
  }
}

/** Защита обработчика от попытки, не принадлежащей задаче: через `execute` такого субъекта установить нельзя. */
for (const [name, handler, payload] of [
  // Право по факту (P3B-13) дано: проверяется защита подготовки от чужой попытки.
  ["task.transition", factHandler(transitionDefinition({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED, authorize: () => ({ allowed: true }) }), "task.update"), { to: "review" }],
  ["result.report", resultReport(), { result: "pass" }],
] as const) {
  for (const [kind, attemptId] of [["missing", "ghost"], ["nested", "a"], ["dangling", "a"]] as const) {
    it([name, "прямой вызов обработчика", kind satisfies Damage].join(" "), () => {
      const k = world(false, "work");
      try {
        if (kind !== "missing") k.st.port.run(damage[kind]);
        const actor = { ...agent("dev"), attempt_id: attemptId };
        const envelope = { name, scope: { task: "x", project: "p1" }, payload, actor, issued_at: 1, command_id: "c", correlation_id: "r" };
        const refusal = k.uow.run((tx) => {
          const ctx = { tx, actor, now: 1, checkRev() {}, newId: () => "new", attemptId, allowsTarget: () => true, envelope };
          try {
            handler(ctx);
          } catch (error) {
            if (error instanceof OperationError) return error.body;
            throw error;
          }
          return undefined;
        });
        expect(refusal).toMatchObject({ ok: true, value: { code: "attempt_mismatch", retryable: false } });
      } finally {
        k.close();
      }
    });
  }
}
