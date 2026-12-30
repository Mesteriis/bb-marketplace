// P3B-07: композиция прогноза — операции в реестре приложения и транспортные регистрации с разрешателями субъекта.
import { afterEach, beforeEach, expect, it } from "vitest";
import { composeApplication } from "../src/composition/application.ts";
import { composeForecast } from "../src/composition/forecast.ts";
import { authorizeWithGuard } from "../src/core/application/ops/register.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createOpsKit, describedTransport, OPEN_LAYERS, OWNER, type Kit } from "./support/ops-kit.ts";

let kit: Kit;
beforeEach(() => {
  kit = createOpsKit();
  const defs = MIGRATION_DEFS;
  expect(runMigrations({ holdBreaking: false, port: kit.st.port, host: kit.st.host, defs, now: () => 0 }).ok).toBe(true);
  kit.seedCampaign("c1");
  kit.seedTask("x");
});
afterEach(() => kit.close());

function compose(resolvers: boolean) {
  let n = 0;
  const newId = () => "01930000-0000-7000-8005-" + String(++n).padStart(12, "0");
  const app = composeApplication({
    boundary: kit.subjects.boundary, ownerProof: kit.subjects.ownerProof,
    uow: kit.uow, originNodeId: "node-1", now: () => 5, newId, reportPersistFailure: () => undefined,
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  });
  const tools: any[] = [];
  const methods: string[] = [];
  // Разрешатели отдают описание субъекта, в `execute` уходит свидетельство по нему.
  const described = describedTransport(kit.evidence, app.application);
  composeForecast({
    registerOperation: app.registerOperation,
    operations: { originNodeId: "node-1", authorize: authorizeWithGuard(app.permissions.forExecute) },
    bb: {
      agents: { registerTool: (tool: unknown) => void tools.push(tool) },
      rpc: { register: (contract: object) => void methods.push(...Object.keys(contract)) },
    } as never,
    transport: { application: described.application, read: (fn) => kit.uow.read(fn), now: () => 5, newCommandId: newId },
    ...(resolvers ? { resolveToolActor: () => described.resolve(OWNER), resolveRpcActor: () => described.resolve(OWNER) } : ({} as never)),
  });
  app.ready();
  return { tools, methods };
}

const INPUT = { task_id: "x", plan_rev: 0, expected_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false };

it("с разрешателями: операции в реестре, инструмент пишет через настоящий guard", async () => {
  const { tools, methods } = compose(true);
  expect(tools.map((t) => t.name)).toEqual(["imperium_estimate_set", "imperium_estimate_get"]);
  expect(methods).toEqual(["taskEstimateSet", "taskEstimateGet"]);
  expect(JSON.parse(await tools[0].execute(INPUT, { threadId: "t", projectId: "p" }))).toMatchObject({ status: "ok", new_rev: 1 });
  expect(kit.rows("SELECT given_by_kind FROM task_estimate")).toEqual([{ given_by_kind: "owner" }]);
});

it("без разрешателей транспорты не регистрируются", () => {
  expect(compose(false)).toEqual({ tools: [], methods: [] });
});
