// The forecast RPC; `bb` is already scoped to the owner's archive right. Reads only.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { forecastRpcSchemas } from "../../../core/forecast/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { Forecast } from "./service.ts";

export function registerForecast(bb: BbPluginApi, forecast: Forecast, resolveActor: () => Actor) {
  bb.rpc.register(defineRpcContract(forecastRpcSchemas), {
    "forecast.view": ({ scenario }) => {
      resolveActor();
      return forecast.view(scenario);
    },
    "forecast.card": () => {
      resolveActor();
      return forecast.card();
    },
  });
}
