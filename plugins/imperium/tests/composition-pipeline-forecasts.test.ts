import { afterEach, expect, it, vi } from "vitest";
import { createRustCore } from "../src/adapters/bb/rust-core.ts";
import { createRun, saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { booted, seed, unloadWorlds } from "./support/root-world.ts";

vi.mock("../src/composition/pipeline-forecast-core.ts", async importOriginal => {
  const { createPipelineForecastCore } = await importOriginal<typeof import("../src/composition/pipeline-forecast-core.ts")>();
  return {
    createPipelineForecastCore: (bb: Parameters<typeof createPipelineForecastCore>[0]) =>
      createPipelineForecastCore(bb, () => createRustCore({ artifactPath: "/dev/null/core.wasm" })),
  };
});

afterEach(async () => {
  await unloadWorlds();
  disposeStorageHosts();
});

it("отсутствие wasm прогноза не меняет чтение заявки и такт конвейера", async () => {
  const t = await booted();
  seed(t);
  const by = { actor: "seed", now: 1 };
  expect(t.storage().uow.run(tx => {
    const saved = saveVersion(tx, { id: "forecast", name: "Конвейер прогноза", base_version: 0, definition: {
      stages: [
        { key: "work", title: "Работа", kind: "agent", roles: [{ role: "imperium-developer", model: { provider_id: "claude-code", model_id: "m1" } }],
          permissionMode: "full", parallel: 1, verify: [], waitOwner: false, returns: 0, cardMinutes: 60 },
        { key: "owner", title: "Приёмка", kind: "owner" },
      ], limits: { cards: 10, runHours: 12 },
    } }, by);
    expect(saved).toEqual({ ok: true, version: 1 });
    createRun(tx, { campaign_id: "c1", pipeline_id: "forecast", branch: "imperium/c1" }, by);
  })).toMatchObject({ ok: true });

  const caller = { experimental_caller: { kind: "client" as const } };
  const run = () => t.h.rpc["view.run"]!({ runId: "c1" }, caller);
  const before = await run() as { ok: true; value: Record<string, unknown> };
  expect(before).toMatchObject({ ok: true, value: { run: { runId: "c1", state: "backlog" } } });
  expect(await t.h.rpc["view.forecasts"]!({ runIds: ["c1"], detailRunId: "c1" }, caller)).toMatchObject({
    ok: true, value: { forecasts: [{ runId: "c1", ready: { p50: { status: "unknown" }, p90: { status: "unknown" },
      gaps: [{ code: "forecast_unavailable" }] } }] },
  });
  expect(await t.imperium.tick()).toMatchObject({ errors: [] });
  expect(await run()).toEqual({ ok: true, value: { ...before.value, now: expect.any(Number) } });
});
