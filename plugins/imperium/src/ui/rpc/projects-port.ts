import type { ProjectRules } from "../../core/domain/project-rule.ts";
import type { SchemeViewData } from "../../core/application/view/project-scheme.ts";
// P4-03b: порт списка проектов поверх RPC панели. Свой узел называет чтение доски (`localNode`): без него привязка не
// предлагается. Отвязка подключена с T1552.
import type { BindableBbProject, ListedProject } from "../../core/application/projects/project-read.ts";
import type { LocalNode } from "../../core/application/view/board-read.ts";
import type { ProjectPassport } from "../../core/domain/project-passport.ts";
import { commandIds, commandIdSpent } from "../command-id.ts";
import { NotSent } from "../not-sent.ts";
import type { CommandSender, Sent } from "../owner/command-sender.ts";
import type { BindInput, IntroduceInput, ProjectsAnswer, ProjectsPort, ProjectsSnapshot, ServerNode } from "../ports.ts";
import type { BoardShared } from "./board-port.ts";
import { PRESENCE_TIMEOUT_MS, type PanelRpc } from "./panel-rpc.ts";
import type { CodeGraphSettingsData, CodeGraphSettingsPort } from "../code-graph.ts";
import { read } from "./read.ts";

const ownNode = ({ nodeId, admission, linkState, confirmedAt }: LocalNode): ServerNode =>
  ({ nodeId, name: null, local: true, admission, linkState, confirmedAt: confirmedAt === null ? null : new Date(confirmedAt) });

/** Прочие узлы известны только по привязкам: имя — идентификатор, связь неизвестна. */
function otherNodes(projects: readonly ListedProject[], own: string | undefined): ServerNode[] {
  const found = new Map<string, ServerNode>();
  for (const { nodeId, admission } of projects.flatMap((project) => project.bindings)) {
    if (nodeId === own || found.has(nodeId)) continue;
    const known = (admission ?? "pending") as ServerNode["admission"];
    found.set(nodeId, { nodeId, name: nodeId, local: false, admission: known, linkState: "unknown", confirmedAt: null });
  }
  return [...found.values()];
}

function snapshotOf(listed: readonly ListedProject[], local: LocalNode | null): ProjectsSnapshot {
  return {
    nodes: [...(local === null ? [] : [ownNode(local)]), ...otherNodes(listed, local?.nodeId)],
    projects: listed.map(({ id, name, rev, bindings }) => ({
      projectId: id, name, rev,
      bindings: bindings.map((b) => ({
        bindingId: b.id, rev: b.rev, nodeId: b.nodeId, bbProjectId: b.bbProjectId, state: b.state, refState: b.refState, repository: b.sourceRef,
        ...(b.path === undefined ? {} : { path: b.path }),
      })),
    })),
  };
}

/** Что уходит в `project.bind`: у нового проекта области нет, у существующего она — он сам. */
function bindCommand(input: BindInput) {
  const pair = { node_id: input.nodeId, bb_project_id: input.bbProjectId };
  return "projectId" in input
    ? { scope: { project: input.projectId }, payload: { project_id: input.projectId, ...pair } }
    : { scope: {}, payload: { new_project_name: input.newProjectName, ...pair } };
}

/** Ревизии целей из последних чтений: по ним отправитель видит, что подписанное устарело (D805). */
function revisions() {
  const projects = new Map<string, number>();
  const detached = new Map<string, number>();
  /** Проект и ревизия каждой привязки: ими называется отвязка. */
  const bindings = new Map<string, { readonly project: string; readonly rev: number }>();
  return {
    projects(listed: readonly ListedProject[]): void {
      for (const { id, rev, bindings: own } of listed) {
        projects.set(id, rev);
        for (const binding of own) bindings.set(binding.id, { project: id, rev: binding.rev });
      }
    },
    binding: (bindingId: string) => bindings.get(bindingId),
    candidates(found: readonly BindableBbProject[]): void {
      detached.clear();
      for (const { id, previous } of found) if (previous !== undefined) detached.set(id, previous.rev);
    },
    of: (input: BindInput): number =>
      "projectId" in input ? (detached.get(input.bbProjectId) ?? projects.get(input.projectId) ?? input.expectedRev) : input.expectedRev,
  };
}

export function projectsPort(rpc: PanelRpc, commands: CommandSender, shared: BoardShared, changed: () => void, codeGraph?: CodeGraphSettingsPort): ProjectsPort {
  const ids = commandIds();
  const known = revisions();
  const localNode = async () => (await shared.view(rpc)).localNode;

  async function bind(input: BindInput): Promise<ProjectsAnswer> {
    const sent = await commands.submit(
      { commandId: ids.of(input), name: "project.bind", ...bindCommand(input), expectedRev: input.expectedRev },
      { current: () => known.of(input), reload: changed },
    );
    return answerOf(input, sent);
  }

  /** Что строка проекта узнаёт об исходе своей команды. */
  function answerOf(input: unknown, sent: Sent): ProjectsAnswer {
    if (sent.kind === "not_sent") throw new NotSent(sent.reason);
    const { status, error } = sent.result;
    if (commandIdSpent(sent.result)) ids.drop(input);
    if (status === "ok") {
      changed();
      const { introductionRunId } = sent.result as typeof sent.result & { introductionRunId?: unknown };
      return { ok: true, ...(typeof introductionRunId === "string" ? { introductionRunId } : {}) };
    }
    // Нет ответа либо исход не определён: ничего не утверждается, повтор пойдёт с тем же id.
    if (status === "unknown" || status === "accepted_pending" || error === undefined) throw new Error("unconfirmed");
    return { ok: false, error: { i18n_key: error.i18n_key, params: error.params } };
  }

  async function introduce(input: IntroduceInput): Promise<ProjectsAnswer> {
    const { wishes, map, review, scheme } = input;
    const common = { wishes, map, review, ...(scheme ? { scheme: true } : {}) };
    const binding = "binding" in input ? input.binding : undefined;
    const command = "binding" in input ? (() => {
      const { scope, payload } = bindCommand(input.binding);
      return { scope, payload: { ...common, binding: payload }, expectedRev: input.binding.expectedRev };
    })() : {
      scope: { project: input.projectId }, payload: { ...common, project_id: input.projectId, binding_id: input.bindingId },
    };
    const sent = await commands.submit(
      { commandId: ids.of(input), name: "project.introduce", ...command },
      { current: () => binding === undefined ? undefined : known.of(binding), reload: changed },
    );
    return answerOf(input, sent);
  }

  async function unbind(bindingId: string, expectedRev: number): Promise<ProjectsAnswer> {
    const found = known.binding(bindingId);
    if (found === undefined) throw new Error("unknown_binding");
    const input = { bindingId, expectedRev };
    const sent = await commands.submit(
      { commandId: ids.of(input), name: "project.unbind", scope: { project: found.project }, payload: { binding_id: bindingId }, expectedRev },
      { current: () => known.binding(bindingId)?.rev, reload: changed },
    );
    return answerOf(input, sent);
  }

  return {
    passport: {
      async read(projectId) {
        const passport = await read<ProjectPassport>(rpc, "view.project.passport", { projectId });
        return { passport, editable: true };
      },
      async save(projectId, patch) {
        await read<ProjectPassport>(rpc, "project.passport.set", { projectId, ...patch });
        changed();
      },
    },
    rules: {
      async read(projectId) {
        const value = await read<ProjectRules>(rpc, "view.project.rules", { projectId });
        return { ...value, editable: true };
      },
      async save(projectId, edit) {
        await read<ProjectRules>(rpc, "project.rule.save", { projectId, ...edit });
        changed();
      },
    },
    scheme: {
      read: (projectId, selection, includeTests = false, variant) => read<SchemeViewData>(rpc, "projects.scheme", {
        projectId, ...(selection === undefined ? {} : { selection }), includeTests, ...(variant === undefined ? {} : { variant }),
      }),
      async compose(projectId) {
        const input = { projectId };
        const sent = await commands.submit({
          commandId: ids.of(input), name: "project.scheme.compose", scope: { project: projectId }, payload: {},
        }, { current: () => undefined, reload: changed });
        if (!answerOf(input, sent).ok) throw new Error("scheme_compose_refused");
      },
    },
    codeGraph: codeGraph ?? {
      read: projectId => read<CodeGraphSettingsData>(rpc, "projects.code_graph", { projectId }),
      change: (projectId, change) => read<CodeGraphSettingsData>(rpc, "projects.code_graph", { projectId, ...change },
        change.kind === "install" ? PRESENCE_TIMEOUT_MS + 40_000 : undefined),
    },
    ideas: () => read(rpc, "projects.ideas"),
    async list() {
      const [listed, local] = await Promise.all([read<ListedProject[]>(rpc, "projects.list"), localNode()]);
      known.projects(listed);
      for (const { id, name } of listed) shared.named(id, name);
      return snapshotOf(listed, local);
    },
    async candidates() {
      const [found, local] = await Promise.all([read<BindableBbProject[]>(rpc, "projects.candidates"), localNode()]);
      known.candidates(found);
      for (const { id, name } of found) shared.named(id, name);
      if (local === null) return [];
      return found.map(({ id, name, previous }) => ({ nodeId: local.nodeId, bbProjectId: id, name, ...(previous === undefined ? {} : { previous }) }));
    },
    bind,
    introduce,
    map: projectId => read(rpc, "projects.map", { projectId }),
    mapSettings: (projectId, enabled) => read(rpc, "projects.map.settings", { projectId, ...(enabled === undefined ? {} : { enabled }) }),
    async removeMap(projectId, fingerprint) {
      await read(rpc, "projects.map.delete", { projectId, fingerprint });
      changed();
    },
    inventory: (bbProjectId, flags) => read(rpc, "projects.inventory", { bbProjectId, ...flags }),
    unbind,
    async baseCommits(projectId) {
      const { bindings } = await read<{ bindings: readonly { id: string; baseCommit: string | null }[] }>(rpc, "view.workspace", { projectId });
      return new Map(bindings.map(({ id, baseCommit }) => [id, baseCommit]));
    },
    async campaigns(projectId) {
      const { campaigns } = await read<{ campaigns: readonly { id: string; title: string; state: string }[] }>(rpc, "view.workspace", { projectId });
      return campaigns.map(({ id, title, state }) => ({ campaignId: id, title, state }));
    },
  };
}
