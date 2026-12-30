import { afterEach, beforeEach, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { RUN_REQUIREMENTS_EXAMPLES } from "../../../tests/support/requirements-examples.ts";
import { bindAcceptedRequirementSnapshot, markRequirementClaim, offeredRequirementSnapshot, readRequirementFailures, rememberRequirementFailures, readRequirementSnapshot, saveRequirementSnapshot } from "./pipeline-requirement-snapshot.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork } from "./unit-of-work.ts";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => st.close());

it("повтор не создаёт второго снимка, а новый показываемый SHA не читает прежний", () => {
  const view = RUN_REQUIREMENTS_EXAMPLES[1].requirements;
  const saved = { runId: "run", summaryTaskId: "summary", round: 2, checkedHead: view.checkedHead,
    resultHead: view.resultHead, basis: "checked-input", view };
  const uow = createUnitOfWork(st.port, () => null);
  const put = (snapshot: typeof saved) => uow.run((tx) => saveRequirementSnapshot(tx, snapshot, 1));
  expect(put(saved)).toMatchObject({ ok: true, value: true });
  expect(put(saved)).toMatchObject({ ok: true, value: true });
  expect(put({ ...saved, basis: "other-input" })).toMatchObject({ ok: true, value: false });
  expect(st.port.all("SELECT 1 FROM meta WHERE key LIKE 'pipeline:requirement-snapshot:%'")).toHaveLength(1);
  expect(readRequirementSnapshot(st.port, "run", "summary", 2, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"))
    .toMatchObject({ checkedHead: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", basis: "checked-input" });
  expect(readRequirementSnapshot(st.port, "run", "summary", 2, "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee")).toBeUndefined();
});

it("после потери ответа привязка читает исходную команду и сохранённый снимок", () => {
  const view = RUN_REQUIREMENTS_EXAMPLES[1].requirements;
  const uow = createUnitOfWork(st.port, () => null);
  const old = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const fresh = "dddddddddddddddddddddddddddddddddddddddd";
  const saved = { runId: "run", summaryTaskId: "summary", round: 1, checkedHead: view.checkedHead,
    resultHead: old, basis: "checked-input", view };
  expect(uow.run((tx) => {
    tx.run(`INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,round,asked_round,no,created_at,updated_at,created_by)
      VALUES ('summary','run','own','summary',1,1,1,1,1,'seed')`);
    saveRequirementSnapshot(tx, saved, 1);
    markRequirementClaim(tx, "run", old, "decision-1", 1);
  }).ok).toBe(true);
  expect(uow.run((tx) => bindAcceptedRequirementSnapshot(tx, "run", fresh, 2))).toMatchObject({ ok: true, value: false });
  expect(uow.run((tx) => bindAcceptedRequirementSnapshot(tx, "run", old, 3))).toMatchObject({ ok: true, value: true });
  expect(st.port.get("SELECT value FROM meta WHERE key = 'pipeline:requirement-accepted:run'")).toEqual({
    value: '{"commandId":"decision-1","head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","round":1,"taskId":"summary"}',
  });
  st.port.run("UPDATE pipeline_card SET round = 2, asked_round = 2 WHERE task_id = 'summary'");
  expect(offeredRequirementSnapshot(st.port, "run", old)).toBeUndefined();
  expect(offeredRequirementSnapshot(st.port, "run", old, true)?.view).toEqual(view);
  expect(offeredRequirementSnapshot(st.port, "run", fresh, true)).toBeUndefined();
});

it("провал прошлого прогона хранится отдельно от фактов новой основы", () => {
  const view = RUN_REQUIREMENTS_EXAMPLES[1].requirements;
  const uow = createUnitOfWork(st.port, () => null);
  const revision = view.revision;
  expect(uow.run((tx) => rememberRequirementFailures(tx, "run", "checked-input", view, 1)).ok).toBe(true);
  expect(readRequirementFailures(st.port, "run", "checked-input", revision)).toEqual({});
  expect(readRequirementFailures(st.port, "run", "new-input", revision)).toEqual({
    R2: { head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", reason: "negative_verdict",
      observation: "После перезапуска фильтр сброшен.", cardIds: ["work-b"] },
  });
  expect(readRequirementFailures(st.port, "run", "new-input", { ...revision, round: 2 })).toEqual({});
});
