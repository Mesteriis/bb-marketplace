import { fail, ok, type Result } from "./errors.ts";
import {
  BLOCK_REASONS,
  BLOCK_REASONS_BY_AVAILABILITY,
  LIVE_ASSIGNMENT_STATES,
  TASK_AVAILABILITY,
  type TaskAvailability,
} from "./vocab.ts";

export interface Identity {
  readonly id: string;
  readonly role: string;
}

/** Автор ≠ принимающий; сравнение по `identity`, роль не учитывается (ADR-0006 §4). */
export function canAccept(author: Identity, acceptor: Identity): Result<true> {
  if (author.id === acceptor.id) {
    return fail("self_acceptance_denied", "Автор результата не может принять собственную работу.");
  }
  return ok(true);
}

/** У задачи один живой владелец: назначение в offered/accepted/active уже есть → отказ. */
export function checkSingleOwner(assignments: readonly { readonly state: string }[]): Result<true> {
  const live = assignments.some((a) => (LIVE_ASSIGNMENT_STATES as readonly string[]).includes(a.state));
  return live ? fail("task_has_owner", "У задачи уже есть действующее назначение.") : ok(true);
}

export interface Fence {
  readonly epoch: number;
  readonly attempt: number;
}

/** Лексикографическое сравнение чисел (ADR-0003 §5): (10,1) > (9,1). */
export function compareFence(a: Fence, b: Fence): -1 | 0 | 1 {
  if (a.epoch !== b.epoch) return a.epoch > b.epoch ? 1 : -1;
  if (a.attempt !== b.attempt) return a.attempt > b.attempt ? 1 : -1;
  return 0;
}

export interface ReassignFacts {
  readonly sideEffecting: boolean;
  readonly oldAttemptProvenStopped: boolean;
  readonly isolatedWriteScope: boolean;
  readonly ownerAcceptedRisk: boolean;
}

/**
 * ADR-0003 §6: условия (а)/(б)/(в) для пишущей задачи. Для не пишущих политика `reassign_on_timeout` — у `orchestration`
 * (data-schema.md §0a.7 №3, P3D-04): у домена нет данных политики, поэтому здесь `sideEffecting=false` не ограничивается.
 * ADR-0003 §6: пишущую задачу переназначают при (a), (b) или (c); одного timeout мало. */
export function canReassignSideEffecting(f: ReassignFacts): Result<true> {
  if (!f.sideEffecting || f.oldAttemptProvenStopped || f.isolatedWriteScope || f.ownerAcceptedRisk) return ok(true);
  return fail(
    "reassign_denied",
    "Пишущую задачу нельзя переназначить: старая попытка не остановлена, нет изолированной области записи и нет решения владельца.",
  );
}

/** Пара (availability, block_reason) по data-schema.md §0a.3. */
export function validateTaskAvailability(availability: TaskAvailability, reason: string | null | undefined): Result<true> {
  if (!(TASK_AVAILABILITY as readonly string[]).includes(availability)) {
    return fail("invalid_state", `Значение availability вне словаря: «${String(availability)}».`);
  }
  if (reason && !(BLOCK_REASONS as readonly string[]).includes(reason)) {
    return fail("invalid_state", `Неизвестная причина блокировки: «${reason}».`);
  }
  if (availability === "runnable") {
    return reason ? fail("block_reason_forbidden", "У готовой к запуску задачи не бывает причины блокировки.") : ok(true);
  }
  if (!reason) return fail("block_reason_required", "Для этого состояния доступности нужна причина.");
  if (!(BLOCK_REASONS_BY_AVAILABILITY[availability] as readonly string[]).includes(reason)) {
    return fail("block_reason_mismatch", `Причина «${reason}» не соответствует состоянию «${availability}».`);
  }
  return ok(true);
}
