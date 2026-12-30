// Обвязка тестов P3B-09: настоящие `execute`, проверка права, граница субъекта и транзакция; подставной источник фактов
// репозитория вместо адаптера P3C-09. Своих вызовов git здесь нет. Композиция проверяется отдельным тестом.
import { createOpsKit, OPEN_LAYERS, type Kit } from "./ops-kit.ts";
import { createApplication, type Application } from "../../src/core/application/execute.ts";
import { createOperationRegistry } from "../../src/core/application/registry.ts";
import { createPermissionGuard } from "../../src/core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../../src/core/application/permissions/vocab.ts";
import { createSnapshotLoader } from "../../src/core/application/ops/snapshot.ts";
import { registerCatalogOperations } from "../../src/core/application/ops/register.ts";
import { createProjectOperations } from "../../src/core/application/projects/project-ops.ts";
import {
  createProjectBinder, createRepoFactsSlot, type RepoFacts, type RepoFactsRequest, type RepoFactsSlot, type RepoFactsSource,
  type RepoRefusal,
} from "../../src/core/application/projects/repo-facts.ts";
import type { ChannelEvidence, CommandScope } from "../../src/core/application/envelope.ts";
import type { Result } from "../../src/core/application/result.ts";

export const NODE = "node-1";
export const ROOT = "1".repeat(40);
export const OTHER_ROOT = "2".repeat(40);
export const HEAD = "c".repeat(40);
export const NEXT_HEAD = "d".repeat(40);

/** Факты обычного репозитория своего узла; `over` меняет нужное. */
export const facts = (over: Partial<RepoFacts> = {}): RepoFacts => ({
  nodeId: NODE, bbProjectId: "bb-web", sourceRef: "https://git.example/org/web", objectFormat: "sha1", headCommit: HEAD,
  roots: [ROOT], incomplete: false, ...over,
});

/** Опорный коммит якоря найден в репозитории и является предком текущего. */
export const anchored = (over: Partial<RepoFacts> = {}): RepoFacts =>
  facts({ headCommit: NEXT_HEAD, anchor: { commit: HEAD, present: true, ancestor: true, roots: [ROOT] }, ...over });

export type Answer = (request: RepoFactsRequest) => RepoFacts | RepoRefusal | undefined | Promise<RepoFacts | RepoRefusal | undefined>;

export interface FakeSource extends RepoFactsSource {
  readonly requests: RepoFactsRequest[];
  answer: Answer;
}

export function fakeSource(answer: Answer = (request) => facts({ bbProjectId: request.bbProjectId })): FakeSource {
  const source: FakeSource = {
    requests: [], answer,
    collect: async (request) => {
      source.requests.push(request);
      return source.answer(request);
    },
  };
  return source;
}

export interface Command {
  readonly name?: string;
  readonly scope?: CommandScope;
  readonly payload: unknown;
  readonly expected_rev?: number;
  readonly command_id?: string;
  /** По умолчанию — панель с подтверждением владельца этой команды. */
  readonly evidence?: ChannelEvidence;
}

export interface Bound {
  readonly project: string;
  readonly binding: string;
  readonly result: Result;
}

export interface ProjectsKit {
  readonly base: Kit;
  readonly source: FakeSource;
  readonly slot: RepoFactsSlot;
  readonly app: Application;
  /** Конверт команды и свидетельство панели с подписью именно этого конверта. */
  prepare(command: Command): { readonly envelope: Record<string, unknown>; readonly evidence: ChannelEvidence };
  /** Прямой вызов `execute` — мимо обёртки: снимка фактов нет. */
  execute(command: Command): Result;
  /** Вызов регистрации панели: обёртка со сбором фактов. `over` задаёт ответ источника на этот вызов. */
  call(command: Command, over?: Partial<RepoFacts>): Promise<Result>;
  /** Первая привязка с новым проектом. */
  bindNew(name: string, over?: Partial<RepoFacts>, bbProjectId?: string): Promise<Bound>;
  /** Следующая пара того же проекта; `over` — факты поверх `anchored()`. */
  bindMore(project: string, bbProjectId: string, over?: Partial<RepoFacts>, rev?: number): Promise<Bound>;
  unbind(project: string, binding: string): Result;
  rows<T = Record<string, string | number | null>>(sql: string, params?: (string | number | null)[]): T[];
  row<T = Record<string, string | number | null>>(sql: string, params?: (string | number | null)[]): T;
  revOf(table: "project" | "project_binding", id: string): number;
  count(table: "project" | "project_binding" | "event" | "command_log"): number;
  close(): void;
}

function build(options: Parameters<typeof createOpsKit>[0] = {}) {
  const base = createOpsKit(options);
  const source = fakeSource();
  const slot = createRepoFactsSlot();
  let id = 0;
  const newId = () => `01930000-0000-7000-a000-${String(++id).padStart(12, "0")}`;
  const layers = () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" as const, profileId: "prof-owner" });
  const guard = createPermissionGuard({
    loadSnapshot: createSnapshotLoader({ profileLayers: layers }), ownerConfigured: () => true, ownerProofEnabled: true,
  });
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createProjectOperations({ nodeId: NODE, snapshots: slot }));
  const app = createApplication({
    uow: base.uow, registry, guard: guard.forExecute, originNodeId: NODE, now: () => base.clock.now, newId,
    reportPersistFailure: () => undefined, boundary: base.subjects.boundary, ownerProof: base.subjects.ownerProof,
  });
  const bind = createProjectBinder({ uow: base.uow, application: app, boundary: base.subjects.boundary, source, slot });
  return { base, source, slot, app, bind };
}

const refOf = (result: Result, type: string): string => result.entity_refs.find((r) => r.type === type)?.id ?? "";

export function createProjectsKit(options: Parameters<typeof createOpsKit>[0] = {}): ProjectsKit {
  const { base, source, slot, app, bind } = build(options);
  let command = 0;
  const prepare: ProjectsKit["prepare"] = (input) => {
    const envelope = {
      command_id: input.command_id ?? `01930000-0000-7000-b000-${String(++command).padStart(12, "0")}`,
      name: input.name ?? "project.bind", scope: input.scope ?? {}, payload: input.payload, issued_at: 1, correlation_id: "corr",
      ...(input.expected_rev === undefined ? {} : { expected_rev: input.expected_rev }),
    };
    return { envelope, evidence: input.evidence ?? base.subjects.rpc(base.subjects.proof(envelope)) };
  };
  const execute: ProjectsKit["execute"] = (input) => {
    const { envelope, evidence } = prepare(input);
    return app.execute(envelope, evidence);
  };
  const call: ProjectsKit["call"] = async (input, over) => {
    const { envelope, evidence } = prepare(input);
    const previous = source.answer;
    if (over !== undefined) source.answer = (request) => facts({ bbProjectId: request.bbProjectId, ...over });
    try {
      return await bind(envelope, evidence);
    } finally {
      source.answer = previous;
    }
  };
  const bound = (result: Result): Bound => ({ project: refOf(result, "project"), binding: refOf(result, "project_binding"), result });
  const rows: ProjectsKit["rows"] = (sql, params = []) => base.st.port.all(sql, params) as never;
  const row: ProjectsKit["row"] = (sql, params = []) => base.st.port.get(sql, params) as never;
  const revOf: ProjectsKit["revOf"] = (table, id) => row<{ rev: number }>(`SELECT rev FROM ${table} WHERE id = ?`, [id]).rev;
  return {
    base, source, slot, app, prepare, execute, call, rows, row, revOf,
    bindNew: async (name, over = {}, bbProjectId = "bb-web") =>
      bound(await call({ payload: { new_project_name: name, node_id: NODE, bb_project_id: bbProjectId }, expected_rev: 0 }, over)),
    bindMore: async (project, bbProjectId, over = {}, rev) =>
      bound(await call(
        { scope: { project }, payload: { project_id: project, node_id: NODE, bb_project_id: bbProjectId }, expected_rev: rev ?? revOf("project", project) },
        anchored({ bbProjectId, ...over }),
      )),
    unbind: (project, binding) =>
      execute({ name: "project.unbind", scope: { project }, payload: { binding_id: binding }, expected_rev: revOf("project_binding", binding) }),
    count: (table) => row<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).n,
    close: base.close,
  };
}
