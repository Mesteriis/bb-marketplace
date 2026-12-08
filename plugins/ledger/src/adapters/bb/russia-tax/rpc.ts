// The owner's «Россия и резидентство» RPC; `bb` is already scoped to the archive right.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { russiaTaxRpcSchemas, type CbrRatesView } from "../../../core/russia-tax/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { RussiaTax } from "./service.ts";

export function registerRussiaTax(bb: BbPluginApi, russia: RussiaTax, resolveActor: () => Actor,
  rates: { status(): CbrRatesView; refresh(): Promise<unknown> }) {
  bb.rpc.register(defineRpcContract(russiaTaxRpcSchemas), {
    "russiaTax.year": async ({ year }) => russia.year(resolveActor(), year),
    "russiaTax.rates": async () => {
      resolveActor();
      return rates.status();
    },
    "russiaTax.refreshRates": async () => {
      resolveActor();
      await rates.refresh();
      return rates.status();
    },
  });
}
