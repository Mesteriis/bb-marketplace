// Реестр операций: `registerOperation(name, handler, permissionAction)` (C-CMD-1). Все операции пакетов регистрируются здесь,
// единственный путь исполнения — `execute`. Обработчик синхронный и получает только единицу работы (`tx`): порта у него нет.
import type { Tx } from "../storage/unit-of-work.ts";
import type { OutboxIntent } from "../storage/outbox.ts";
import type { CommandEnvelope } from "./envelope.ts";
import type { EntityRef } from "./result.ts";

/** Намерение во внешний мир: `execute` дописывает идентификатор, время, автора и корреляцию и пишет его в outbox той же транзакцией. */
export type PendingIntent = Pick<OutboxIntent, "kind" | "effectClass" | "payload" | "dedupeKey"> & { readonly targetNodeId?: string };

export interface OperationContext {
  readonly tx: Tx;
  readonly envelope: CommandEnvelope;
  /** Субъект, разрешённый транспортом (то же, что `envelope.actor`). */
  readonly actor: CommandEnvelope["actor"];
  /** Время исполнения, мс UTC (из порта часов, не `issued_at` клиента). */
  readonly now: number;
  /** Только у `actor.kind = agent` с `attempt_id`; иначе прав попытки нет. */
  readonly attemptId: string | undefined;
  /** Сверяет фактическую ревизию сущности с `expected_rev` команды; без `expected_rev` ничего не делает. */
  checkRev(actual: number): void;
  newId(): string;
}

export interface OperationOutcome {
  readonly entityRefs: readonly EntityRef[];
  readonly newRev?: number;
  /** Содержимое события журнала. */
  readonly payload?: unknown;
  readonly reason?: string;
  /** Непустой список — операция ждёт внешнего подтверждения: результат `accepted_pending`. */
  readonly pending?: readonly PendingIntent[];
}

export type OperationHandler = (ctx: OperationContext) => OperationOutcome;

export interface Operation {
  readonly name: string;
  readonly handler: OperationHandler;
  readonly permissionAction: string;
}

export interface OperationRegistry<A extends string = string> {
  registerOperation(name: string, handler: OperationHandler, permissionAction: A): void;
  /** Закрывает регистрацию (после старта, `ready`): дальнейший `registerOperation` — отказ (T203, F-09). */
  seal(): void;
  get(name: string): Operation | undefined;
  names(): string[];
}

const NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export interface RegistryOptions<A extends string> {
  /** Закрытое множество действий права (C-PRM-1): иное действие при регистрации — отказ. Без него допускается любая непустая строка. */
  readonly actions?: readonly A[];
}

export function createOperationRegistry<A extends string = string>(options: RegistryOptions<A> = {}): OperationRegistry<A> {
  const operations = new Map<string, Operation>();
  let sealed = false;
  return {
    seal() {
      sealed = true;
    },
    registerOperation(name, handler, permissionAction) {
      if (sealed) throw new Error(`Регистрация закрыта: операцию «${name}» нельзя добавить после старта.`);
      if (!NAME.test(name)) throw new Error(`Недопустимое имя операции «${name}»: сегменты через точку, латиница в нижнем регистре.`);
      if (typeof permissionAction !== "string" || permissionAction.trim() === "") {
        throw new Error(`У операции «${name}» не указано действие права.`);
      }
      if (options.actions !== undefined && !options.actions.includes(permissionAction)) {
        throw new Error(`У операции «${name}» действие права «${permissionAction}» вне закрытого словаря.`);
      }
      if (operations.has(name)) throw new Error(`Операция «${name}» уже зарегистрирована.`);
      operations.set(name, { name, handler, permissionAction });
    },
    get: (name) => operations.get(name),
    names: () => [...operations.keys()],
  };
}
