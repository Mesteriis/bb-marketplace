// К6 (T1575): участок конвейера в корне. Только связывание: такты и порты — в адаптере, шаг и его исполнение — в ядре.
import type { Participant } from "../adapters/bb/imperium-start.ts";
import { pipelineTicks, type PipelineSchedule } from "../adapters/bb/pipeline-ticks.ts";
import { pipelineQualityPort } from "../adapters/bb/pipeline-quality-port.ts";
import { decidePipelineQuality } from "../core/quality/pipeline-quality.ts";
import { composeCapabilities } from "./application.ts";
import { checkPrepare } from "./checks.ts";
import { graphCore } from "./graph-core.ts";
import { launchPrepare, pinExecutor } from "./launch.ts";
import { orchestrationCore } from "./orchestration-core.ts";
import { introductionRecord, schemeInspection } from "./pipeline-introduction.ts";
import { pipelineAccept } from "./pipeline-accept.ts";
import { createPipelineForecastCore } from "./pipeline-forecast-core.ts";

export function createPipelineSection(schedule?: PipelineSchedule): Participant {
  return {
    section: "pipeline",
    // Пуск и проверка читают хост до транзакции: их маршруты те же, что у транспортов.
    transports: pipelineTicks(
      { "attempt.start": launchPrepare.execute, "check.run": checkPrepare.execute },
      (boundary) => composeCapabilities(boundary).pipeline,
      graphCore.port,
      pinExecutor,
      pipelineAccept.sweep,
      orchestrationCore.recheckSends,
      (context, issue, signal) => pipelineQualityPort(context, issue, graphCore.quality,
        (step, measured, history) => decidePipelineQuality(graphCore.quality, step, measured, history), signal),
      schedule,
      context => createPipelineForecastCore(context.bb),
      introductionRecord,
      schemeInspection,
    ),
  };
}

export const pipelineSection = createPipelineSection();
