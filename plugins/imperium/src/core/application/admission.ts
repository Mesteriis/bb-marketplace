// P7-14, выход (6), D749: предварительный допуск команды в читающей единице — до чтений хоста. Ничего не пишет и
// доказательство не расходует. Решения не принимает: решает `execute` с полной проверкой и расходом доказательства; при
// отказе допуска вызывающий не читает хост, а `execute` сам отдаёт свой ответ. Общий для `check.run` и `task.accept`.
import { findCommand } from "../storage/command-log.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { inspectOwnerProof } from "./assurance/owner-proof.ts";
import { parseEnvelope, type ChannelEvidence, type CommandActor, type CommandEnvelope, type CommandScope } from "./envelope.ts";
import { OperationError, RevConflictError, operationError } from "./errors.ts";
import type { Guard, OwnerProofDeps } from "./execute.ts";
import { denial } from "./guard-denial.ts";
import type { PermissionAction } from "./permissions/vocab.ts";
import { unsignedConfirmation, type CommandFacts, type OperationContext } from "./registry.ts";
import { failed, type Result } from "./result.ts";
import { attemptOfBasis, type Established } from "./subject.ts";
import type { SubjectBoundary } from "./transports/actor-resolution.ts";

export interface AdmissionDeps {
  /** Читающая единица работы. */
  readonly read: <T>(fn: (reader: SqlReader) => T) => T;
  readonly boundary: SubjectBoundary;
  readonly ownerProof: OwnerProofDeps | undefined;
  /** Тот же проверяющий прав, что у `execute`. */
  readonly guard: Guard;
  readonly now: () => number;
}

export interface AdmissionRule {
  readonly name: string;
  readonly action: PermissionAction;
  /** Условия цели, читаемые из базы; отказ — исключение. */
  readonly goal: (ctx: OperationContext & { allowsTarget(scope: CommandScope): boolean }) => void;
}

/** Конверт разбирается до установления субъекта: на его месте заготовка, в команду она не попадает. */
const UNSET: CommandActor = { kind: "user", id: "unset", via: "cli", assurance: "A0" };

interface Proven {
  readonly actor: CommandActor;
  readonly ownerProof: CommandFacts["ownerProof"];
}

/** Субъект с проверенным читающей проверкой доказательством; `undefined` — допуска нет. */
function proven(deps: AdmissionDeps, rule: AdmissionRule, reader: SqlReader, envelope: CommandEnvelope, subject: Established, now: number): Proven | undefined {
  if (subject.unsigned === true) {
    const ownerProof = unsignedConfirmation(now);
    return { actor: { ...subject.actor, env_mode: ownerProof.envMode }, ownerProof };
  }
  if (subject.proof === undefined) return { actor: subject.actor, ownerProof: undefined };
  const envMode = deps.ownerProof?.envMode();
  if (deps.ownerProof === undefined || envMode === undefined) return undefined;
  const seen = inspectOwnerProof(reader, deps.ownerProof, subject.proof, envelope, rule.action, now);
  return seen.ok ? { actor: { ...subject.actor, env_mode: seen.envMode }, ownerProof: { envMode: seen.envMode, ...seen.term } } : undefined;
}

function admitted(deps: AdmissionDeps, rule: AdmissionRule, reader: SqlReader, parsed: CommandEnvelope, evidence: ChannelEvidence): boolean {
  // Повтор известной команды отдаёт `execute` — наблюдение для него не собирается.
  if (findCommand(reader, parsed.command_id) !== undefined) return false;
  const found = deps.boundary.establish(reader, evidence, parsed.scope);
  if (!found.ok || found.subject.denied !== undefined) return false;
  const now = deps.now();
  const owner = proven(deps, rule, reader, { ...parsed, actor: found.subject.actor }, found.subject, now);
  if (owner === undefined) return false;
  const envelope = { ...parsed, actor: owner.actor };
  const attemptId = attemptOfBasis(found.subject.basis);
  const facts: CommandFacts = {
    // Хэш запроса нужен только записи исхода в `execute`: здесь ничего не записывается.
    commandId: envelope.command_id, requestHash: "", assurance: owner.actor.assurance, basis: found.subject.basis, ownerProof: owner.ownerProof,
  };
  const decide = (scope: CommandScope) => deps.guard({ action: rule.action, name: envelope.name, actor: owner.actor, scope, attemptId, now, reader, facts });
  const allowsTarget = (scope: CommandScope): boolean => decide(scope).allowed === true;
  const decision = decide(envelope.scope);
  if (decision.allowed !== true) throw denial(decision);
  rule.goal({
    // Условия цели только читают: писателя им не дано.
    tx: reader as Tx, envelope, actor: owner.actor, now, attemptId, facts, allowsTarget,
    checkRev(actual) {
      if (envelope.expected_rev !== undefined && envelope.expected_rev !== actual) throw new RevConflictError(envelope.expected_rev, actual);
    },
    newId: () => {
      throw new Error("Предварительный допуск ничего не пишет.");
    },
  });
  return true;
}

/** `false` — допуска нет без названной причины; отказ по правам и условиям цели — исключение. */
function checkedAdmission(deps: AdmissionDeps, rule: AdmissionRule, raw: unknown, evidence: ChannelEvidence): boolean {
  if (!deps.boundary.owns(evidence)) return false;
  const parsed = parseEnvelope(raw, UNSET);
  if (!parsed.ok || parsed.value.name !== rule.name) return false;
  return deps.read((reader) => admitted(deps, rule, reader, parsed.value, evidence));
}

/** Можно ли читать хост ради этой команды. Любой отказ и любой сбой — «нет». */
export function admit(deps: AdmissionDeps, rule: AdmissionRule, raw: unknown, evidence: ChannelEvidence): boolean {
  try {
    return checkedAdmission(deps, rule, raw, evidence);
  } catch {
    return false;
  }
}

/**
 * Отказ, который команда получит по правам и строкам базы при любом подтверждении владельца: до окна системы о такой не
 * спрашивают. `undefined` — заранее отказ не назвать, решает `execute`.
 */
export function foreseenRefusal(deps: AdmissionDeps, rule: AdmissionRule, raw: unknown, evidence: ChannelEvidence): Result | undefined {
  try {
    checkedAdmission(deps, rule, raw, evidence);
    return undefined;
  } catch (error) {
    if (error instanceof OperationError) return failed("rejected", error.body);
    if (error instanceof RevConflictError) return failed("conflict", operationError("rev_conflict", error.params, { retryable: true }));
    return undefined;
  }
}
