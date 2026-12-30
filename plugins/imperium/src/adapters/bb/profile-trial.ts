import { z } from "zod";
import { operationError } from "../../core/application/errors.ts";
import type { TrialObservation } from "../../core/application/ops/profile-trial.ts";
import { trialCancel, trialForm, type ProfileTrial, type TrialForm } from "../../core/domain/profile-trial.ts";
import { mapResourceNames, sameServer } from "../../core/domain/role-resources.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import { readRoleVersion } from "../../core/storage/role-versions.ts";
import { createHostReader } from "./host-read.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { refused } from "./panel.ts";
import { createTrialRunner } from "./profile-trial-runner.ts";
import { readTrialEvidence } from "./profile-trial-evidence.ts";
import { archiveOnlyThisThread, createTrialThreadsAdapter, ownerWrote } from "./threads.ts";
import { createProvidersAdapter } from "./providers.ts";
import { readRoleCatalog } from "./role-catalog.ts";
import type { Prepared } from "./rpc.ts";

const personal = z.array(z.object({ id: z.string().min(1), kind: z.enum(["personal", "standard"]) }));
const read = createHostReader({ defaultTimeoutMs: 8_000 });

function personalProjectOf(value: unknown): string | undefined {
  const found = personal.safeParse(value).data?.filter(({ kind }) => kind === "personal");
  return found?.length === 1 ? found[0]!.id : undefined;
}

async function readObservations(context: TransportsContext, form: TrialForm): Promise<Omit<TrialObservation, "reserved">> {
  const { sdk } = context.bb;
  const { providerId, modelId } = form.model;
  const providers = createProvidersAdapter({ providers: sdk.providers, hosts: sdk.hosts, serverHostId: () => null, defaultTimeoutMs: 8_000 });
  const [projects, models, executable, available] = await Promise.all([
    read(undefined, (signal) => sdk.projects.list({ includePersonal: true, signal })),
    providers.listModels(providerId),
    providers.checkExecutablePresent(providerId, form.hostId),
    providers.listProviders(),
  ]);
  const personalProject = personalProjectOf(projects.ok ? projects.value : undefined);
  const catalog = personalProject === undefined ? undefined : await readRoleCatalog(sdk, personalProject);
  const modelAvailable = models.ok && available.ok
    ? models.value.includes(modelId) && available.value.some((entry) => entry.id === providerId && entry.reportedAvailable)
    : null;
  return {
    personalProject, executable: executable.ok ? executable.value : null, availableModel: modelAvailable,
    skills: catalog?.skills.map(({ name }) => name) ?? [], servers: catalog?.servers.filter(({ selectable }) => selectable) ?? [],
  };
}

function warnings(context: TransportsContext, form: TrialForm, seen: Omit<TrialObservation, "reserved">) {
  const selected = form.selected ?? context.storage.uow.read((reader) => readRoleVersion(reader, form.roleId)?.selected);
  if (selected === undefined) return { skills: [], servers: [] };
  const missing = {
    skills: selected.skills.filter((name) => !seen.skills.includes(name)),
    servers: selected.servers.filter((item) => !seen.servers.some((one) => sameServer(item, one))),
  };
  const clean = cleanerOf(context.storage.uow);
  return mapResourceNames(missing, (text) => clean?.text(text) ?? text);
}

/** Ячейка живёт только на время транзакции. Вызов SDK происходит после подтверждения её записи. */
export function createProfileTrials() {
  let observation: TrialObservation | undefined;
  const prepare = (context: TransportsContext): Prepared => {
    const { sdk } = context.bb;
    const runner = createTrialRunner({
      uow: context.storage.uow, threads: createTrialThreadsAdapter(sdk), pluginId: context.bb.pluginId, now: context.clock.now,
      stopping: context.stopping, ready: () => context.status().outcome === "ready",
      evidence: (threadId, trial) => readTrialEvidence(sdk, threadId, trial),
      ownerWrote: (threadId) => ownerWrote(sdk, threadId, AbortSignal.timeout(5_000)),
      safeToArchive: (threadId) => archiveOnlyThisThread(sdk, threadId, AbortSignal.timeout(5_000)),
    });
    const tick = () => { void runner.tick().catch(() => undefined); };
    const timer = setInterval(tick, 1_000);
    timer.unref();
    context.bb.onDispose(() => clearInterval(timer));
    for (const event of ["experimental_thread.settled", "interaction.pending", "thread.idle", "thread.failed"] as const) {
      try { context.bb.events.on(event, tick); }
      catch { /* Хост без этого события опрашивается по таймеру. */ }
    }
    return async (raw, evidence, cancelled) => {
      const command = raw as { payload: Record<string, unknown> };
      if (trialCancel.safeParse(command.payload).success) {
        const result = context.application.execute(raw, evidence);
        if (result.status === "ok") tick();
        return result;
      }
      const { expectedHash: _hash, ...body } = command.payload;
      const parsed = trialForm.safeParse(body);
      if (!parsed.success) return context.application.execute(raw, evidence);
      const seen = await readObservations(context, parsed.data);
      if (cancelled()) return refused(operationError("trial_unavailable", {}, { retryable: true }));
      let reserved: { trial: ProfileTrial; prompt: string } | undefined;
      observation = { ...seen, reserved: (trial, prompt) => { reserved = { trial, prompt }; } };
      let result: ReturnType<TransportsContext["application"]["execute"]>;
      try {
        result = context.application.execute(raw, evidence);
      } finally {
        observation = undefined;
      }
      if (result.status !== "ok") return result;
      if (reserved !== undefined) {
        void runner.spawn(reserved.trial, reserved.prompt).then(tick, tick);
      }
      return { ...result, warnings: warnings(context, parsed.data, seen) };
    };
  };
  return { prepare, observation: () => observation };
}
