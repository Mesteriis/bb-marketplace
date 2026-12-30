import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { SchedulePipeline } from "../core/ports/pipeline-forecast.ts";
import { createRustCore } from "../adapters/bb/rust-core.ts";

/** У прогноза свой экземпляр wasm. Трап или отсутствие файла не меняют ядро выдачи. */
export function createPipelineForecastCore(bb: Pick<BbPluginApi, "onDispose">, create = createRustCore): SchedulePipeline {
  const core = create();
  bb.onDispose(() => core.dispose());
  let starting: Promise<void> | undefined;
  return async input => {
    await (starting ??= core.start());
    return core.call("forecast_pipeline", input);
  };
}
