// «С прошлого визита» on the server (docs/specs/2026-12-13-ui-since-visit-design.md): what «Обзор» saw is kept in the
// host's key-value rows — never in the plugin's base, so opening the screen writes nothing there — one record an actor.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { Actor } from "../../../core/registry/model.ts";
import { visitState, visitsRpcSchemas, type VisitState } from "../../../core/visits/contract.ts";
import { dismissVisit, openVisit, visitChanges } from "../../../core/visits/model.ts";

export function registerVisits(bb: BbPluginApi, deps: {
  kv: BbPluginApi["storage"]["kv"]; now(): Date;
  /** How many operations the accounts hold: the server's own count, added to what the screen read. */
  operations(): number;
  resolveActor(): Actor;
}) {
  const key = (actor: Actor) => `visits:${actor.id}`;
  /** A stored record that is not a visit (an older shape, a damaged row) is no visit: the next opening starts anew. */
  async function stored(actor: Actor): Promise<VisitState | null> {
    const parsed = visitState.safeParse(await deps.kv.get(key(actor)));
    return parsed.success ? parsed.data : null;
  }
  bb.rpc.register(defineRpcContract(visitsRpcSchemas), {
    "visits.open": async seen => {
      const actor = deps.resolveActor();
      const current = { ...seen, at: deps.now().toISOString(), operations: deps.operations() };
      const next = openVisit(await stored(actor), current);
      await deps.kv.set(key(actor), next);
      return { since: next.baseline?.at ?? null, changes: visitChanges(next.baseline, current) };
    },
    "visits.dismiss": async () => {
      const actor = deps.resolveActor();
      const state = await stored(actor);
      if (state) await deps.kv.set(key(actor), dismissVisit(state));
      return { dismissed: true as const };
    },
  });
}
