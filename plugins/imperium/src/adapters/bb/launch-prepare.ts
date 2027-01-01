import { introductionBindingId } from "../../core/storage/pipeline-introduction.ts";
// P3D-10 (3): наблюдения хоста — до команды пуска, в ячейку процесса на время своего `execute`. Ячейка ставится и снимается
// без ожиданий между этим и исполнением: срока хранения и ключа по `command_id` нет, чужую ячейку вторая команда не видит.
// Из тела команды берётся только задача; значения клиента в наблюдения и запрос не входят. Транспорт — P3C-06.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { operationError } from "../../core/application/errors.ts";
import type { ChannelEvidence } from "../../core/application/envelope.ts";
import type { PreparedMapGraph } from "../../core/application/project-map-graph.ts";
import type { Application } from "../../core/application/execute.ts";
import type { Result } from "../../core/application/result.ts";
import { AgentProfileRevisionSchema } from "../../core/organization/revision.ts";
import type { LaunchObservations } from "../../core/ports/launch.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { readHostSources, type ConfigReadPorts } from "./effective-config.ts";
import { createProvidersAdapter } from "./providers.ts";
import { createSkillsAdapter } from "./skills.ts";
import type { PreviousGuard } from "./launch-previous.ts";
import { refused } from "./panel.ts";

export type LaunchHostPorts = Pick<ConfigReadPorts, "providers" | "skills">;

/** Что участок берёт из контекста фазы `transports`. */
export interface LaunchPrepareContext {
  readonly bb: { readonly sdk: BbPluginApi["sdk"]; readonly hosts?: BbPluginApi["hosts"] };
  readonly application: Application;
  readonly storage: { readonly uow: Pick<UnitOfWork, "read"> };
}

export interface LaunchPrepareOptions {
  readonly createPorts?: (ctx: LaunchPrepareContext, projectId: string) => LaunchHostPorts;
  /** Прежние треды задачи (T1552): в плагине подан всегда. */
  readonly previous?: PreviousGuard;
  readonly installChecker?: (bb: LaunchPrepareContext["bb"], hostId: string) => Promise<string | null>;
  /** Сколько пуск ждёт первую установку обёртки на машине. */
  readonly checkerWaitMs?: number;
  readonly prepareMapGraph?: (reader: SqlReader, taskId: string, bindingId: string, scope: Pick<UnitOfWork, "read">) => PreparedMapGraph | undefined;
  readonly pruneMapGraphs?: (reader: SqlReader, scope: Pick<UnitOfWork, "read">) => void;
}

interface Target {
  readonly hostId: string;
  readonly bindingId: string;
  readonly hasMap: boolean;
  readonly hasCommands: boolean;
  readonly providerId: string;
  readonly modelId: string;
  /** Проект BB привязки: рабочая область каталога навыков. */
  readonly projectId: string;
  /** Ссылки ревизии на привязки и регистрации навыков, которые они называют: читается только это. */
  readonly skillRefs: readonly string[];
  readonly registrations: readonly string[];
}

const hostPorts = ({ bb: { sdk } }: LaunchPrepareContext, projectId: string): LaunchHostPorts => ({
  providers: createProvidersAdapter({ providers: sdk.providers, hosts: sdk.hosts, serverHostId: () => null }),
  skills: createSkillsAdapter({ skills: sdk.skills, workspace: () => ({ projectId, environmentId: null }) }),
});

const taskOf = (raw: unknown): string | undefined => {
  const command = raw as { name?: unknown; scope?: { task?: unknown } } | null;
  const task = command?.name === "attempt.start" ? command.scope?.task : undefined;
  return typeof task === "string" ? task : undefined;
};

const Registration = z.object({ source: z.object({ registration_id: z.string().min(1) }) });

/** Регистрации привязок ревизии. Нечитаемая привязка навыка не называет: пуск откажет по ней самой (`skill_missing`). */
function registrationsOf(reader: SqlReader, refs: readonly string[]): string[] {
  return refs.flatMap((ref) => {
    const body = reader.get<{ body_json: string | null }>("SELECT body_json FROM skill_binding WHERE id = ?", [ref])?.body_json;
    try {
      const parsed = Registration.safeParse(JSON.parse(body ?? "null"));
      return parsed.success ? [parsed.data.source.registration_id] : [];
    } catch {
      return [];
    }
  });
}

/** Что пускается: host назначения, модель и навыки его ревизии профиля и проект BB своего узла. Не читается — подготовки нет. */
function targetOf(reader: SqlReader, taskId: string): Target | undefined {
  const task = reader.get<{ campaign_id: string }>("SELECT campaign_id FROM task WHERE id=?", [taskId]);
  if (task === undefined) return undefined;
  const binding = introductionBindingId(reader, task.campaign_id);
  if (binding === null) return undefined;
  const row = reader.get<{ host: string | null; body: string; project: string; bindingId: string; hasMap: number; hasCommands: number }>(
    `SELECT a.assignee_host_id AS host, r.body_json AS body, b.bb_project_id AS project, b.id AS bindingId,
       EXISTS (SELECT 1 FROM project_map WHERE project_id=t.project_id) AS hasMap,
       EXISTS (SELECT 1 FROM pipeline_card c LEFT JOIN pipeline_card subject ON c.kind = 'verify' AND subject.task_id = c.subject_task_id
         WHERE c.task_id=t.id AND json_array_length(COALESCE(c.commands_json, subject.commands_json, '[]')) > 0) AS hasCommands FROM task t
       JOIN assignment a ON a.id = t.current_assignment_id JOIN agent_profile_revision r ON r.id = a.profile_revision_id
       JOIN project_binding b ON b.project_id = t.project_id AND b.node_id = a.assignee_node_id AND b.state = 'active'
      WHERE t.id = ? AND (? IS NULL OR (b.id = ? AND b.ref_state = 'ok'))`, [taskId, binding ?? null, binding ?? null],
  );
  if (row === undefined || row.host === null) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(row.body);
  } catch {
    return undefined;
  }
  const revision = AgentProfileRevisionSchema.safeParse(body).data;
  if (revision === undefined) return undefined;
  const { model, skills } = revision;
  return {
    hostId: row.host, bindingId: row.bindingId, hasMap: row.hasMap === 1, hasCommands: row.hasCommands === 1, providerId: model.provider_id, modelId: model.model_id, projectId: row.project,
    skillRefs: skills, registrations: registrationsOf(reader, skills),
  };
}

async function observe(ports: LaunchHostPorts, { hostId, providerId, modelId, skillRefs, registrations }: Target): Promise<LaunchObservations> {
  const sources = await readHostSources(ports, { providerId, hostId, skills: registrations });
  return {
    hostId, providerId, modelId,
    models: sources.models.ok ? sources.models.value : null,
    executablePresent: sources.executablePresent.ok ? sources.executablePresent.value : null,
    catalog: sources.catalog.ok ? sources.catalog.value : null,
    ...(skillRefs.length === 0 ? {} : { skillRefs }),
  };
}

const ABANDONED = refused(operationError("launch_not_prepared", {}, { retryable: true }));

const CHECKER_WAIT_MS = 3_000;

export function createLaunchPrepare(options: LaunchPrepareOptions = {}) {
  const createPorts = options.createPorts ?? hostPorts;
  let current: LaunchPrepareContext | undefined;
  let cell: LaunchObservations | undefined;
  let mapGraph: PreparedMapGraph | undefined;
  let checkerTarget: { taskId: string; hostId: string } | undefined;
  const checkers = new Map<string, { command?: string; retryAt: number; ready: Promise<void> }>();

  /** Пуски до установки ждут её вместе и не дольше срока: зависший worker выдачу не держит. */
  function prepareChecker(bb: LaunchPrepareContext["bb"], hostId: string): Promise<void> | undefined {
    const install = options.installChecker;
    const known = checkers.get(hostId);
    if (install === undefined || (known?.retryAt ?? 0) > Date.now()) return known?.ready;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const pending = { retryAt: Infinity, ready: Promise.resolve() };
    const installed = Promise.resolve().then(() => install(bb, hostId)).then(command => {
      if (checkers.get(hostId) === pending && command !== null) checkers.set(hostId, { command, retryAt: Infinity, ready: pending.ready });
    }).catch(() => undefined).finally(() => {
      clearTimeout(deadline);
      pending.retryAt = Date.now() + 30_000;
    });
    pending.ready = Promise.race([installed, new Promise<void>(done => {
      deadline = setTimeout(done, options.checkerWaitMs ?? CHECKER_WAIT_MS);
    })]);
    checkers.set(hostId, pending);
    return pending.ready;
  }

  return {
    mapGraph: (): PreparedMapGraph | undefined => mapGraph,
    checker: (taskId: string, hostId: string): string | undefined =>
      checkerTarget?.taskId === taskId && checkerTarget.hostId === hostId ? checkers.get(hostId)?.command : undefined,
    observations: (): LaunchObservations | undefined => cell,
    transports: (ctx: LaunchPrepareContext): void => {
      current = ctx;
      checkers.clear();
    },
    /** Команда транспорта пуска: у `attempt.start` — с наблюдениями, у прочих — как есть. */
    execute: async (raw: unknown, evidence: ChannelEvidence, cancelled: () => boolean = () => false, bb?: LaunchPrepareContext["bb"]): Promise<Result> => {
      if (current === undefined) throw new Error("launch_prepare_not_started");
      const ctx = bb === undefined ? current : { ...current, bb };
      const taskId = taskOf(raw);
      const target = taskId === undefined ? undefined : ctx.storage.uow.read((reader) => targetOf(reader, taskId));
      const checkerReady = target?.hasCommands ? prepareChecker(ctx.bb, target.hostId) : undefined;
      const seen = target === undefined ? undefined : await observe(createPorts(ctx, target.projectId), target);
      const previous = taskId === undefined ? undefined : await options.previous?.look(taskId, bb?.sdk);
      await checkerReady;
      // Чтения хоста долгие: ушедший вызывающий и выгруженный плагин записи не получают.
      if (cancelled()) return ABANDONED;
      cell = seen === undefined || previous?.blocked === undefined ? seen : { ...seen, previousThread: previous.blocked };
      try {
        if (taskId !== undefined && target !== undefined && options.prepareMapGraph !== undefined) {
          const prepare = options.prepareMapGraph;
          // Ошибка чтения дополнительной справки не отменяет пуск.
          try {
            mapGraph = ctx.storage.uow.read(reader => {
              if (target.hasMap) return prepare(reader, taskId, target.bindingId, ctx.storage.uow);
              options.pruneMapGraphs?.(reader, ctx.storage.uow);
              return undefined;
            });
          } catch { mapGraph = undefined; }
        }
        if (taskId !== undefined && target?.hasCommands) checkerTarget = { taskId, hostId: target.hostId };
        const result = ctx.application.execute(raw, evidence);
        if (previous !== undefined) options.previous?.answered(result, previous);
        return result;
      } finally {
        cell = undefined;
        mapGraph = undefined;
        checkerTarget = undefined;
      }
    },
  };
}
