// P6A-12 (11а): событие с действием `task.assign` доказывает поручение, поэтому в `src/` его пишет только `execute`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createApplication } from "../src/core/application/execute.ts";
import { replacePipelineAssignment } from "../src/core/application/ops/task.ts";
import { createOperationRegistry } from "../src/core/application/registry.ts";
import { ownerChannel } from "./support/ops-kit.ts";
import { createEnv, envelope } from "./support/assurance-kit.ts";
import { seedAssignedTask, seedLaunchWorld, seedRevision } from "./support/launch-world.ts";

const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  if (entry.isDirectory()) return sources(path);
  return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
});

it("событие task.assign пишет один модуль, и его вызывает только execute", () => {
  const files = sources("src").map((file) => ({ file, source: readFileSync(file, "utf8") }));
  const writers = files.filter(({ source }) => source.includes("appendEvent("));
  expect(writers.map(({ file }) => file)).toContain("src/core/application/execute.ts");
  expect(writers.filter(({ source }) => /["'`]task\.assign["'`]/.test(source)).map(({ file }) => file)).toEqual([
    "src/core/application/assignment-event.ts",
  ]);
  expect(files.filter(({ source }) => /\brecordAssignmentEvent\b/.test(source)).map(({ file }) => file).sort()).toEqual([
    "src/core/application/assignment-event.ts", "src/core/application/execute.ts",
  ]);
});

it("замена назначения сохраняет событие с поручением проверки в execute и не повторяет его", () => {
  const env = createEnv();
  try {
    expect(env.uow.run((tx) => {
      seedLaunchWorld(tx);
      seedRevision(tx, { id: "pr2" });
      seedAssignedTask(tx, { task: "subject", assignment: "as-subject" });
    }).ok).toBe(true);
    const owner = ownerChannel();
    const registry = createOperationRegistry();
    registry.registerOperation("pipeline.run.repeat", (ctx) => {
      const assignmentEvent = replacePipelineAssignment(ctx, "t1", "pr2", ["subject"]);
      return { entityRefs: assignmentEvent.entityRefs, assignmentEvents: [assignmentEvent] };
    }, "campaign.create");
    const app = createApplication({
      uow: env.uow, registry, guard: () => ({ allowed: true }), originNodeId: "n1",
      now: () => 1_000, newId: env.newId, reportPersistFailure: () => undefined, boundary: owner.boundary,
    });
    const command = envelope({
      name: "pipeline.run.repeat", scope: { campaign: "c1" }, payload: {}, correlation_id: "replacement",
    });
    const response = app.execute(command, owner.panel());
    expect(response.status).toBe("ok");
    expect(app.execute(command, owner.panel())).toEqual(response);
    const events = env.st.port.all<{ action: string; payload_json: string | null }>(
      "SELECT action, payload_json FROM event WHERE correlation_id = 'replacement' ORDER BY origin_seq",
    );
    expect(events.map((event) => event.action)).toEqual(["task.assign", "pipeline.run.repeat"]);
    expect(JSON.parse(events[0]!.payload_json!)).toMatchObject({
      profile_revision_id: "pr2", review_tasks: ["subject"], superseded_assignment_id: "as1",
    });
  } finally {
    env.st.close();
  }
});
