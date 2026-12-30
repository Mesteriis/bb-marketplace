import { vi } from "vitest";
import type { TransportsContext } from "../../src/adapters/bb/imperium-start.ts";
import { pipelineHealth, pipelinePass, startPipelineMonitor } from "../../src/adapters/bb/pipeline-monitor.ts";
import type { UnitOfWork } from "../../src/core/storage/unit-of-work.ts";

export function watchTestDispatcher(uow: UnitOfWork, tick: () => Promise<void>) {
  const context = {
    clock: { now: Date.now }, nodeId: "n1", bootId: "test", reconciled: () => true,
    storage: { uow }, bb: { sdk: { hosts: { list: async () => [] } }, realtime: { publish: vi.fn() } },
  } as unknown as TransportsContext;
  const pass = pipelinePass(Date.now);
  const kick = vi.fn(() => { void pass.run(tick); });
  const stop = startPipelineMonitor(context, pass.read, kick);
  return { kick, stop, health: () => pipelineHealth(context), tick: () => pass.run(tick) };
}
