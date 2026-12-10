import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { teamHost } from "./team-host";
import type { Brief } from "../../core/brief";
import type { TeamRole } from "../../core/team-run";

type Team = NonNullable<Brief["team"]>;
type Selection = Team["worker"];

export class TeamDispatch {
  constructor(private readonly bb: BbPluginApi) {}

  private async checkout(threadId: string) {
    const thread = await this.bb.sdk.threads.get({ threadId });
    if (!thread.environmentId) throw new Error("Рабочий каталог треда пока не готов.");
    const environment = await this.bb.sdk.environments.get({ environmentId: thread.environmentId });
    if (environment.status !== "ready" || !environment.isGitRepo || !environment.path ||
        environment.projectId !== thread.projectId)
      throw new Error("Для команды нужен готовый Git-каталог проекта.");
    return { thread, environment, path: environment.path };
  }

  private async base(root: string, pinnedBase?: string) {
    const { thread, environment, path } = await this.checkout(root);
    const project = await this.bb.sdk.projects.get({ projectId: thread.projectId });
    const sources = project.sources.filter(source => source.hostId === environment.hostId);
    if (project.kind !== "standard" || sources.length !== 1)
      throw new Error("Для параллельной работы нужен обычный проект с источником Git на машине главного треда.");
    const host = this.bb.hosts.experimental_client({ contract: teamHost });
    const { commit } = await host.call("inspectTeamCheckout", {
      checkoutPath: path, sourcePath: sources[0].path, ...(pinnedBase ? { pinnedBase } : {}),
    }, { hostId: environment.hostId });
    return { thread, environment, commit };
  }

  async preflight(root: string, team: Team): Promise<string> {
    const { environment, commit } = await this.base(root);
    const selections = [team.worker, team.reviewer];
    const providers = new Set(selections.map(selection => selection.providerId));
    await Promise.all([...providers].map(async providerId => {
      const options = await this.bb.sdk.system.executionOptions({ environmentId: environment.id, providerId });
      if (!options.providers.some(p => p.id === providerId && p.available !== false) ||
          selections.some(s => s.providerId === providerId && !options.models.some(m => (m.model || m.id) === s.model)))
        throw new Error("Выбранные провайдер и модель команды должны быть доступны на машине главного треда.");
    }));
    return commit;
  }

  async spawn(
    root: string, role: TeamRole, stage: number, revision: number,
    model: Selection, assignment: string, prompt: string, workerThreadId?: string, baseCommit?: string,
    beforeSpawn?: () => void,
  ): Promise<string> {
    const placement = role === "worker"
      ? await this.workerPlacement(root, baseCommit)
      : await this.reviewerPlacement(root, stage, revision, workerThreadId);
    beforeSpawn?.();
    const child = await this.bb.sdk.threads.spawn({
      ...placement, ...model, parentThreadId: root, lifecycleOwnerThreadId: root,
      // Both roles need workspace-scoped tools (including test runners).
      // Never pass the root's full-access mode through to a child.
      permissionMode: "accept-edits",
      executionInputSources: { providerId: "explicit", model: "explicit", permissionMode: "explicit" },
      origin: "plugin", originPluginId: this.bb.pluginId,
      pluginMetadata: { assignment, role, stage, revision },
      parentNotifications: "off",
      title: (role === "worker" ? "Исполнение" : "Проверка") + " этапа " + stage + " · v" + revision,
      input: [{ type: "text", mentions: [], text: prompt }],
    });
    return child.id;
  }

  private async workerPlacement(root: string, expected?: string) {
    const { thread, environment, commit } = await this.base(root, expected);
    return {
      projectId: thread.projectId,
      environment: {
        type: "host" as const, hostId: environment.hostId,
        workspace: { type: "managed-worktree" as const, baseBranch: { kind: "named" as const, name: commit } },
      },
    };
  }

  private async reviewerPlacement(root: string, stage: number, revision: number, workerThreadId?: string) {
    if (!workerThreadId) throw new Error("Не найден рабочий тред этапа.");
    const { thread, environment } = await this.checkout(workerThreadId);
    if (thread.parentThreadId !== root || thread.originPluginId !== this.bb.pluginId)
      throw new Error("Рабочий тред принадлежит другому назначению.");
    const metadata = await this.bb.sdk.threads.getPluginMetadata({ threadId: workerThreadId });
    if (metadata.role !== "worker" || metadata.stage !== stage || metadata.revision !== revision)
      throw new Error("Рабочий тред принадлежит другому этапу или редакции.");
    return { projectId: thread.projectId, environment: { type: "reuse" as const, environmentId: environment.id } };
  }

  async verifyArtifact(threadId: string, commit: string): Promise<void> {
    await this.verifyIntegration(threadId, commit, []);
  }

  async verifyIntegration(root: string, commit: string, approvedCommits: string[]): Promise<void> {
    const { environment, path } = await this.checkout(root);
    const host = this.bb.hosts.experimental_client({ contract: teamHost });
    await host.call("inspectTeamCheckout", { checkoutPath: path, expected: commit, includes: approvedCommits }, { hostId: environment.hostId });
  }

  async send(threadId: string, prompt: string): Promise<void> {
    await this.bb.sdk.threads.send({
      threadId, mode: "queue-if-active", input: [{ type: "text", text: prompt, mentions: [] }],
    });
  }

  async hasDelivery(threadId: string, actionId: string): Promise<boolean> {
    const marker = "Makosh Goal · доставка " + actionId;
    const matches = (input: readonly { type: string; text?: string }[]) =>
      input.some(part => part.type === "text" && (part.text === marker || part.text?.startsWith(marker + "\n")));

    // Inspect the queue first. Work claimed after this read can appear in the
    // subsequent event query. Prompt history alone omits plugin-initiated turns.
    const queued = await this.bb.sdk.threads.queuedMessages.list({ threadId });
    if (queued.some(entry => entry.threadId === threadId && entry.originPluginId === this.bb.pluginId &&
        entry.state !== "failed_exhausted" && matches(entry.content))) return true;
    const events = await this.bb.sdk.threads.events.list({
      threadId, types: ["client/turn/requested", "turn/input/accepted"], limit: "100", order: "desc",
    });
    const accepted = new Set(events.flatMap(event => event.threadId === threadId && event.type === "turn/input/accepted"
      ? [event.data.clientRequestId] : []));
    return events.some(event => event.threadId === threadId && event.type === "client/turn/requested" &&
      event.data.originPluginId === this.bb.pluginId && accepted.has(event.data.requestId) &&
      (matches(event.data.input) || event.data.inputGroups?.some(matches)));
  }

  async find(root: string, assignment: string): Promise<string | null> {
    const parent = await this.bb.sdk.threads.get({ threadId: root });
    const matches = new Set<string>();
    for (const archived of [false, true]) {
      for (let offset = 0; ; offset += 100) {
        const page = await this.bb.sdk.threads.list({
          parentThreadId: root, projectId: parent.projectId, originPluginId: this.bb.pluginId,
          includeHidden: true, archived, offset, limit: 100,
        });
        const ids = new Set(page.filter(t => t.parentThreadId === root && t.projectId === parent.projectId &&
          t.originPluginId === this.bb.pluginId).map(t => t.id));
        if (ids.size) {
          const metadata = await this.bb.sdk.threads.experimental_listPluginMetadata({ threadIds: [...ids] });
          for (const row of metadata.threads)
            if (ids.has(row.threadId) && row.metadata.assignment === assignment) matches.add(row.threadId);
        }
        if (page.length < 100) break;
      }
    }
    if (matches.size > 1) throw new Error("BB вернул несколько тредов для одного назначения.");
    return matches.values().next().value ?? null;
  }
}
