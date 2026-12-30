// Загрузчик снимка права (`loadSnapshot`, P3B-04, T257 R-10): слои профиля берутся через порт ревизий, факты состояния — из базы
// в той же единице работы, что и команда. Без порта слоёв право не выдаётся никому (отказ по умолчанию, слой роли).
// Факты читаются по области команды (`scope.task`, `scope.campaign`): операции берут сущность из той же области (guard тела не видит).
import { readMeta } from "../../storage/meta.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { proveScope, resumeMembers } from "./scope.ts";
import { evaluateLayers } from "../permissions/effective.ts";
import type { GuardRequest } from "../execute.ts";
import type { InvariantClass, PermissionLayers } from "../permissions/effective.ts";
import type { PermissionSnapshot } from "../permissions/guard.ts";
import type { SeparationFacts } from "../permissions/separation.ts";
import { campaignPauseFact, taskPauseFact } from "./pause.ts";
import { resultAuthors } from "./authors.ts";
import { readTask } from "./shared.ts";

export interface ProfileLayers {
  readonly layers: PermissionLayers;
  readonly invariantClass: InvariantClass;
  readonly profileId?: string;
}

export interface SnapshotDeps {
  readonly controllerNodeId?: string;
  /** Узел, который известен только из базы запуска (`ownNodeId`). Без узла история авторства недоказуема. */
  readonly controllerOf?: (reader: SqlReader) => string | undefined;
  /** Слои субъекта по основанию из запроса (`profile-layers.ts`, P6A-12). Нет порта или значения — отказ по умолчанию. */
  readonly profileLayers?: (request: GuardRequest) => ProfileLayers | undefined;
}

/** Свой узел из `meta`: в одиночной установке он и есть контроллер (D946). */
export const ownNodeId = (reader: SqlReader): string | undefined => {
  const meta = readMeta(reader);
  return meta.ok ? meta.value?.nodeId : undefined;
};

const ALL = { allow: "all" } as const;
/** Слой роли пуст: ни одно действие не выдано. */
const DENY_ALL: PermissionLayers = { organization: ALL, project: ALL, role: { allow: [] }, task: ALL, platform: ALL };

/** Отдельной работе без сдачи нужны полномочия владельца. Текущую попытку и отметку проверяет операция возврата. */
function isUnsubmittedReturn({ name, actor, reader }: GuardRequest, task: string): boolean {
  return name === "review.reject" && actor.kind === "user" && readTask(reader, task)?.phase === "work"
    && reader.get("SELECT 1 FROM pipeline_card WHERE task_id = ?", [task]) === undefined;
}

function reviewerFacts(request: GuardRequest, task: string, controller?: string): SeparationFacts | undefined {
  if (isUnsubmittedReturn(request, task)) return { resultAuthors: [] };
  const authors = resultAuthors(request.reader, task, controller);
  return authors && { resultAuthors: authors };
}

/** Факты, нужные действию; недостающий факт не подставляется (разделение обязанностей откажет с `snapshot_unavailable`). */
export function loadFacts(request: GuardRequest, controller?: string): SeparationFacts | undefined {
  const { reader, scope, action, name } = request;
  if (action === "task.resume") {
    const pause = name === "campaign.resume" ? campaignPauseFact(reader, scope.campaign) : taskPauseFact(reader, scope.task);
    return pause === undefined ? undefined : { pause };
  }
  if (scope.task === undefined) return undefined;
  if (action === "criteria.modify") {
    const task = readTask(reader, scope.task);
    return task && { taskAuthor: { actor_id: task.created_by } };
  }
  if (action !== "review.verify" && action !== "acceptance.record") return undefined;
  return reviewerFacts(request, scope.task, controller);
}

/**
 * Слои для связи с целью (P6A-12, решение B): разрешение слоя задачи открыто, его запреты и остальные слои прежние. Новая
 * копия на каждый вызов — сохранённый снимок команды связь не меняет.
 */
const linkedLayers = (layers: PermissionLayers): PermissionLayers =>
  ({ ...layers, task: { ...layers.task, allow: "all" } });

function resumeLoader(request: GuardRequest, layers: PermissionLayers) {
  // Производный guard сверяет слои с новой областью, но источник паузы остаётся исходным.
  let saved: SeparationFacts | undefined;
  return () => {
    if (saved) return saved;
    const ctx = {
      tx: request.reader, envelope: request,
      allowsTarget: (scope: GuardRequest["scope"]) => evaluateLayers(layers, "task.resume", scope, request.now).allowed,
      allowsRelated: (scope: GuardRequest["scope"]) => evaluateLayers(linkedLayers(layers), "task.resume", scope, request.now).allowed,
    };
    if (request.name === "campaign.resume") resumeMembers(ctx);
    else proveScope(ctx, { kind: "task" });
    saved = loadFacts(request);
    return saved;
  };
}

interface CommandProfile {
  request: GuardRequest;
  profile?: ProfileLayers;
  loadResume?: PermissionSnapshot["loadResume"];
}

function resumeSnapshot(command: CommandProfile, request: GuardRequest & { readonly resumeAfterPayload?: boolean }) {
  if (request.action !== "task.resume") return undefined;
  command.loadResume ??= resumeLoader(command.request, command.profile?.layers ?? DENY_ALL);
  // execute не видит тела. Обработчик после разбора повторяет проверку в том же Tx.
  const resumeScopeOnly = request.resumeAfterPayload !== true && "updateByRev" in request.reader
    && (request.name === "task.resume" || request.name === "campaign.resume");
  return { loadResume: command.loadResume, resumeScopeOnly };
}

export function createSnapshotLoader(deps: SnapshotDeps): (request: GuardRequest) => PermissionSnapshot | undefined {
  // execute создаёт новый Tx на команду. Производные области используют слои исходного guard.
  const profiles = new WeakMap<GuardRequest["reader"], CommandProfile>();
  function commandProfile(request: GuardRequest): CommandProfile {
    if (!("updateByRev" in request.reader)) return { request, profile: deps.profileLayers?.(request) };
    const saved = profiles.get(request.reader);
    if (saved && saved.request.actor === request.actor && saved.request.action === request.action
      && saved.request.name === request.name && saved.request.now === request.now) return saved;
    const profile = deps.profileLayers?.(request);
    const entry = { request, profile };
    profiles.set(request.reader, entry);
    return entry;
  }
  return (request: GuardRequest & { readonly linked?: boolean }) => {
    const command = commandProfile(request);
    const profile = command.profile;
    const resume = resumeSnapshot(command, request);
    const facts = resume ? undefined : loadFacts(request, deps.controllerNodeId ?? deps.controllerOf?.(request.reader));
    const layers = profile?.layers ?? DENY_ALL;
    return {
      ...resume,
      layers: request.linked === true ? linkedLayers(layers) : layers,
      invariantClass: profile?.invariantClass ?? "ordinary",
      ...(profile?.profileId === undefined ? {} : { profileId: profile.profileId }),
      ...(facts === undefined ? {} : { facts }),
    };
  };
}
