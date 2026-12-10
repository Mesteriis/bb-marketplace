// The owner's «Россия и резидентство» RPC; `bb` is already scoped to the archive right.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { russiaTaxRpcSchemas, type CbrRatesView, type EurRateToday } from "../../../core/russia-tax/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { CbrHistoryView } from "./cbr-history.ts";
import type { RussiaTax } from "./service.ts";

export function registerRussiaTax(bb: BbPluginApi, russia: RussiaTax, resolveActor: () => Actor,
  rates: { status(): CbrRatesView; refresh(): Promise<unknown> }, history: { status(): CbrHistoryView; refresh(): Promise<unknown>; latest(): EurRateToday }) {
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
    "russiaTax.cbrHistory": async () => {
      resolveActor();
      return history.status();
    },
    "russiaTax.refreshCbrHistory": async () => {
      resolveActor();
      await history.refresh();
      return history.status();
    },
    "russiaTax.eurRateToday": async () => {
      resolveActor();
      return history.latest();
    },
  });
}
