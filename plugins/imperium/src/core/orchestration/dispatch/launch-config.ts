// P3D-10, строка 18: конфигурация исполнителя и поручение из строк базы и наблюдений хоста. Ничего не пишет: пакет
// контекста, preflight P6A-04 и текст поручения собираются значениями до первой записи.
import type { Answer, PreflightSources } from "../../capabilities/effective/ports.ts";
import { preflight, type PreflightReady } from "../../capabilities/effective/preflight.ts";
import { buildBundle, type Bundle } from "../../context/bundle/build.ts";
import type { ItemInput } from "../../context/bundle/items.ts";
import { size as utf8Size } from "../../context/sanitizer.ts";
import type { AgentProfileRevision } from "../../organization/revision.ts";
import type { LaunchObservations } from "../../ports/launch.ts";
import { inRun, type StageBrief } from "../../ports/stage-brief.ts";
import { sha256Hex } from "../../storage/hash-chain.ts";
import { readSource } from "../../storage/profiles.ts";
import { typicalRoleDuties } from "../../domain/typical-role-duties.ts";
import { mapResourceNames } from "../../domain/role-resources.ts";
import { roleToolsetOf, type AttemptRoleVersion, type RoleVersion } from "../../domain/role-versions.ts";
import { roleProjectPaths } from "../../storage/role-toolset-read.ts";
import { readRoleVersion } from "../../storage/role-versions.ts";
import { readRoleSelection } from "../../storage/role-resources.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { assignmentRequest, oversizedBrief, type BriefRequest, type BriefRows, type CheckKind } from "./assignment-brief.ts";

interface Sourced {
  readonly id: string;
  readonly text: string;
  readonly author: string;
}

interface Criterion extends Sourced {
  readonly path: string | null;
  readonly kind: CheckKind | null;
}

export interface Requirement extends Sourced {
  readonly code: string;
}

/** Решения слоёв прав по действиям ревизии (P6A-12); `undefined` — слоёв нет, и пуск отклоняется. */
export type ActionDecisions = Extract<PreflightSources["actions"], { readonly ok: true }>["value"];

export type LaunchRights = (
  reader: SqlReader,
  input: { readonly taskId: string; readonly assignmentId: string; readonly revisionId: string; readonly providerId: string; readonly now: number },
) => ActionDecisions | undefined;

export interface ConfigInput {
  readonly task: { readonly id: string; readonly project_id: string; readonly title: string; readonly campaign_id: string };
  readonly contractRevId: string | null;
  readonly revision: AgentProfileRevision;
  readonly revisionId: string;
  readonly observations: LaunchObservations;
  readonly environmentRecorded: boolean;
  readonly bbProjectId: string;
  readonly hostId: string;
  readonly permissionMode: string;
  /** Права исполнителя над своей задачей — те же слои, что у команды. */
  readonly actions: ActionDecisions | undefined;
  /** Стадия конвейера и поручение проверки (К5, T1575). */
  readonly stage?: StageBrief;
}

export interface LaunchConfig {
  readonly ready: PreflightReady;
  readonly bundle: Bundle;
  readonly request: BriefRequest;
  readonly roleVersion?: AttemptRoleVersion;
}

export type ConfigResult =
  | { readonly ok: true; readonly value: LaunchConfig }
  | { readonly ok: false; readonly code: string; readonly params: Readonly<Record<string, string | number | boolean>> };

/** Коды preflight, не являющиеся машинными идентификаторами команды; исходный код остаётся в параметрах. */
const RENAMED: Readonly<Record<string, string>> = { ModelUnavailable: "model_unavailable", SkillMissing: "skill_missing" };

/** Активные требования принятой ревизии контракта кампании; порядок постоянный — от него зависят текст и хэши. */
const requirementsOf = (reader: SqlReader, campaignId: string, contractRevId: string): Requirement[] => reader.all<Requirement>(
  "SELECT id, code, text, created_by AS author FROM requirement WHERE campaign_id = ? AND contract_rev_id = ? AND status = 'active' ORDER BY code, id",
  [campaignId, contractRevId],
);

// D1044: столбец ожидаемого значения не читается — в поручение ему попасть неоткуда.
const criteriaOf = (reader: SqlReader, taskId: string): Criterion[] => reader.all<Criterion>(
  `SELECT c.id, c.text, c.created_by AS author, k.path, k.expect_kind AS kind FROM criterion c
     LEFT JOIN criterion_check k ON k.criterion_id = c.id AND k.criterion_version = c.version
    WHERE c.task_id = ? AND c.mandatory = 1 ORDER BY c.id`, [taskId],
);

const item = (kind: "requirement" | "contract", uri: string, projectId: string, source: Sourced, clean: (text: string) => string): ItemInput => {
  const text = clean(source.text);
  return {
    id: source.id, kind, category: "task", scope: projectId, author: source.author, access: "project",
    sizeBytes: utf8Size(text), sourceUri: `imperium://${uri}/${source.id}`, hash: sha256Hex(text),
  };
};

function packet(input: ConfigInput, requirements: readonly Requirement[], criteria: readonly Sourced[], clean: (text: string) => string): Bundle | undefined {
  if (input.contractRevId === null || requirements.length === 0) return undefined;
  const { project_id: projectId, id: taskId } = input.task;
  const built = buildBundle({
    projectId, taskId, contractRevId: input.contractRevId,
    items: [
      ...requirements.map((source) => item("requirement", "requirement", projectId, source, clean)),
      ...criteria.map((source) => item("contract", "criterion", projectId, source, clean)),
    ],
  });
  return built.ok ? built.value : undefined;
}

/** Привязки навыков ревизии из базы; запись без тела привязкой не является, и preflight откажет `SkillMissing`. */
function bindingsOf(reader: SqlReader, ids: readonly string[]): unknown[] {
  return ids.flatMap((id) => {
    const body = reader.get<{ body_json: string | null }>("SELECT body_json FROM skill_binding WHERE id = ?", [id])?.body_json;
    try {
      return typeof body === "string" ? [JSON.parse(body) as unknown] : [];
    } catch {
      return [];
    }
  });
}

const answer = <T>(value: T | null): Answer<T> => (value === null ? { ok: false } : { ok: true, value });

/** Источники preflight. Подключений MCP в срезе нет. Права — только показ в снимке: при исполнении их читают из базы. */
function sourcesOf(reader: SqlReader, input: ConfigInput, bundle: Bundle | undefined): PreflightSources {
  const { observations, revision } = input;
  return {
    models: answer(observations.models),
    executablePresent: answer(observations.executablePresent),
    catalog: answer(observations.catalog) as PreflightSources["catalog"],
    bindings: answer(bindingsOf(reader, revision.skills)),
    mcp: answer({ grants: [] }),
    // Запись режима среды только текущего запуска; нет её — источника нет (D749).
    launch: answer(input.environmentRecorded ? { allowed: true } : null),
    actions: answer(input.actions ?? null),
    bundle: answer(bundle === undefined ? { available: false as const } : { available: true as const, hash: bundle.manifestHash }),
    capacity: answer(true),
    isolation: answer({ enforced: false, evidence_ref: null }),
  };
}

/** Замечание последнего возврата на доработку (T1552). */
function returnNote(reader: SqlReader, taskId: string): string | null {
  return reader.get<{ note: string | null }>(`SELECT json_extract(payload_json, '$.comment') AS note FROM event
    WHERE action = 'review.reject' AND json_extract(payload_json, '$.new_attempt_id') IS NOT NULL
      AND EXISTS (SELECT 1 FROM json_each(event.entity_refs_json) ref WHERE json_extract(ref.value, '$.type') = 'task' AND json_extract(ref.value, '$.id') = ?)
    ORDER BY seq DESC LIMIT 1`, [taskId])?.note ?? null;
}

/** Пути стадии — с идентификатором этой заявки. */
function ofRun(stage: StageBrief, runId: string): StageBrief {
  const { output, materials, review } = stage;
  return {
    ...stage,
    ...(output === undefined ? {} : { output: inRun(output, runId) }),
    ...(materials === undefined ? {} : { materials: materials.map((path) => inRun(path, runId)) }),
    ...(review === undefined ? {} : { review: review.output === undefined ? review : { ...review, output: inRun(review.output, runId) } }),
  };
}

/** От спрашивающего чаще к не спрашивающему. */
const MODES = ["accept-edits", "auto", "full"];

/** Настройка владельца — нижняя граница: стадия может спрашивать реже, но не чаще, чем он выбрал. */
const widestMode = (chosen: string, stage: string | undefined): string =>
  stage !== undefined && MODES.indexOf(stage) > MODES.indexOf(chosen) ? stage : chosen;

function briefRows({ bbProjectId, hostId, permissionMode, revision, task, actions, stage }: ConfigInput, requirements: readonly Requirement[], criteria: readonly Criterion[]): BriefRows {
  return {
    bbProjectId, hostId, permissionMode: widestMode(permissionMode, stage?.permissionMode), ...(stage === undefined ? {} : { stage: ofRun(stage, task.campaign_id) }), providerId: revision.model.provider_id, model: revision.model.model_id,
    taskId: task.id, taskTitle: task.title, requirements, criteria, sections: revision.instructions.sections, limitChars: revision.knowledge.limits.brief_chars,
    allowedActions: (actions ?? []).flatMap((decision) => (decision.allowed ? [decision.action] : [])),
  };
}

function sourceRole(tx: Tx, revisionId: string, projectId: string): { brief: Pick<BriefRows, "roleResources" | "roleText" | "copiedDuties">; snapshot?: RoleVersion } {
  const source = readSource(tx, revisionId);
  if (source === undefined) return { brief: {} };
  const snapshot = readRoleVersion(tx, source.roleId);
  if (snapshot === undefined) return { brief: { roleResources: readRoleSelection(tx, source.roleId) } };
  const paths = snapshot.toolsetOrigin === "default" && (snapshot.typicalRoleId ?? snapshot.roleId) === "imperium-developer"
    ? roleProjectPaths(tx, projectId) : [];
  const { skills, servers } = roleToolsetOf(snapshot, paths);
  return { snapshot, brief: {
    roleResources: { skills, servers }, roleText: { duties: snapshot.duties, instructions: snapshot.instructions },
    ...(snapshot.typicalRoleId === undefined ? {} : { copiedDuties: typicalRoleDuties(snapshot.typicalRoleId) }),
  } };
}

function rolePin(snapshot: RoleVersion | undefined, revisionId: string, prompt: string, selected: BriefRows["roleResources"]): Pick<LaunchConfig, "roleVersion"> {
  return snapshot === undefined ? {} : { roleVersion: {
    roleId: snapshot.roleId, version: snapshot.version, roleHash: snapshot.hash,
    briefHash: sha256Hex(prompt), profileRevisionId: revisionId, selected,
  } };
}

export function launchConfig(tx: Tx, input: ConfigInput): ConfigResult {
  const cleaner = cleanerOf(tx);
  const clean = (text: string): string => cleaner?.text(text) ?? text;
  const requirements = input.contractRevId === null ? [] : requirementsOf(tx, input.task.campaign_id, input.contractRevId);
  const criteria = criteriaOf(tx, input.task.id);
  const role = sourceRole(tx, input.revisionId, input.task.project_id);
  const selected = role.brief.roleResources && mapResourceNames(role.brief.roleResources, clean);
  const rows = { ...briefRows(input, requirements, criteria), note: returnNote(tx, input.task.id), ...role.brief,
    ...(selected === undefined ? {} : { roleResources: selected }) };
  // Пакет чистит каждый текст: больше предела очистки до него не доходит.
  const heavy = oversizedBrief(rows);
  if (heavy !== undefined) return heavy;
  const bundle = packet(input, requirements, criteria, clean);
  const ready = preflight(input.revision, sourcesOf(tx, input, bundle));
  if (!ready.ok) {
    const params: Record<string, string> = { preflight: ready.code };
    if (ready.code === "preflight_unverified") params.sources = ready.missing.join(",");
    return { ok: false, code: RENAMED[ready.code] ?? ready.code, params };
  }
  const brief = assignmentRequest(rows, clean, text => cleaner === undefined ? text : cleaner.tryText(text));
  // Пакет есть: без него preflight ответил бы `bundle_unavailable`.
  if (!brief.ok) return brief;
  return { ok: true, value: { ready, bundle: bundle!, request: brief.request, ...rolePin(role.snapshot, input.revisionId, brief.request.prompt, selected) } };
}
