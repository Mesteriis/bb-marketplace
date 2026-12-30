// Композиция прогноза (P3B-07; дополняет P3B-08). Только регистрации (ADR-0007 п.3): операции оценки в реестре приложения и
// транспорты адаптера BB. Разрешателей субъекта даёт P3C-06; строку в server.ts добавляет интегратор.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { TransportsContext } from "../adapters/bb/imperium-start.ts";
import { createPipelineForecastCore } from "./pipeline-forecast-core.ts";
import { createPipelineForecastService } from "../core/application/forecast/pipeline-service.ts";
import {
  registerEstimateRpc, registerEstimateTools, type EstimateTransportDeps, type ResolveRpcActor, type ResolveToolActor,
} from "../adapters/bb/forecast-estimates.ts";
import { createEstimateOperations, type EstimateDeps } from "../core/application/forecast/estimate-ops.ts";
import { registerCatalogOperations, type OperationRegistrar } from "../core/application/ops/register.ts";

export interface ForecastCompositionDeps {
  readonly registerOperation: OperationRegistrar["registerOperation"];
  readonly operations: EstimateDeps;
  readonly bb: Pick<BbPluginApi, "agents" | "rpc">;
  readonly transport: EstimateTransportDeps;
  readonly resolveToolActor: ResolveToolActor;
  readonly resolveRpcActor: ResolveRpcActor;
}

export function composeForecast(deps: ForecastCompositionDeps): void {
  registerCatalogOperations(deps, createEstimateOperations(deps.operations));
  registerEstimateTools(deps.bb.agents, deps.transport, deps.resolveToolActor);
  registerEstimateRpc(deps.bb.rpc, deps.transport, deps.resolveRpcActor);
}

export function pipelineForecastReader(context: TransportsContext) {
  return createPipelineForecastService({
    uow: context.storage.uow, now: context.clock.now, stopping: context.stopping,
    schedule: createPipelineForecastCore(context.bb),
  }).read;
}
