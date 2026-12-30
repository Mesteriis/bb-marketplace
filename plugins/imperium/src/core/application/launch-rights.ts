// P6A-12, проверка (16): права исполнителя для снимка пуска — по действиям ревизии, теми же слоями и той же проверкой, что
// права команды, над своей задачей. Снимок только показывает и входит в хэш: при исполнении право читается из базы заново.
import type { SqlReader } from "../storage/sql-port.ts";
import type { GuardRequest } from "./execute.ts";
import { loadFacts } from "./ops/snapshot.ts";
import { check } from "./permissions/guard.ts";
import { executorLayers, type ReadAuthority } from "./profile-layers.ts";
import { executorAssurance, type SubjectConfig } from "./subject.ts";

export interface LaunchRightsInput {
  readonly taskId: string;
  readonly assignmentId: string;
  readonly revisionId: string;
  /** Провайдер пуска: от него уровень исполнителя. */
  readonly providerId: string;
  readonly now: number;
}

export type LaunchRight =
  | { readonly action: string; readonly allowed: true }
  | { readonly action: string; readonly allowed: false; readonly reason: string };

export interface LaunchRightsDeps {
  readonly readAuthority: ReadAuthority;
  readonly attestedProviders: SubjectConfig["attestedProviders"];
}

/** Субъект, какого ещё нет: идентификаторы треда и попытки на решение слоёв не влияют. */
const PROSPECTIVE = "launch";

/** `undefined` — слоёв у ревизии нет (архив, расхождение с хэшем, чужое назначение): это не пустой перечень. */
export const createLaunchRights = ({ readAuthority, attestedProviders }: LaunchRightsDeps) =>
  (reader: SqlReader, { taskId, assignmentId, revisionId, providerId, now }: LaunchRightsInput): readonly LaunchRight[] | undefined => {
    const executor = executorLayers(reader, { taskId, assignmentId, authority: readAuthority(reader, revisionId) });
    if (executor === undefined) return undefined;
    const { profile, scope, actions } = executor;
    const actor = { kind: "agent", id: PROSPECTIVE, via: "tool", assurance: executorAssurance(reader, providerId, attestedProviders) } as const;
    return [...new Set(actions)].map((action): LaunchRight => {
      // Факты состояния (пауза, автор задачи, авторы результата) читает тот же загрузчик, что и для команды.
      const facts = loadFacts({ action, name: action, scope, reader } as GuardRequest);
      const result = check({ actor, attemptId: PROSPECTIVE, action, scope, now, snapshot: { ...profile, ...(facts === undefined ? {} : { facts }) } });
      if (result.allowed) return { action, allowed: true };
      return { action, allowed: false, reason: result.layer === undefined ? result.code : `${result.code}:${result.layer}` };
    });
  };
