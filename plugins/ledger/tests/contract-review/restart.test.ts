// A restart of the plugin at every step of a run (review 1 of L1, runner.ts:234): a second runner opens over the same
// database, as the plugin does after a restart. Nothing waits for a request's lifetime: a run without a live thread goes
// on from its step (queued, assessing → back to the queue, reviewing → the reviewer is started again) and the queue moves.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createReviewRunner, type RunnerDeps } from "../../src/adapters/bb/contract-review/runner.ts";
import { openContractReviewStore } from "../../src/adapters/bb/contract-review/store.ts";
import { honestAssessment, servicesText } from "./fixtures.ts";

const projectId = "proj-review";
const sha = (n: number) => String(n).repeat(64).slice(0, 64);

/** One process of the plugin: its runner over the shared database; `hang` — BB never answers its thread starts. */
function process(db: DatabaseSync, spawned: { id: string; role: string; requestId: string }[], hang = false,
  threadState?: RunnerDeps["threadState"]) {
  const store = openContractReviewStore(db as never);
  const deps: RunnerDeps = {
    db: db as never, store,
    latestFile: contractId => ({ id: `file-${contractId}`, name: `${contractId}.docx`, sha256: sha(Number(contractId.slice(1))) }),
    readFile: () => new Uint8Array(),
    extract: async () => ({ kind: "lines", lines: servicesText.split("\n") }),
    profile: () => ({ ownerRole: "provider", counterpartyKind: "company" }),
    agentProject: async () => projectId,
    probe: async () => ({ ok: true }),
    spawn: request => hang ? new Promise(() => undefined) : Promise.resolve().then(() => {
      const meta = request.pluginMetadata.contractReview as { role: string; requestId: string };
      const id = `thread-${spawned.length + 1}`;
      spawned.push({ id, role: meta.role, requestId: meta.requestId });
      return { threadId: id };
    }),
    stop: async () => undefined,
    threadState,
    delay: () => new Promise(() => undefined),
    now: () => new Date("2026-12-06T10:00:00Z"),
  };
  return { store, runner: createReviewRunner(deps) };
}
const status = (db: DatabaseSync, contractId: string) =>
  (db.prepare("SELECT json_extract(body, '$.status') AS status FROM ledger_contract_review_runs WHERE contract_id=? ORDER BY queued_at DESC, rowid DESC LIMIT 1")
    .get(contractId) as { status: string } | undefined)?.status;

async function settle(runner: ReturnType<typeof process>["runner"]) {
  for (let i = 0; i < 5; i++) {
    await runner.settled();
    await new Promise(resolve => setImmediate(resolve));
  }
}

test("перезапуск на каждом шаге: очередь, оценщик без треда, оценщик с тредом, проверяющий без треда, проверяющий с тредом", async () => {
  const db = new DatabaseSync(":memory:");
  const spawned: { id: string; role: string; requestId: string }[] = [];

  // Step 1: queued while the first process hangs on BB — the run is «assessing» without a thread when it dies.
  const first = process(db, spawned, true);
  first.runner.enqueue("c1", "upload");
  first.runner.enqueue("c2", "upload");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([status(db, "c1"), status(db, "c2")], ["assessing", "queued"]);

  // Restart: the started run without a thread goes back to the queue and starts again; c2 still waits.
  const second = process(db, spawned);
  await settle(second.runner);
  assert.deepEqual(spawned.map(row => row.role), ["assessor"]);
  assert.deepEqual([status(db, "c1"), status(db, "c2")], ["assessing", "queued"]);

  // Step 2: restart while the assessor's thread lives — the run stays, the new process takes its answer.
  const third = process(db, spawned, true);
  await settle(third.runner);
  assert.equal(spawned.length, 1);
  const accepted = await third.runner.submitAssessment({ threadId: spawned[0].id, projectId }, honestAssessment(spawned[0].requestId));
  assert.equal(accepted.ok, true);
  await new Promise(resolve => setImmediate(resolve));
  // The reviewer's start hangs in this process: «reviewing» without a reviewer thread when it dies.
  assert.equal(status(db, "c1"), "reviewing");
  assert.equal(spawned.length, 1);

  // Step 3: restart — the reviewer starts again at once (not after the request's lifetime).
  const fourth = process(db, spawned);
  await settle(fourth.runner);
  assert.deepEqual(spawned.map(row => row.role), ["assessor", "reviewer"]);
  assert.equal(status(db, "c1"), "reviewing");

  // Step 4: restart while the reviewer's thread lives — the run stays, the new process takes the verdicts; the queue moves.
  const fifth = process(db, spawned);
  await settle(fifth.runner);
  assert.equal(spawned.length, 2);
  const verdicts = await fifth.runner.submitReview({ threadId: spawned[1].id, projectId }, { requestId: spawned[1].requestId,
    verdicts: [{ itemId: "risk-1", verdict: "confirm", note: "Да." }] });
  assert.equal(verdicts.ok, true);
  await settle(fifth.runner);
  assert.equal(status(db, "c1"), "done");
  assert.deepEqual(spawned.map(row => row.role), ["assessor", "reviewer", "assessor"]);
  assert.equal(status(db, "c2"), "assessing");
  assert.ok(fifth.store.journal().some(row => row.action === "contractReview.resume"));
});

test("перезапуск в «проверяется» без оценки или текста — честный сбой с «Повторить», очередь не стоит", async () => {
  const db = new DatabaseSync(":memory:");
  const spawned: { id: string; role: string; requestId: string }[] = [];
  const first = process(db, spawned);
  first.runner.enqueue("c1", "upload");
  await settle(first.runner);
  await first.runner.submitAssessment({ threadId: spawned[0].id, projectId }, honestAssessment(spawned[0].requestId));
  await settle(first.runner);
  first.runner.enqueue("c2", "upload");
  // The reviewer thread never bound and the masked text lost (a damaged row): the run cannot go on.
  db.exec("UPDATE ledger_contract_review_runs SET body=json_set(body, '$.reviewer.threadId', NULL) WHERE contract_id='c1'");
  db.exec("DELETE FROM ledger_contract_review_texts");
  const second = process(db, spawned);
  await settle(second.runner);
  assert.equal(status(db, "c1"), "failed");
  assert.equal(second.runner.isFailed(second.store.runs("c1")[0]), true);
  assert.equal(status(db, "c2"), "assessing");
});

test("проверка 2: тред, закончившийся, пока плагин был выключен, не держит очередь — при старте его конец читается сразу", async () => {
  const db = new DatabaseSync(":memory:");
  const spawned: { id: string; role: string; requestId: string }[] = [];
  const first = process(db, spawned);
  first.runner.enqueue("c1", "upload");
  first.runner.enqueue("c2", "upload");
  await settle(first.runner);
  assert.deepEqual([status(db, "c1"), status(db, "c2")], ["assessing", "queued"]);
  // The plugin was off while the assessor's thread went idle without an answer; BB says so at the start.
  const second = process(db, spawned, false, async threadId => threadId === spawned[0].id ? "ended" : "working");
  await settle(second.runner);
  assert.equal(status(db, "c1"), "failed");
  assert.match(second.store.runs("c1")[0].notes.join(" "), /Тред оценщика завершил работу, не сдав оценку/u);
  assert.equal(status(db, "c2"), "assessing");
  // A thread BB still runs stays bound.
  const third = process(db, spawned, false, async () => "working");
  await settle(third.runner);
  assert.equal(status(db, "c2"), "assessing");
});
