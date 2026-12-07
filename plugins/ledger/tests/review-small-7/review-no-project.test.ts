// Small slice 7, item 13 (review of the personal workspace, H4), the contract review: when BB names no personal project the
// reviewer is not started (no try in the assessor's project, which BB refuses with 400). The run finishes «done» with the
// assessment kept and the review missing, and says why. Both paths: the assessment accepted, and a restart in «reviewing».
// Synthetic data only.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createReviewRunner, type RunnerDeps } from "../../src/adapters/bb/contract-review/runner.ts";
import { openContractReviewStore } from "../../src/adapters/bb/contract-review/store.ts";
import { honestAssessment, servicesText } from "../contract-review/fixtures.ts";

const projectId = "personal-1";
const sha = (n: number) => String(n).repeat(64).slice(0, 64);
const note = "BB не назвал личный проект: треды агентов Ledger открываются только в нём, без рабочей копии репозитория. Проверка не состоялась.";
type Spawned = { id: string; role: string; requestId: string };

function plugin(db: DatabaseSync, spawned: Spawned[], project: string | null, hang = false) {
  const store = openContractReviewStore(db as never);
  const deps: RunnerDeps = {
    db: db as never, store,
    latestFile: contractId => ({ id: `file-${contractId}`, name: `${contractId}.docx`, sha256: sha(Number(contractId.slice(1))) }),
    readFile: () => new Uint8Array(),
    extract: async () => ({ kind: "lines", lines: servicesText.split("\n") }),
    profile: () => ({ ownerRole: "provider", counterpartyKind: "company" }),
    agentProject: async () => project,
    probe: async () => ({ ok: true }),
    spawn: request => hang ? new Promise(() => undefined) : Promise.resolve().then(() => {
      const meta = request.pluginMetadata.contractReview as { role: string; requestId: string };
      spawned.push({ id: `thread-${spawned.length + 1}`, role: meta.role, requestId: meta.requestId });
      return { threadId: `thread-${spawned.length}` };
    }),
    stop: async () => undefined,
    delay: () => new Promise(() => undefined),
    now: () => new Date("2026-12-06T10:00:00Z"),
  };
  return { store, runner: createReviewRunner(deps) };
}
async function settle(runner: ReturnType<typeof plugin>["runner"]) {
  for (let i = 0; i < 5; i++) {
    await runner.settled();
    await new Promise(resolve => setImmediate(resolve));
  }
}
const run = (db: DatabaseSync) => JSON.parse(String((db.prepare("SELECT body FROM ledger_contract_review_runs WHERE contract_id='c1'").get() as { body: string }).body));
const outcome = (db: DatabaseSync, spawned: Spawned[]) => {
  const body = run(db);
  return { roles: spawned.map(row => row.role), status: body.status, reviewMissing: body.reviewMissing, note: body.notes.at(-1), assessment: Boolean(body.assessmentId) };
};
const want = { roles: ["assessor"], status: "done", reviewMissing: true, note, assessment: true };

test("оценка принята, BB не назвал личный проект: проверяющий не запускается, прогон «готово, проверка не состоялась»", async () => {
  const db = new DatabaseSync(":memory:");
  const spawned: Spawned[] = [];
  const first = plugin(db, spawned, projectId);
  first.runner.enqueue("c1", "upload");
  await settle(first.runner);
  const restarted = plugin(db, spawned, null);
  await settle(restarted.runner);
  assert.equal((await restarted.runner.submitAssessment({ threadId: spawned[0].id, projectId }, honestAssessment(spawned[0].requestId))).ok, true);
  await settle(restarted.runner);
  // Was: the reviewer started in the assessor's project.
  assert.deepEqual(outcome(db, spawned), want);
});

test("перезапуск в «проверяется» без треда, BB не назвал личный проект: то же — без попытки запуска", async () => {
  const db = new DatabaseSync(":memory:");
  const spawned: Spawned[] = [];
  const first = plugin(db, spawned, projectId);
  first.runner.enqueue("c1", "upload");
  await settle(first.runner);
  // The reviewer's start hangs: «reviewing» without its thread when the process dies.
  const hanging = plugin(db, spawned, projectId, true);
  await settle(hanging.runner);
  await hanging.runner.submitAssessment({ threadId: spawned[0].id, projectId }, honestAssessment(spawned[0].requestId));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run(db).status, "reviewing");
  const restarted = plugin(db, spawned, null);
  await settle(restarted.runner);
  assert.deepEqual(outcome(db, spawned), want);
});
