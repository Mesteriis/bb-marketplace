// «Фискальный радар» wired to BB — the watch of the law and the search of opportunities (R2): agents' threads by
// `threads.spawn` (provider and model from the radar's settings),
// their end by thread events, urgent findings through the push-notifications plugin, the hourly schedule tick, the
// owner's radar.* RPC and the thresholds of «IRPF» as the way to a rule version.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Actor } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import { createRadarOwner, type ThresholdVersions } from "../radar/owner.ts";
import { registerRadarRpc } from "../radar/rpc.ts";
import { createRadarRunner, type RunnerDeps } from "../radar/runner.ts";
import type { FamilyStatusReader } from "../../../core/irpf/family.ts";
import type { RadarCalculations } from "../../../core/radar/profile.ts";
import { createOpportunityOwner, createProfileSource, type RentPayment } from "../radar/opportunity-owner.ts";
import { registerOpportunityRpc } from "../radar/opportunity-rpc.ts";
import { createOpportunityRunner } from "../radar/opportunity-runner.ts";
import { openOpportunityStore } from "../radar/opportunity-store.ts";
import { registerOpportunityTools } from "../radar/opportunity-tools.ts";
import { ruleCatalog } from "../../../core/radar/catalog.ts";
import { openRadarStore } from "../radar/store.ts";
import { registerRadarTools } from "../radar/tools.ts";
import { createMainThread } from "../radar/main-thread.ts";
import { hideEarlierThreads, spawnVisibility, type VisibilityUpdate } from "../radar/visibility.ts";
import { radarHeader } from "../../../core/radar/summary.ts";
import { madridDay } from "../../../core/radar/schedule.ts";
import type { AgentToolSelection } from "./agent-tools.ts";

/** Every hour; the run itself starts on the day and hour of the settings (Madrid). */
export const radarWatchSchedule = "0 * * * *";
const pushed = z.object({ ok: z.literal(true), channels: z.array(z.string()) });

export function openRadar(bb: BbPluginApi, owner: BbPluginApi, deps: { db: ImportDatabase; thresholds: ThresholdVersions;
  agentTools: AgentToolSelection; resolveActor: () => Actor;
  /** R2: the family questionnaire of «IRPF», the figures of the calculations, the monthly regular payments for the rent. */
  family: FamilyStatusReader; calculations(): Promise<RadarCalculations>; payments(): Promise<RentPayment[]> }) {
  const store = openRadarStore(deps.db);
  const updateVisibility: VisibilityUpdate = async (threadId, visibility) => {
    await bb.sdk.threads.update({ threadId, visibility });
  };
  const host = {
    db: deps.db, store, now: () => new Date(), newId: () => crypto.randomUUID(),
    delay: ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()),
    async stop(threadId) {
      await bb.sdk.threads.stop({ threadId });
    },
    async spawn(request) {
      const thread = await bb.sdk.threads.spawn({
        projectId: request.projectId, providerId: request.providerId, model: request.model, prompt: request.prompt, title: request.title,
        environment: { type: "project-default" }, pluginMetadata: { radar: { role: request.role, requestId: request.requestId } },
        // Hidden from BB's list unless «show the threads» is on: the owner reads the radar in Ledger.
        visibility: spawnVisibility(store),
        // Without a provenance the server drops the provider and model and takes the project's defaults.
        executionInputSources: { providerId: "explicit", model: "explicit" },
        // A subthread of the main chat for history; its outcomes never wake the main chat, and it keeps its own lifecycle
        // (a lifecycle owner would stop a running search whenever the owner stops the main chat's turn).
        ...request.parentThreadId ? { parentThreadId: request.parentThreadId, parentNotifications: "off" as const } : {},
      });
      return { threadId: thread.id };
    },
    parent: (note: (text: string) => void) => main.parent(note),
    settled: () => void main.announce(),
    async push(message) {
      const result = await bb.sdk.plugins.callRpc({ pluginId: "push-notifications", method: "notifications.send", input: message, outputSchema: pushed });
      if (!result.channels.length) throw new Error("Уведомление никуда не доставлено.");
    },
  } satisfies Omit<RunnerDeps, "catalog">;
  const runner = createRadarRunner({ ...host, catalog: () => ruleCatalog(deps.thresholds.versions()) });
  const opportunities = openOpportunityStore(deps.db);
  const profiles = createProfileSource({ opportunities, family: deps.family, calculations: deps.calculations, payments: deps.payments, now: host.now });
  const opportunityRunner = createOpportunityRunner({ ...host, opportunities, profile: profiles.profile, matching: profiles.matching });
  registerRadarTools(bb, runner, deps.agentTools);
  registerOpportunityTools(bb, opportunityRunner, deps.agentTools);
  bb.events.on("thread.idle", async ({ thread }) => {
    await runner.threadSettled(thread.id, "idle", null);
    await opportunityRunner.threadSettled(thread.id, "idle", null);
    // Records of finished runs wait for the main chat's agent to be idle.
    if (main.isMain(thread.id)) await main.announce();
  });
  bb.events.on("thread.failed", async ({ thread, error }) => {
    await runner.threadSettled(thread.id, "failed", error);
    await opportunityRunner.threadSettled(thread.id, "failed", error);
  });
  bb.background.schedule("radar-watch", radarWatchSchedule, async () => {
    await hideEarlierThreads(store, updateVisibility, async threadId => {
      await bb.sdk.threads.unpin({ threadId });
    }).catch(() => null);
    await runner.tick();
    await main.announce();
    await main.archiveOld();
  });
  bb.background.schedule("radar-opportunity", radarWatchSchedule, () => opportunityRunner.tick());
  const radar = createRadarOwner({ db: deps.db, store, runner, thresholds: deps.thresholds, now: () => new Date(), updateVisibility, opportunityRuns: {
    active: opportunityRunner.active, shown: opportunityRunner.shown,
    proposals: runId => opportunities.proposals(runId).map(row => ({ id: row.id, title: row.opportunity.title, state: row.state, reason: row.reason })),
  } });
  const opportunityOwner = createOpportunityOwner({ db: deps.db, store, opportunities, profiles, now: host.now,
    task: () => opportunityRunner.previewTask() });
  const main = createMainThread({ store, now: host.now, delay: host.delay, host: {
    async get(threadId) {
      const thread = await bb.sdk.threads.get({ threadId });
      return { status: thread.status, archivedAt: thread.archivedAt, deletedAt: thread.deletedAt };
    },
    async spawn(request) {
      // Not pinned, and hidden unless «show the threads» is on.
      const thread = await bb.sdk.threads.spawn({ ...request, environment: { type: "project-default" }, visibility: spawnVisibility(store),
        pluginMetadata: { radar: { role: "main" } }, executionInputSources: { providerId: "explicit", model: "explicit" } });
      return { threadId: thread.id };
    },
    async send(threadId, text) {
      // Every `@thread:<id>` of a record is a thread mention: BB draws it as a link to the subthread.
      const mentions = [...text.matchAll(/@thread:([\w-]+)/gu)].map(found => ({ start: found.index, end: found.index + found[0].length,
        resource: { kind: "thread" as const, label: found[1], threadId: found[1] } }));
      await bb.sdk.threads.send({ threadId, input: [{ type: "text", text, mentions }], mode: "queue-if-active" });
    },
    async archive(threadId) {
      await bb.sdk.threads.archive({ threadId });
    },
    async stop(threadId) {
      await bb.sdk.threads.stop({ threadId });
    },
  }, newTitles: run => run.kind === "opportunity"
    ? opportunities.proposals(run.id).filter(row => row.state === "verified").map(row => row.opportunity.title)
    : store.proposals(run.id).filter(row => row.state === "verified").map(row => row.finding.title) });
  /** The header row's data, from Ledger alone. */
  async function header() {
    const lists = await opportunityOwner.lists();
    const latest = (kind: "watch" | "opportunity") => {
      const run = store.runs(1, kind)[0];
      return run ? (kind === "watch" ? runner.shown(run) : opportunityRunner.shown(run)) : null;
    };
    return radarHeader({ today: madridDay(host.now()), runs: { watch: latest("watch"), opportunity: latest("opportunity") },
      laws: radar.findings().queue.map(row => row.finding), allLaws: store.findings(),
      opportunities: [...lists.queue, ...lists.inProgress, ...lists.missed].map(row => ({ opportunity: row.opportunity, place: row.place, match: row.match,
        next: row.next })) });
  }
  registerOpportunityRpc(owner, opportunityOwner, opportunityRunner, deps.resolveActor);
  registerRadarRpc(owner, radar, runner, deps.resolveActor, async () => {
    const projects = await bb.sdk.projects.list();
    return projects.map(project => ({ id: project.id, name: project.name })).slice(0, 200);
  }, { ensure: () => main.ensure(),
    header: async threadId => main.isMain(threadId) ? { main: true as const, today: madridDay(host.now()), header: await header() } : { main: false as const },
    summary: async () => ({ today: madridDay(host.now()), header: await header() }),
    async open(threadId) {
      await bb.sdk.threads.open({ threadId, file: null });
    },
    known: () => new Set([store.settings().mainThreadId, ...store.runs(200).flatMap(run => [run.researcher?.threadId, run.verifier?.threadId])]
      .filter((id): id is string => typeof id === "string")) });
  return { runner, owner: radar, opportunityRunner, opportunityOwner };
}
