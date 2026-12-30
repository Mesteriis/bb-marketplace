import { addCard, createRun, patchCard, saveVersion, startRun } from "../../src/core/orchestration/pipeline/store.ts";
import { appendEvent } from "../../src/core/storage/journal.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createUnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import { seedLaunchWorld } from "./launch-world.ts";
import { createTestStorage } from "./sqlite-port.ts";

export function forecastWorld(now = 1, commonPace = false) {
  const st = createTestStorage();
  const result = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 1 });
  if (!result.ok) throw new Error("Миграции стенда не применились");
  const uow = createUnitOfWork(st.port, () => null);
  const by = { actor: "seed", now };
  const roles = [{ role: "Бригадир", model: { provider_id: "codex", model_id: "test-model" } }];
  const common = { roles, permissionMode: "full", parallel: 20, verify: [], waitOwner: false, returns: 1, cardMinutes: 60 } as const;
  const verify = Array.from({ length: commonPace ? 5 : 1 }, () =>
    ({ kind: "agent" as const, role: "Ревью", model: { ...roles[0]!.model, model_id: "review" } }));
  const put = uow.run(tx => {
    seedLaunchWorld(tx);
    tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1','Стенд',1,1,'seed')");
    const saved = saveVersion(tx, { id: "forecast", name: "Конвейер", base_version: 0, definition: {
      stages: [
        { ...common, key: "plan", kind: "plan", title: "План", produces: "docs/imperium/{run}/PLAN.md" },
        { ...common, key: "build", kind: "fanout", title: "Работа", verify },
        { key: "end", kind: "owner", title: "Итог", produces: "docs/imperium/{run}/RESULT.md" },
      ], limits: { cards: 500, runHours: 12 },
    } }, by);
    if (!saved.ok) throw new Error(`Определение стенда не сохранено: ${JSON.stringify(saved)}`);
    createRun(tx, { campaign_id: "c1", pipeline_id: "forecast", branch: "imperium/c1" }, by);
    if (!startRun(tx, "c1", by)) throw new Error("Заявка стенда не запустилась");
  });
  if (!put.ok) throw new Error("Не собран стенд прогноза");

  function plan(count: number, together = false): void {
    const saved = uow.run(tx => {
      const byCard = (taskId: string, phase: string) => tx.run(
        "INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, ?, 'runnable', 1, ?, ?, 'seed')",
        [taskId, taskId, phase, now, now],
      );
      const base = { campaign_id: "c1", kind: "work", subject_task_id: null, step: null, round: 1,
        role: null, label: null, what: null, commands: null } as const;
      byCard("plan-1", "accepted");
      addCard(tx, { ...base, task_id: "plan-1", plan_key: null, stage_key: "plan" }, by);
      tx.run("INSERT INTO acceptance (id, task_id, by_identity, result, created_at, updated_at, created_by) VALUES ('acc-plan', 'plan-1', 'owner', 'accepted', ?, ?, 'seed')", [now, now]);
      const cards = Array.from({ length: count }, (_, i) => ({
        key: `work-${i}`, after: !together && i > 0 ? [`work-${i - 1}`] : [],
        title: "Работа", what: "Тест", role: null, label: null, commands: [],
        estimate: { author: commonPace ? [60, 120, 300] as const : [98, 98, 98] as const,
          verify: verify.map(() => [1, 1, 1] as const), finish: [1, 1, 1] as const },
      }));
      patchCard(tx, "plan-1", { plan_round: 1, plan: { ok: true, cards } }, by);
      for (const card of cards) {
        byCard(card.key, "ready");
        addCard(tx, { ...base, task_id: card.key, plan_key: card.key, stage_key: "build" }, by);
      }
      tx.run("UPDATE pipeline_run SET stage_key = 'build' WHERE campaign_id = 'c1'");
      appendEvent(tx, { id: "estimate", originNodeId: "n1", confidence: "observed", sourceTs: now, receivedTs: now,
        actor: { kind: "agent", id: "lead" }, action: "pipeline.plan_estimated", result: "ok", correlationId: "c1",
        entityRefs: [{ type: "task", id: "plan-1", rev: 1 }], payload: {
          runId: "c1", stage_key: "plan", planTaskId: "plan-1", planRound: 1, role: "lead", author: "Техлид",
          cards: cards.map(card => ({ planPosition: card.key, estimate: card.estimate })),
        },
      });
    });
    if (!saved.ok) throw new Error("План стенда не сохранён");
  }
  return { st, uow, plan };
}
