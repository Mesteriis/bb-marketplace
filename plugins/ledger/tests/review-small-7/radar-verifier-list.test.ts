// Small slice 7, items 11 and 13 (review of the personal workspace, H1 and H4), the radar's move to the verifier:
// - 11: the list for the verifier is read after BB names the personal project, not before — a batch of the same researcher
//   accepted while Ledger waits for BB reaches the verifier too;
// - 13: when BB names no personal project the run finishes with «BB не назвал личный проект», no thread is started.
// The window opens only on a first uncached call — after a restart of the plugin: a second runner over the same database.
// Synthetic data only.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createRadarRunner, type RunnerDeps } from "../../src/adapters/bb/radar/runner.ts";
import { openRadarStore } from "../../src/adapters/bb/radar/store.ts";
import { boe, lowValueLaw } from "../radar/fixture.ts";

const projectId = "personal-1";
type Spawned = { id: string; role: string; requestId: string; prompt: string; projectId: string };

function plugin(db: DatabaseSync, spawned: Spawned[], agentProject: () => Promise<string | null>) {
  let id = 0;
  const deps: RunnerDeps = {
    db: db as never, store: openRadarStore(db as never), agentProject,
    spawn: async request => {
      const thread = `thread-${spawned.length + 1}`;
      spawned.push({ id: thread, role: request.role, requestId: request.requestId, prompt: request.prompt, projectId: request.projectId });
      return { threadId: thread };
    },
    stop: async () => undefined, delay: () => new Promise(() => undefined), now: () => new Date("2026-12-15T10:00:00Z"),
    push: async () => undefined, catalog: () => [], newId: () => `id-${++id}-${spawned.length}`,
  };
  return createRadarRunner(deps);
}
const first = lowValueLaw();
const second = lowValueLaw({ title: "Вторая находка (синтетика)", sources: [boe("BOE-A-2026-90077")] });

async function researching(db: DatabaseSync, spawned: Spawned[]) {
  await plugin(db, spawned, async () => projectId).start("manual");
  assert.deepEqual(spawned.map(row => [row.role, row.projectId]), [["researcher", projectId]]);
  return { requestId: spawned[0].requestId, context: { threadId: spawned[0].id, projectId } };
}

test("п. 11: пачка, принятая, пока Ledger ждёт личный проект от BB, попадает к проверяющему", async () => {
  const db = new DatabaseSync(":memory:");
  const spawned: Spawned[] = [];
  const { requestId, context } = await researching(db, spawned);
  // A restart: the new process has not asked BB yet; BB answers when the test lets it.
  let answer!: (value: string) => void;
  const restarted = plugin(db, spawned, () => new Promise(resolve => { answer = resolve; }));
  const final = restarted.submitFindings(context, { requestId, findings: [first], final: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.match((await restarted.submitFindings(context, { requestId, findings: [second], final: false })).text, /^Принято 1/u);
  answer(projectId);
  await final;
  const verifier = spawned.find(row => row.role === "verifier")!;
  // Was: the verifier's task held the first finding only.
  assert.deepEqual([first.title, second.title].map(title => verifier.prompt.includes(title)), [true, true]);
});

test("п. 13: BB не назвал личный проект — прогон закончен с заметкой, проверяющий не запускается", async () => {
  const db = new DatabaseSync(":memory:");
  const spawned: Spawned[] = [];
  const { requestId, context } = await researching(db, spawned);
  const restarted = plugin(db, spawned, async () => null);
  await restarted.submitFindings(context, { requestId, findings: [first], final: true });
  // Was: the verifier started in the researcher's project.
  assert.deepEqual(spawned.map(row => row.role), ["researcher"]);
  const run = openRadarStore(db as never).runs()[0];
  assert.deepEqual([run.status, run.notes.at(-1)],
    ["not_configured", "BB не назвал личный проект: треды агентов Ledger открываются только в нём, без рабочей копии репозитория."]);
});
