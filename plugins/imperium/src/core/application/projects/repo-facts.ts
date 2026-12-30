// P3B-09 (4): факты репозитория — снимок одного вызова. Порт источника (реализация — P3C-09), ячейка снимка и серверная
// обёртка `project.bind`: факты собираются до команды, `execute` синхронный, поэтому чужой вызов снимка не видит.
// Git здесь не вызывается: репозиторий читает только источник.
import { z } from "zod";
import { findCommand } from "../../storage/command-log.ts";
import { canonicalJson } from "../../storage/hash-chain.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";
import { operationError } from "../errors.ts";
import { parseEnvelope, type ChannelEvidence, type CommandActor, type CommandEnvelope } from "../envelope.ts";
import type { Application } from "../execute.ts";
import type { ErrorParams, Result } from "../result.ts";
import { checkedId, type SubjectBoundary } from "../transports/actor-resolution.ts";
import { readAnchor, type ObjectFormat } from "./repo-identity.ts";
import { REPO_CONFIG_FILES, REPO_CONFIG_ISSUES, REPO_REFUSALS, REPO_SETTING_NAME, type RepoRefusal } from "./repo-refusals.ts";

export { REPO_REFUSALS, storedAddress, type RepoRefusal } from "./repo-refusals.ts";

export interface RepoFactsRequest {
  readonly nodeId: string;
  readonly bbProjectId: string;
  readonly expectedSource?: { readonly hostId: string; readonly path: string };
  /** Опорный коммит якоря: спрашивается только у привязки к проекту с якорем. */
  readonly anchorCommit?: string;
}

export interface RepoFacts {
  readonly nodeId: string;
  readonly bbProjectId: string;
  /** `null` — удалённого адреса нет; адрес, который нельзя прочитать, источник отдаёт отказом. */
  readonly sourceRef: string | null;
  readonly objectFormat: ObjectFormat;
  readonly headCommit: string | undefined;
  /** Корневые коммиты, достижимые из текущего. */
  readonly roots: readonly string[];
  readonly incomplete: boolean;
  /** Сведения об опорном коммите якоря; `ancestor` — он предок текущего коммита либо совпадает с ним. */
  readonly anchor?: {
    readonly commit: string;
    readonly present: boolean;
    readonly ancestor: boolean;
    readonly commonHistory?: true | undefined;
    readonly roots: readonly string[];
  } | undefined;
}

export type RepoAnswer = RepoFacts | RepoRefusal;

/** Порт доверенных фактов. Отказ — названная причина; без причины — `undefined` либо отклонённый промис. */
export interface RepoFactsSource {
  collect(request: RepoFactsRequest): Promise<RepoAnswer | undefined>;
}

/** Причина, имя ключа и метка файла. Текст Git, адрес и подраздел ключа наружу не выходят. */
export function refusalParams({ refused, setting, configFile, configIssue }: RepoRefusal): ErrorParams {
  if (!REPO_REFUSALS.includes(refused)) return {};
  if (refused !== "repo_config_not_allowed") return { reason: refused };
  return {
    reason: refused,
    ...(setting !== undefined && REPO_SETTING_NAME.test(setting) ? { setting } : {}),
    ...(configFile !== undefined && REPO_CONFIG_FILES.includes(configFile) ? { configFile } : {}),
    ...(configIssue !== undefined && REPO_CONFIG_ISSUES.includes(configIssue) ? { configIssue } : {}),
  };
}

export interface RepoFactsSnapshot {
  readonly intent: string;
  readonly facts: RepoAnswer;
}

/** Единственная ячейка: снимок отдаётся один раз и только команде с тем же намерением. */
export interface RepoFactsSlot {
  put(snapshot: RepoFactsSnapshot): void;
  take(intent: string): RepoAnswer | undefined;
  clear(): void;
}

export function createRepoFactsSlot(): RepoFactsSlot {
  let held: RepoFactsSnapshot | undefined;
  return {
    put: (snapshot) => void (held = snapshot),
    take: (intent) => {
      if (held?.intent !== intent) return undefined;
      const { facts } = held;
      held = undefined;
      return facts;
    },
    clear: () => void (held = undefined),
  };
}

/** Намерение команды: поля хэша запроса без субъекта — обёртка его не знает. */
export const projectIntent = ({ command_id, name, scope, payload, expected_rev }: CommandEnvelope): string =>
  canonicalJson({ command_id, name, scope, payload, expected_rev: expected_rev ?? null });

const identifier = z.string().refine((value) => checkedId(value) !== undefined);

/** Тело `project.bind`: только идентификаторы и имя нового проекта; ровно одно из `project_id` и `new_project_name`. */
export const bindSchema = z.strictObject({
  project_id: identifier.optional(), new_project_name: z.string().optional(), node_id: identifier, bb_project_id: identifier,
}).refine((body) => (body.project_id === undefined) !== (body.new_project_name === undefined));

export interface ProjectBinderDeps {
  readonly uow: Pick<UnitOfWork, "read">;
  readonly application: Pick<Application, "execute">;
  readonly boundary: Pick<SubjectBoundary, "owns">;
  readonly source: RepoFactsSource;
  readonly slot: RepoFactsSlot;
}

/** Конверт разбирается только ради тела и намерения: субъект этой заготовки никуда не идёт. */
const UNSET: CommandActor = { kind: "user", id: "unset", via: "ui", assurance: "A0" };

interface Collection {
  readonly envelope: CommandEnvelope;
  readonly request: RepoFactsRequest;
}

/** Что спросить у источника; `undefined` — команда уже исполнена либо откажет без фактов. */
function collection(reader: SqlReader, envelope: CommandEnvelope, body: z.output<typeof bindSchema>): Collection | undefined {
  if (findCommand(reader, envelope.command_id) !== undefined) return undefined;
  const request = { nodeId: body.node_id, bbProjectId: body.bb_project_id };
  if (body.project_id === undefined) return { envelope, request };
  const anchor = readAnchor(reader, body.project_id);
  return anchor === undefined ? undefined : { envelope, request: { ...request, anchorCommit: anchor.base } };
}

/** Источник опрашивается только ради `project.bind` из панели этого экземпляра с годным конвертом и телом. */
function wanted(deps: ProjectBinderDeps, raw: unknown, evidence: ChannelEvidence): Collection | undefined {
  if (!deps.boundary.owns(evidence) || evidence.channel !== "rpc") return undefined;
  const parsed = parseEnvelope(raw, UNSET);
  if (!parsed.ok || parsed.value.name !== "project.bind") return undefined;
  const body = bindSchema.safeParse(parsed.value.payload);
  if (!body.success) return undefined;
  return deps.uow.read((reader) => collection(reader, parsed.value, body.data));
}

/** Неизменяемая копия: источник не меняет уже принятое; у отказа берутся только причина и настройка. */
function frozen(facts: RepoAnswer): RepoAnswer {
  if ("refused" in facts) {
    const { refused, setting, configFile, configIssue } = facts;
    return Object.freeze({ refused, setting, configFile, configIssue });
  }
  const anchor = facts.anchor === undefined ? undefined : Object.freeze({ ...facts.anchor, roots: Object.freeze([...facts.anchor.roots]) });
  return Object.freeze({ ...facts, roots: Object.freeze([...facts.roots]), anchor });
}

async function collected(source: RepoFactsSource, request: RepoFactsRequest): Promise<RepoAnswer | undefined> {
  try {
    const answer = await source.collect(request);
    return answer === undefined ? undefined : frozen(answer);
  } catch {
    return undefined;
  }
}

/** Тот же ответ, что у оборванного чтения источника: фактов нет, повтор уместен. */
const abandoned = (): Result => ({
  status: "rejected", entity_refs: [], event_id: null,
  error: operationError("repo_facts_unavailable", { reason: "host_no_answer" }, { retryable: true }),
});

/** `cancelled` — вызывающий ушёл либо запуск выгружен, пока читали репозиторий: после этого не пишется ничего. */
export function createProjectBinder(deps: ProjectBinderDeps): (raw: unknown, evidence: ChannelEvidence, cancelled?: () => boolean) => Promise<Result> {
  return async (raw, evidence, cancelled = () => false) => {
    const run = (): Result => deps.application.execute(raw, evidence);
    const pending = wanted(deps, raw, evidence);
    if (pending === undefined) return run();
    const facts = await collected(deps.source, pending.request);
    if (cancelled()) return abandoned();
    if (facts === undefined) return run();
    deps.slot.put({ intent: projectIntent(pending.envelope), facts });
    try {
      return run();
    } finally {
      deps.slot.clear();
    }
  };
}
