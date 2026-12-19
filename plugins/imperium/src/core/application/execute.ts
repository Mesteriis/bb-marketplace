// `application.execute` — единственный путь изменения состояния (ADR-0006 §2, ADR-0003 §1).
// Порядок в единице работы: повтор по `command_id` → проверка права → обработчик → сверка `expected_rev` → намерения outbox →
// событие журнала → запись `Result` в `command_log`. Любой отказ или исключение откатывает всё вместе.
//
// Субъект (`actor`, `assurance`) определяет транспорт и передаёт вторым аргументом; из тела он отбрасывается (F-01).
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
import { enqueue } from "../storage/outbox.ts";
import { InvalidArgument, type Tx, type UnitOfWork } from "../storage/unit-of-work.ts";
import type { SqlReader, StorageError } from "../storage/sql-port.ts";
import { parseEnvelope, type CommandActor, type CommandEnvelope, type CommandScope, type ResolvedActor } from "./envelope.ts";
import { OperationError, RevConflictError, operationError } from "./errors.ts";
import type { Operation, OperationContext, OperationOutcome, OperationRegistry } from "./registry.ts";
import { failed, isStoredResult, type ErrorParams, type Result } from "./result.ts";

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
}

export interface Application {
  /** `raw` — конверт из транспорта; `actor` — субъект, разрешённый транспортом (`actor` из тела не читается). */
  execute(raw: unknown, actor: ResolvedActor): Result;
}

/** Результат плюс решение, сохранять ли его как исход команды (F-02). */
interface Outcome {
  readonly result: Result;
  readonly persist: boolean;
}

/** Ошибки программы: отказ не сохраняется, исправленный код исполняет тот же `command_id` (ADR-0006 §1). */
const PROGRAM_ERROR_CODES: ReadonlySet<string> = new Set([
  "rev_unchecked", "command_id_reused", "internal_error", "invalid_argument", "invalid_envelope", "operation_failed",
]);

const UNSTABLE_GUARD_REASONS: ReadonlySet<string> = new Set(["snapshot_unavailable", "env_mode_required", "guard_invalid"]);

const outcome = (result: Result, persist = false): Outcome => ({ result, persist });
const reject = (code: string, params: ErrorParams = {}, retryable = false): Result =>
  failed("rejected", operationError(code, params, { retryable }));

/** Детерминированный отказ: повтор того же конверта даст тот же ответ, поэтому его можно сохранить. */
const deterministic = (result: Result): boolean =>
  result.status === "rejected" && result.error?.retryable === false && !PROGRAM_ERROR_CODES.has(result.error.code) &&
  result.error.params.reason !== "guard_invalid";

/** Параллельный писатель успел записать ту же команду: своя единица откатывается, отдаётся сохранённое. */
class ConcurrentReplay extends Error {
  readonly stored: CommandRecord;
  constructor(stored: CommandRecord) {
    super("command_log: команда уже записана");
    this.stored = stored;
  }
}

const requestHash = (envelope: CommandEnvelope): string =>
  sha256Hex(
    canonicalJson({
      name: envelope.name, scope: envelope.scope,
      actor: { kind: envelope.actor.kind, id: envelope.actor.id, via: envelope.actor.via },
      expected_rev: envelope.expected_rev ?? null, payload: envelope.payload,
    }),
  );

function fromStorage(error: StorageError): Outcome {
  const reason: ErrorParams = error.reason === undefined ? {} : { reason: error.reason };
  switch (error.code) {
    case "conflict":
      return outcome(failed("conflict", operationError("rev_conflict", {}, { retryable: true })));
    case "invalid_argument":
      return outcome(reject("invalid_argument", reason));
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
    return outcome(failed("conflict", operationError("rev_conflict", { expected: error.expected, actual: error.actual }, { retryable: true })));
  }
  const detail = error instanceof Error ? error.message : String(error);
  // До фиксации исключение откатывает единицу — исход известен: ничего не применено. Повтор безопасен.
  // R-14: при сбое фиксации исход неизвестен и несёт код `transaction_aborted`, не `internal_error`.
  const code = bodyDone ? "transaction_aborted" : "internal_error";
  return outcome(failed(bodyDone ? "unknown" : "rejected", operationError(code, {}, { retryable: true, originalDetail: detail })));
}

/** Сохранённая запись → ответ: тот же запрос — прежний Result; иной — `command_id_reused`; повреждённая — unknown. */
function evaluateStored(stored: CommandRecord, hash: string): Result {
  const o = stored.outcome as { request_hash?: unknown; result?: unknown } | null;
  if (typeof o !== "object" || o === null || typeof o.request_hash !== "string" || !isStoredResult(o.result)) {
    return failed("unknown", operationError("stored_outcome_malformed", {}, { originalDetail: "stored_outcome_malformed" }));
  }
  return o.request_hash === hash ? o.result : reject("command_id_reused");
}

export function createApplication(deps: ApplicationDeps): Application {
  const { uow, registry, guard, originNodeId, now, newId, reportPersistFailure } = deps;

  const inUnit = (envelope: CommandEnvelope, hash: string, operation: Operation, done: () => void) => (tx: Tx): Outcome => {
    // Шаг 1 (ADR-0003 §1): повтор. Ничего не исполняется и не пишется.
    const stored = findCommand(tx, envelope.command_id);
    if (stored !== undefined) return outcome(evaluateStored(stored, hash));

    const at = now();
    const eventId = newId();
    const attemptId = envelope.actor.kind === "agent" ? envelope.actor.attempt_id : undefined;

    const decision = guard({
      action: operation.permissionAction, name: envelope.name, actor: envelope.actor, scope: envelope.scope, attemptId, now: at, reader: tx,
    });
    // Строго `=== true`: любой иной ответ guard — отказ.
    if ((decision as { allowed?: unknown } | null | undefined)?.allowed !== true) {
      const denied = decision as { code?: unknown; params?: ErrorParams } | null | undefined;
      const code = typeof denied?.code === "string" ? denied.code : "guard_invalid";
      // Состояние прав не загружено или метка среды не передана — ошибка программы/транспорта, а не решение: временный отказ (T235 R-02).
      throw new OperationError(operationError("permission_denied", { ...(denied?.params ?? {}), reason: code }, { retryable: UNSTABLE_GUARD_REASONS.has(code) }));
    }

    const permission = (decision as { permission?: unknown }).permission;
    let revChecked = false;
    const ctx: OperationContext = {
      tx, envelope, actor: envelope.actor, now: at, attemptId, newId,
      checkRev(actual) {
        revChecked = true;
        if (envelope.expected_rev !== undefined && envelope.expected_rev !== actual) throw new RevConflictError(envelope.expected_rev, actual);
      },
    };
    const result0: OperationOutcome = operation.handler(ctx);
    if (typeof (result0 as { then?: unknown } | undefined)?.then === "function") {
      (result0 as unknown as PromiseLike<unknown>).then(undefined, () => undefined);
      throw new InvalidArgument("Обработчик операции должен быть синхронным.", "async_handler");
    }
    if (!Array.isArray(result0?.entityRefs)) throw new Error(`Обработчик «${envelope.name}» не вернул entityRefs.`);
    // F-03: гарантия `expected_rev` не зависит от аккуратности обработчика.
    if (envelope.expected_rev !== undefined && !revChecked) throw new OperationError(operationError("rev_unchecked"));

    const pending = result0.pending ?? [];
    for (const intent of pending) {
      enqueue(tx, {
        id: newId(), kind: intent.kind, effectClass: intent.effectClass, payload: intent.payload, dedupeKey: intent.dedupeKey,
        ...(intent.targetNodeId === undefined ? {} : { targetNodeId: intent.targetNodeId }),
        correlationId: envelope.correlation_id, causationId: envelope.command_id, createdAt: at, createdBy: envelope.actor.id,
      });
    }
    const status = pending.length > 0 ? "accepted_pending" : "ok";
    const refs = result0.entityRefs.map((r) => ({ type: r.type, id: r.id, rev: r.rev }));

    appendEvent(tx, {
      id: eventId, originNodeId, sourceTs: at, receivedTs: at, confidence: "observed",
      actor: { ...envelope.actor }, action: envelope.name, reason: result0.reason,
      ...(permission === undefined ? {} : { permission }),
      commandId: envelope.command_id, correlationId: envelope.correlation_id, causationId: envelope.causation_id,
      entityRefs: refs, result: status, payload: result0.payload,
    });

    const result: Result = { status, entity_refs: refs, ...(result0.newRev === undefined ? {} : { new_rev: result0.newRev }), event_id: eventId };
    // F-10: время записи команды — время ядра, не `issued_at` клиента.
    const recorded = recordCommand(
      tx,
      { commandId: envelope.command_id, name: envelope.name, actor: { ...envelope.actor }, expectedRev: envelope.expected_rev, issuedAt: at },
      { request_hash: hash, result },
    );
    // F-06: параллельный писатель успел раньше — откатываем свою единицу и отдаём сохранённое.
    if (!recorded.recorded) {
      const existing = findCommand(tx, envelope.command_id);
      if (existing !== undefined) throw new ConcurrentReplay(existing);
      throw new Error("command_log: запись команды не создана и не найдена");
    }
    done();
    return outcome(result);
  };

  /** Отдельная короткая единица после отката основной. Сбой записи ответ не меняет, но не проходит без следа (R2-03). */
  const persistRejected = (envelope: CommandEnvelope, hash: string, result: Result): void => {
    let stored = false;
    try {
      stored = uow.run((tx) =>
        recordCommand(
          tx,
          { commandId: envelope.command_id, name: envelope.name, actor: { ...envelope.actor }, expectedRev: envelope.expected_rev, issuedAt: now() },
          { request_hash: hash, result },
        ),
      ).ok;
    } catch {
      stored = false;
    }
    if (stored) return;
    try {
      reportPersistFailure({ name: envelope.name, code: result.error?.code ?? "unknown" });
    } catch {
      /* диагностика не меняет ответ клиенту */
    }
  };

  return {
    execute(raw, actor) {
      const parsed = parseEnvelope(raw, actor);
      if (!parsed.ok) return reject("invalid_envelope", { field: parsed.detail });
      const envelope = parsed.value;
      let hash: string;
      try {
        hash = requestHash(envelope);
      } catch {
        return reject("invalid_envelope", { field: "payload" });
      }
      const operation = registry.get(envelope.name);

      let bodyDone = false;
      let out: Outcome;
      try {
        if (operation === undefined) {
          // Повтор известной команды отдаётся и без операции (её могли снять с регистрации); иначе — отказ неизвестной операции.
          const stored = uow.read((reader) => findCommand(reader, envelope.command_id));
          return stored !== undefined ? evaluateStored(stored, hash) : reject("unknown_operation", { name: envelope.name }, true);
        }
        const run = uow.run(inUnit(envelope, hash, operation, () => { bodyDone = true; }));
        if (run.ok) out = run.value;
        else if (run.error.code === "safe_mode") {
          // В безопасном режиме запись закрыта, но сохранённый исход читается.
          const stored = uow.read((reader) => findCommand(reader, envelope.command_id));
          out = stored !== undefined ? outcome(evaluateStored(stored, hash)) : fromStorage(run.error);
        } else out = fromStorage(run.error);
      } catch (error) {
        if (error instanceof ConcurrentReplay) out = outcome(evaluateStored(error.stored, hash));
        else out = fromThrown(error, bodyDone);
      }
      if (out.persist) persistRejected(envelope, hash, out.result);
      return out.result;
    },
  };
}
