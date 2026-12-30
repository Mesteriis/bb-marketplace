import { recordAssignmentEvent } from "./assignment-event.ts";
import { isPipeline } from "./pipeline-gate.ts";
// `application.execute` — единственный путь изменения состояния (ADR-0006 §2, ADR-0003 §1).
// Порядок в единице работы: субъект по свидетельству → повтор по `command_id` → проверка доказательства владельца → проверка
// права → обработчик → сверка `expected_rev` → намерения outbox → событие журнала → запись `Result` в `command_log`. Любой
// отказ или исключение откатывает всё вместе.
//
// Транспорт передаёт вторым аргументом свидетельство канала своей границы; кто действует, с каким уровнем и на каком
// основании, устанавливает функция установления в этой единице (P3B-05d). `actor` из тела отбрасывается (F-01).
//
// В `command_log` сохраняются `ok`, `accepted_pending` и закрытый перечень отказов (ADR-0006 §1, T217): доменные отказы
// обработчиков, `permission_denied` и `constraint_violation` (`rejected`, `retryable=false`) — отдельной короткой единицей
// после отката основной, с `event_id = null` (F-02). Не сохраняются временные исходы (`rejected` с `retryable=true`,
// `conflict`, `unknown`) и ошибки программы (`PROGRAM_ERROR_CODES`, `guard_invalid`): после исправления кода тот же
// `command_id` исполняется. Сбой записи отказа ответ не меняет, но сообщается через `reportPersistFailure`.
//
// Хранимый исход — `{ request_hash, result }`: хэш значимых элементов конверта (`name`, `scope`, `actor.kind`, `actor.id`, `actor.via`,
// `expected_rev`, `payload`; уровень уверенности, попытку и среду задаёт транспорт, поэтому они не сравниваются) отличает идентичный повтор от другой команды под тем же `command_id`. `issued_at`, `correlation_id`, `causation_id`
// не сравниваются: транспорт вправе пересобрать их при доставке.
import { canonicalJson, sha256Hex } from "../storage/hash-chain.ts";
import { appendEvent } from "../storage/journal.ts";
import { findCommand, recordCommand, type CommandRecord } from "../storage/command-log.ts";
import type { FailureOutcome } from "./assurance/lockout.ts";
import { confirmationOf } from "./assurance/confirmation.ts";
import { recordProofFailure, settleApproval, UNFIT_PROOF_REASONS, verifyOwnerProofTx, type ProofFailure, type TxVerifierDeps } from "./assurance/owner-proof.ts";
import { enqueue } from "../storage/outbox.ts";
import { InvalidArgument, type Tx, type UnitOfWork } from "../storage/unit-of-work.ts";
import { StorageBusyError, type SqlReader, type StorageError } from "../storage/sql-port.ts";
import { parseEnvelope, type ChannelEvidence, type CommandActor, type CommandEnvelope, type CommandScope } from "./envelope.ts";
import { OperationError, RevConflictError, operationError } from "./errors.ts";
import { unsignedConfirmation, type CommandFacts, type Operation, type OperationContext, type OperationOutcome, type OperationRegistry, type PendingIntent } from "./registry.ts";
import type { PermissionAction } from "./permissions/vocab.ts";
import { failed, isStoredResult, type ErrorParams, type Result } from "./result.ts";
import { denial } from "./guard-denial.ts";
import { runInContext } from "./handler-context.ts";
import { attemptOfBasis, type Established } from "./subject.ts";
import type { SubjectBoundary } from "./transports/actor-resolution.ts";
import { cleanerOf, SENSITIVE_PAYLOAD } from "../storage/sanitizer.ts";

export interface GuardRequest {
  /** Действие права, указанное при регистрации операции. */
  readonly action: string;
  readonly name: string;
  readonly actor: CommandActor;
  readonly scope: CommandScope;
  /** Только у `actor.kind = agent` с `attempt_id`: иначе прав попытки нет. */
  readonly attemptId: string | undefined;
  readonly now: number;
  /** Чтение состояния (роли, ревизии профилей) в той же единице работы. */
  readonly reader: SqlReader;
  /** Только у субъекта, установленного границей: команда, хэш, основание и проверенное доказательство. */
  readonly facts?: CommandFacts;
}

export type GuardDecision =
  | { readonly allowed: true; /** Попадает в `permission_json` события. */ readonly permission?: unknown }
  | { readonly allowed: false; readonly code: string; readonly params?: ErrorParams };

/** Проверка права (P3B-02 даёт настоящую). Обязательна: execute без неё не создаётся, права по умолчанию не выдаются. */
export type Guard = (request: GuardRequest) => GuardDecision;

export interface ApplicationDeps {
  readonly uow: UnitOfWork;
  readonly registry: OperationRegistry;
  readonly guard: Guard;
  /** Узел-источник событий этого экземпляра. */
  readonly originNodeId: string;
  readonly now: () => number;
  readonly newId: () => string;
  /**
   * Диагностика сбоя записи отказа (ADR-0006 §1): журнал хоста и счётчик health подключает P3D-01/P3D-07. Обязательна.
   * `name` — операция, `code` — код отказа, который не удалось сохранить; значения `payload` не передаются.
   */
  readonly reportPersistFailure: (failure: { readonly name: string; readonly code: string }) => void;
  /** Граница субъекта этой сборки (P3B-05d): свидетельства принимаются только от неё. */
  readonly boundary?: SubjectBoundary | undefined;
  /** Проверка доказательства владельца из свидетельства панели; без неё доказательство не принимается. */
  readonly ownerProof?: OwnerProofDeps | undefined;
}

export type OwnerProofDeps = Pick<TxVerifierDeps, "crypto" | "clusterId" | "nodeId" | "envMode" | "notifyProofFailureUnrecorded">;

export interface Application {
  /** `raw` — конверт из транспорта; `evidence` — свидетельство канала своей границы. `actor` из тела не читается. */
  execute(raw: unknown, evidence: ChannelEvidence): Result;
}

/** Результат плюс решение, сохранять ли его как исход команды (F-02). */
interface Outcome {
  readonly result: Result;
  readonly persist: boolean;
  /** Неверная подпись: учитывается своей единицей после отката. */
  readonly proofFailure?: { readonly failure: ProofFailure; readonly at: number };
}

/** Ошибки программы: отказ не сохраняется, исправленный код исполняет тот же `command_id` (ADR-0006 §1). */
const PROGRAM_ERROR_CODES: ReadonlySet<string> = new Set([
  "rev_unchecked", "command_id_reused", "internal_error", "invalid_argument", "invalid_envelope", "operation_failed",
]);


const outcome = (result: Result, persist = false): Outcome => ({ result, persist });
const reject = (code: string, params: ErrorParams = {}, retryable = false): Result =>
  failed("rejected", operationError(code, params, { retryable }));

/**
 * Детерминированный отказ: повтор того же конверта даст тот же ответ, поэтому его можно сохранить. Отказ из-за негодной подписи
 * таким не является — хэш запроса доказательства не включает, и та же команда с новой подписью вправе пройти (D818).
 */
const deterministic = (result: Result): boolean =>
  result.status === "rejected" && result.error?.retryable === false && !PROGRAM_ERROR_CODES.has(result.error.code) &&
  result.error.params.reason !== "guard_invalid" && !UNFIT_PROOF_REASONS.has(result.error.params.reason as string);

/** Параллельный писатель успел записать ту же команду: своя единица откатывается, отдаётся сохранённое. */
class ConcurrentReplay extends Error {
  readonly stored: CommandRecord;
  constructor(stored: CommandRecord) {
    super("command_log: команда уже записана");
    this.stored = stored;
  }
}

/** У агента, установленного границей, в хэш входят тред и основание (решение A): иной тред либо основание — другая команда. */
function agentBinding(subject: Established): object {
  if (subject.actor.kind !== "agent") return {};
  const { actor, basis } = subject;
  return { thread: actor.thread_ref ?? null, basis: basis === undefined ? null : { type: basis.type, id: basis.id } };
}

const requestHash = (envelope: CommandEnvelope, subject: Established): string =>
  sha256Hex(
    canonicalJson({
      name: envelope.name, scope: envelope.scope,
      actor: { kind: envelope.actor.kind, id: envelope.actor.id, via: envelope.actor.via },
      expected_rev: envelope.expected_rev ?? null, payload: envelope.payload, ...agentBinding(subject),
    }),
  );

/** Отказ очистки без списка известных значений временный: тот же `command_id` после чтения настроек проходит. */
const temporary = (error: StorageError, unlisted: () => boolean): boolean => error.reason === SENSITIVE_PAYLOAD && unlisted();

function fromStorage(error: StorageError, unlisted: () => boolean = () => false): Outcome {
  const reason: ErrorParams = error.reason === undefined ? {} : { reason: error.reason };
  switch (error.code) {
    case "conflict":
      return outcome(failed("conflict", operationError("rev_conflict", {}, { retryable: true })));
    case "invalid_argument":
      return outcome(reject("invalid_argument", reason, temporary(error, unlisted)));
    case "constraint_violation": {
      const result = failed("rejected", operationError("constraint_violation", {}, { originalDetail: error.reason ?? error.message }));
      return outcome(result, true);
    }
    case "safe_mode":
      return outcome(reject("safe_mode", reason, true));
    case "transaction_aborted":
      return outcome(failed("unknown", operationError("transaction_aborted", {}, { retryable: true, originalDetail: error.reason ?? error.message })));
    default:
      return outcome(failed("rejected", operationError("operation_failed", { storage_code: error.code }, { originalDetail: error.reason ?? error.message })));
  }
}

/** `bodyDone`: тело единицы завершилось — значит исключение пришло от фиксации, и исход действительно неизвестен (F-05). */
function fromThrown(error: unknown, bodyDone: boolean): Outcome {
  if (error instanceof OperationError) return outcome(failed("rejected", error.body), deterministic(failed("rejected", error.body)));
  if (error instanceof RevConflictError) {
    return outcome(failed("conflict", operationError("rev_conflict", error.params, { retryable: true })));
  }
  // P3B-04g: `BEGIN IMMEDIATE` не получил базу (или снят устаревший снимок) — ничего не применено. После тела исход неизвестен.
  if (error instanceof StorageBusyError && !bodyDone) return outcome(reject("storage_busy", {}, true));
  const detail = error instanceof Error ? error.message : String(error);
  // До фиксации исключение откатывает единицу — исход известен: ничего не применено. Повтор безопасен.
  // R-14: при сбое фиксации исход неизвестен и несёт код `transaction_aborted`, не `internal_error`.
  const code = bodyDone ? "transaction_aborted" : "internal_error";
  return outcome(failed(bodyDone ? "unknown" : "rejected", operationError(code, {}, { retryable: true, originalDetail: detail })));
}

/** Сохранённая запись → ответ: тот же запрос — прежний Result; иной — `command_id_reused`; повреждённая — unknown. */
function evaluateStored(stored: CommandRecord, hash: string): Result {
  const o = stored.outcome as { request_hash?: unknown; result?: unknown } | null;
  if (stored.name === "request_deleted") {
    return o?.request_hash && o.request_hash !== hash ? reject("command_id_reused") : reject("request_deleted");
  }
  if (typeof o !== "object" || o === null || typeof o.request_hash !== "string" || !isStoredResult(o.result)) {
    return failed("unknown", operationError("stored_outcome_malformed", {}, { originalDetail: "stored_outcome_malformed" }));
  }
  return o.request_hash === hash ? o.result : reject("command_id_reused");
}

/** Строго `=== true`: любой иной ответ guard — отказ. Возвращает `permission_json` события. */
function authorize(deps: ApplicationDeps, request: GuardRequest): unknown {
  const decision = deps.guard(request);
  if ((decision as { allowed?: unknown } | null | undefined)?.allowed !== true) throw denial(decision);
  return (decision as { permission?: unknown }).permission;
}

function assertSynchronous(outcome0: OperationOutcome): void {
  if (typeof (outcome0 as { then?: unknown } | undefined)?.then !== "function") return;
  (outcome0 as unknown as PromiseLike<unknown>).then(undefined, () => undefined);
  throw new InvalidArgument("Обработчик операции должен быть синхронным.", "async_handler");
}

/** Исполняет обработчик; F-03: гарантия `expected_rev` не зависит от аккуратности обработчика. */
function runHandler(deps: ApplicationDeps, tx: Tx, envelope: CommandEnvelope, operation: Operation, at: number, attemptId: string | undefined, facts: CommandFacts | undefined): OperationOutcome {
  let revChecked = false;
  const ctx: OperationContext = {
    tx, envelope, actor: envelope.actor, now: at, attemptId, newId: deps.newId, ...(facts === undefined ? {} : { facts }),
    checkRev(actual) {
      revChecked = true;
      if (envelope.expected_rev !== undefined && envelope.expected_rev !== actual) throw new RevConflictError(envelope.expected_rev, actual);
    },
  };
  const result0: OperationOutcome = runInContext(ctx, operation.handler);
  assertSynchronous(result0);
  if (!Array.isArray(result0?.entityRefs)) throw new Error(`Обработчик «${envelope.name}» не вернул entityRefs.`);
  if (envelope.expected_rev !== undefined && !revChecked) throw new OperationError(operationError("rev_unchecked"));
  return result0;
}

function enqueueIntents(deps: ApplicationDeps, tx: Tx, envelope: CommandEnvelope, pending: readonly PendingIntent[], at: number): void {
  for (const intent of pending) {
    enqueue(tx, {
      id: deps.newId(), kind: intent.kind, effectClass: intent.effectClass, payload: intent.payload, dedupeKey: intent.dedupeKey,
      ...(intent.targetNodeId === undefined ? {} : { targetNodeId: intent.targetNodeId }),
      correlationId: envelope.correlation_id, causationId: envelope.command_id, createdAt: at, createdBy: envelope.actor.id,
      origin: { kind: "command", nodeId: deps.originNodeId, subjectKind: envelope.actor.kind, subjectId: envelope.actor.id, commandId: envelope.command_id },
    });
  }
}

/** F-10: время записи команды — время ядра, не `issued_at` клиента. F-06: параллельный писатель успел раньше — откат своей единицы. */
function recordOutcome(tx: Tx, envelope: CommandEnvelope, hash: string, result: Result, at: number): void {
  const { campaign, task } = envelope.scope;
  const attempt = envelope.actor.attempt_id;
  const scope = campaign !== undefined || task !== undefined || attempt !== undefined
    ? Object.fromEntries(Object.entries({ campaign, task, attempt }).filter(([, value]) => value !== undefined)) : undefined;
  const recorded = recordCommand(
    tx,
    { commandId: envelope.command_id, name: envelope.name, actor: { ...envelope.actor }, expectedRev: envelope.expected_rev, issuedAt: at },
    { request_hash: hash, result, ...(scope === undefined ? {} : { scope }) },
  );
  if (recorded.recorded) return;
  const existing = findCommand(tx, envelope.command_id);
  if (existing !== undefined) throw new ConcurrentReplay(existing);
  throw new Error("command_log: запись команды не создана и не найдена");
}

/** Что нужно телу единицы: конверт с субъектом, хэш запроса и установленный субъект. */
interface Prepared {
  readonly envelope: CommandEnvelope;
  readonly hash: string;
  readonly subject: Established;
}

/** Ход команды вне единицы: чей субъект записать в отказ и дошло ли тело до конца. */
interface Run {
  prepared?: Prepared;
  bodyDone: boolean;
}

/** Ступень (i): конверт с субъектом и хэш — готовый либо отказ установления. */
type Identify = (reader: SqlReader) => Prepared | Outcome;

type Owner = NonNullable<CommandFacts["ownerProof"]>;

const proofRefused = (code: string, params: ErrorParams = {}): Result => reject("permission_denied", { ...params, reason: code });

/**
 * Ступень (iv): доказательство владельца в единице команды. Отказ не сохраняется и не повторяется транспортом: хэш запроса
 * доказательство не включает, а повтор той же неверной подписи вёл бы к блокировке (D446).
 */
function proveOwner(deps: ApplicationDeps, tx: Tx, prepared: Prepared, operation: Operation, at: number): Owner | Outcome {
  const proof = prepared.subject.proof;
  if (deps.ownerProof === undefined || proof === undefined) return outcome(proofRefused("unconfigured"));
  // Без среды подтверждение не записать: временный отказ до проверки подписи — nonce и счётчик неверных не тронуты.
  if (deps.ownerProof.envMode() === undefined) return outcome(reject("permission_denied", { reason: "env_mode_required" }, true));
  const verifier = { ...deps.ownerProof, originNodeId: deps.originNodeId, newId: deps.newId };
  const checked = verifyOwnerProofTx(tx, verifier, proof, prepared.envelope, operation.permissionAction as PermissionAction, at, prepared.hash);
  if (checked.ok) return { envMode: checked.value.env_mode, ...checked.term };
  if (checked.code === "command_replayed") return outcome(checked.stored);
  if (checked.code === "bad_signature" && "failure" in checked) {
    return { result: proofRefused(checked.code), persist: false, proofFailure: { failure: checked.failure, at } };
  }
  const until: ErrorParams = "locked_until" in checked && checked.locked_until !== undefined ? { locked_until: checked.locked_until } : {};
  return outcome(proofRefused(checked.code, until));
}

/** У владельца с проверенным доказательством субъект несёт его среду. */
function withOwner(prepared: Prepared, owner: Owner | undefined): Prepared {
  if (owner === undefined) return prepared;
  const { envelope } = prepared;
  return { ...prepared, envelope: { ...envelope, actor: { ...envelope.actor, env_mode: owner.envMode } } };
}

const factsOf = ({ envelope, hash, subject }: Prepared, owner: Owner | undefined): CommandFacts =>
  ({ commandId: envelope.command_id, requestHash: hash, assurance: envelope.actor.assurance, basis: subject.basis, ownerProof: owner });

/** Новое назначение удостоверяет та же команда, которая записала переход карточки. */
function recordReplacements(deps: ApplicationDeps, tx: Tx, envelope: CommandEnvelope, at: number, events: OperationOutcome["assignmentEvents"]): void {
  if (!events?.length) return;
  const ownerRetry = envelope.name === "pipeline.run.repeat" && envelope.actor.kind === "user";
  const pipelineReturn = envelope.name === "review.reject" && isPipeline(envelope.actor);
  if (!ownerRetry && !pipelineReturn) throw new Error("Событие назначения допустимо только при возврате конвейера или повторе владельца.");
  for (const event of events) recordAssignmentEvent(tx, { envelope, at, nodeId: deps.originNodeId, id: deps.newId() }, event);
}

/** Ступени (v), (vi): право → обработчик → намерения → событие → запись команды. */
function apply(deps: ApplicationDeps, tx: Tx, prepared: Prepared, operation: Operation, facts: CommandFacts, at: number, eventId: string): Result {
  const { envelope, hash } = prepared;
  const attemptId = attemptOfBasis(facts.basis);
  const admitted = operation.admit?.({ reader: tx, envelope, attemptId, toolModel: prepared.subject.toolModel });
  if (admitted) {
    const result: Result = { status: "ok", entity_refs: admitted.repeated, event_id: null };
    recordOutcome(tx, envelope, hash, result, at);
    return result;
  }
  const permission = authorize(deps, {
    action: operation.permissionAction, name: envelope.name, actor: envelope.actor, scope: envelope.scope, attemptId, now: at, reader: tx, facts,
  });
  const result0 = runHandler(deps, tx, envelope, operation, at, attemptId, facts);
  recordReplacements(deps, tx, envelope, at, result0.assignmentEvents);
  const pending = result0.pending ?? [];
  enqueueIntents(deps, tx, envelope, pending, at);
  const status = pending.length > 0 ? "accepted_pending" : "ok";
  const refs = result0.entityRefs.map((r) => ({ type: r.type, id: r.id, rev: r.rev }));
  appendEvent(tx, {
    id: eventId, originNodeId: deps.originNodeId, sourceTs: at, receivedTs: at, confidence: result0.confidence ?? "observed",
    actor: { ...envelope.actor }, action: envelope.name, reason: result0.reason,
    ...(permission === undefined ? {} : { permission }),
    commandId: envelope.command_id, correlationId: envelope.correlation_id, causationId: envelope.causation_id,
    entityRefs: refs, result: status, payload: result0.payload,
  });
  if (prepared.subject.proof !== undefined) settleApproval(tx, envelope.command_id, status, at);
  const result: Result = { status, entity_refs: refs, ...(result0.newRev === undefined ? {} : { new_rev: result0.newRev }), event_id: eventId };
  recordOutcome(tx, envelope, hash, result, at);
  return result;
}

function refuseDenied({ denied }: Established): void {
  if (denied !== undefined) throw new OperationError(operationError("permission_denied", { reason: denied }));
}

/** Тело единицы работы (ADR-0003 §1): субъект → хэш → повтор → доказательство → право → обработчик → событие → запись. */
function unitBody(deps: ApplicationDeps, identify: Identify, operation: Operation, run: Run) {
  return (tx: Tx): Outcome => {
    const identified = identify(tx);
    if ("result" in identified) return identified;
    run.prepared = identified;
    // Повтор: ничего не исполняется и не пишется; идёт раньше проверки доказательства и его nonce.
    const stored = findCommand(tx, identified.envelope.command_id);
    if (stored !== undefined) return outcome(evaluateStored(stored, identified.hash));
    // Отложенный отказ установления: после поиска повтора, до доказательства и права. Сохраняется обычным путём.
    refuseDenied(identified.subject);
    const at = deps.now();
    const eventId = deps.newId();
    const asked = confirmationOf(tx, identified.envelope.name, identified.envelope.command_id, identified.subject);
    // Отказ не сохраняется: окно повторит ту же команду уже с подтверждением.
    if (asked.kind === "required") return outcome(proofRefused("confirmation_required", { method: asked.method }));
    const proof = asked.kind === "proof" ? identified.subject.proof : undefined;
    const signed = { ...identified, subject: { ...identified.subject, proof } };
    const owner = asked.kind === "unsigned" ? unsignedConfirmation(at) : proof === undefined ? undefined : proveOwner(deps, tx, signed, operation, at);
    if (owner !== undefined && "result" in owner) return owner;
    const prepared = withOwner(signed, owner);
    run.prepared = prepared;
    const result = apply(deps, tx, prepared, operation, factsOf(prepared, owner), at, eventId);
    run.bodyDone = true;
    return outcome(result);
  };
}

/** Отдельная короткая единица после отката основной. Сбой записи ответ не меняет, но не проходит без следа (R2-03). */
function persistRejected(deps: ApplicationDeps, envelope: CommandEnvelope, hash: string, result: Result): void {
  let stored = false;
  try {
    stored = deps.uow.run((tx) =>
      recordCommand(
        tx,
        { commandId: envelope.command_id, name: envelope.name, actor: { ...envelope.actor }, expectedRev: envelope.expected_rev, issuedAt: deps.now() },
        { request_hash: hash, result },
      ),
    ).ok;
  } catch {
    stored = false;
  }
  if (stored) return;
  try {
    deps.reportPersistFailure({ name: envelope.name, code: result.error?.code ?? "unknown" });
  } catch {
    /* диагностика не меняет ответ клиенту */
  }
}

/** Конверт разбирается до установления субъекта: на его месте заготовка, в команду она не попадает. */
const UNSET: CommandActor = { kind: "user", id: "unset", via: "cli", assurance: "A0" };

function parsedEnvelope(raw: unknown): { readonly envelope: CommandEnvelope } | Result {
  const parsed = parseEnvelope(raw, UNSET);
  if (!parsed.ok) return reject("invalid_envelope", { field: parsed.detail });
  try {
    // Тело без канонической формы в хэш запроса не войдёт: отказ до открытия единицы.
    canonicalJson({ scope: parsed.value.scope, payload: parsed.value.payload });
  } catch {
    return reject("invalid_envelope", { field: "payload" });
  }
  return { envelope: parsed.value };
}

/** Повтор известной команды отдаётся и без операции (её могли снять с регистрации); иначе — отказ неизвестной операции. */
function withoutOperation(deps: ApplicationDeps, identify: Identify): Result {
  return deps.uow.read((reader) => {
    const identified = identify(reader);
    if ("result" in identified) return identified.result;
    const stored = findCommand(reader, identified.envelope.command_id);
    return stored !== undefined ? evaluateStored(stored, identified.hash) : reject("unknown_operation", { name: identified.envelope.name }, true);
  });
}

/** В безопасном режиме запись закрыта, но субъект устанавливается чтением и сохранённый исход отдаётся по тому же правилу. */
function readOnlyReplay(deps: ApplicationDeps, identify: Identify, refusal: StorageError): Outcome {
  return deps.uow.read((reader) => {
    const identified = identify(reader);
    if ("result" in identified) return identified;
    const stored = findCommand(reader, identified.envelope.command_id);
    return stored !== undefined ? outcome(evaluateStored(stored, identified.hash)) : fromStorage(refusal);
  });
}

function runCommand(deps: ApplicationDeps, identify: Identify, operation: Operation, run: Run): Outcome {
  // P3B-04g: операция, пишущая граф, открывает единицу с BEGIN IMMEDIATE; установление субъекта идёт внутри неё.
  const done = deps.uow.run(unitBody(deps, identify, operation, run), { immediate: operation.immediate === true });
  if (done.ok) return done.value;
  return done.error.code === "safe_mode" ? readOnlyReplay(deps, identify, done.error) : fromStorage(done.error, () => cleanerOf(deps.uow)?.dirty("") === true);
}

/** Отказ двойника или хранилища при учёте не меняет ответ: команда всё равно отклонена, а незаписанный счётчик виден. */
function recordedProofFailure(deps: ApplicationDeps, failure: ProofFailure, at: number): FailureOutcome | undefined {
  try {
    return recordProofFailure({ uow: deps.uow, originNodeId: deps.originNodeId, newId: deps.newId }, failure, at);
  } catch {
    return undefined;
  }
}

/** Учёт неверной подписи своей единицей после отката; не записался — признак в ответе и диагностика хоста. */
function accountProof(deps: ApplicationDeps, out: Outcome): Result {
  if (out.proofFailure === undefined) return out.result;
  const { failure, at } = out.proofFailure;
  const counted = recordedProofFailure(deps, failure, at);
  // Неверная, с которой начинается пауза, сама называет её конец: окно считает сразу (T1566).
  if (counted !== undefined) {
    return counted.lockedUntil === undefined ? out.result : proofRefused("bad_signature", { locked_until: counted.lockedUntil });
  }
  try {
    deps.ownerProof?.notifyProofFailureUnrecorded({
      reason: "proof_failure_unrecorded", counter_key: failure.counter_key, actor: failure.actor, correlation_id: failure.correlation_id,
    });
  } catch {
    /* диагностика не меняет ответ клиенту */
  }
  return proofRefused("bad_signature", { proof_failure_unrecorded: true });
}

function settle(deps: ApplicationDeps, name: string, identify: Identify): Result {
  const operation = deps.registry.get(name);
  const run: Run = { bodyDone: false };
  let out: Outcome;
  try {
    if (operation === undefined) return withoutOperation(deps, identify);
    out = runCommand(deps, identify, operation, run);
  } catch (error) {
    out = error instanceof ConcurrentReplay && run.prepared !== undefined
      ? outcome(evaluateStored(error.stored, run.prepared.hash))
      : fromThrown(error, run.bodyDone);
  }
  if (out.persist && run.prepared !== undefined) persistRejected(deps, run.prepared.envelope, run.prepared.hash, out.result);
  return accountProof(deps, out);
}

function identification(boundary: SubjectBoundary, envelope: CommandEnvelope, evidence: ChannelEvidence): Identify {
  return (reader) => {
    const found = boundary.establish(reader, evidence, envelope.scope);
    if (!found.ok) return outcome(reject(found.code, found.params, found.retryable));
    const established = { ...envelope, actor: found.subject.actor };
    return { envelope: established, hash: requestHash(established, found.subject), subject: found.subject };
  };
}

/** Принадлежность свидетельства экземпляру сверяется до чтения команды, субъект устанавливается в её транзакции. */
function executeIssued(deps: ApplicationDeps, raw: unknown, evidence: ChannelEvidence): Result {
  const { boundary } = deps;
  if (boundary === undefined || !boundary.owns(evidence)) return reject("invalid_envelope", { field: "actor" });
  const parsed = parsedEnvelope(raw);
  if (!("envelope" in parsed)) return parsed;
  return settle(deps, parsed.envelope.name, identification(boundary, parsed.envelope, evidence));
}

/** Ответ в том виде, в каком он лёг в журнал команд: первый и повторный — из одной очистки (P7-08b). */
function answered(deps: ApplicationDeps, result: Result): Result {
  return cleanerOf(deps.uow)?.record(result) ?? result;
}

export function createApplication(deps: ApplicationDeps): Application {
  return { execute: (raw, evidence) => answered(deps, executeIssued(deps, raw, evidence)) };
}
