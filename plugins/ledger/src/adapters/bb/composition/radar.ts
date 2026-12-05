// «Фискальный радар» wired to BB: agents' threads by `threads.spawn` (provider and model from the radar's settings),
// their end by thread events, urgent findings through the push-notifications plugin, the hourly schedule tick, the
// owner's radar.* RPC and the thresholds of «IRPF» as the way to a rule version.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Actor } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import { createRadarOwner, type ThresholdVersions } from "../radar/owner.ts";
import { registerRadarRpc } from "../radar/rpc.ts";
import { createRadarRunner } from "../radar/runner.ts";
import { ruleCatalog } from "../../../core/radar/catalog.ts";
import { openRadarStore } from "../radar/store.ts";
import { registerRadarTools } from "../radar/tools.ts";
import type { AgentToolSelection } from "./agent-tools.ts";

/** Every hour; the run itself starts on the day and hour of the settings (Madrid). */
export const radarWatchSchedule = "0 * * * *";
const pushed = z.object({ ok: z.literal(true), channels: z.array(z.string()) });

export function openRadar(bb: BbPluginApi, owner: BbPluginApi, deps: { db: ImportDatabase; thresholds: ThresholdVersions;
  agentTools: AgentToolSelection; resolveActor: () => Actor }) {
  const store = openRadarStore(deps.db);
  const runner = createRadarRunner({
    db: deps.db, store, now: () => new Date(), newId: () => crypto.randomUUID(),
    catalog: () => ruleCatalog(deps.thresholds.versions()),
    delay: ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()),
    async stop(threadId) {
      await bb.sdk.threads.stop({ threadId });
    },
    async spawn(request) {
      const thread = await bb.sdk.threads.spawn({
        projectId: request.projectId, providerId: request.providerId, model: request.model, prompt: request.prompt, title: request.title,
        environment: { type: "project-default" }, pluginMetadata: { radar: { role: request.role, requestId: request.requestId } },
        // Without a provenance the server drops the provider and model and takes the project's defaults.
        executionInputSources: { providerId: "explicit", model: "explicit" },
      });
      return { threadId: thread.id };
    },
    async push(message) {
      const result = await bb.sdk.plugins.callRpc({ pluginId: "push-notifications", method: "notifications.send", input: message, outputSchema: pushed });
      if (!result.channels.length) throw new Error("Уведомление никуда не доставлено.");
    },
  });
  registerRadarTools(bb, runner, deps.agentTools);
  bb.events.on("thread.idle", ({ thread }) => runner.threadSettled(thread.id, "idle", null));
  bb.events.on("thread.failed", ({ thread, error }) => runner.threadSettled(thread.id, "failed", error));
  bb.background.schedule("radar-watch", radarWatchSchedule, () => runner.tick());
  const radar = createRadarOwner({ db: deps.db, store, runner, thresholds: deps.thresholds, now: () => new Date() });
  registerRadarRpc(owner, radar, runner, deps.resolveActor, async () => {
    const projects = await bb.sdk.projects.list();
    return projects.map(project => ({ id: project.id, name: project.name })).slice(0, 200);
  });
  return { runner, owner: radar };
}
