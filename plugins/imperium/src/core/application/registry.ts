// Реестр операций: `registerOperation(name, handler, permissionAction)` (C-CMD-1). Все операции пакетов регистрируются здесь,
// единственный путь исполнения — `execute`. Обработчик синхронный и получает только единицу работы (`tx`): порта у него нет.
import { z } from "zod";
import { TASK_PHASES } from "../domain/index.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { OutboxIntent } from "../storage/outbox.ts";
import type { Assurance, CommandEnvelope, EnvMode } from "./envelope.ts";
import type { OwnerProof } from "./assurance/owner-proof.ts";
import type { AttemptBasis, Established } from "./subject.ts";
import type { EventConfidence } from "../domain/index.ts";
import type { EntityRef } from "./result.ts";
import { nonEmpty } from "./ops/shared.ts";
import type { PermissionAction } from "./permissions/vocab.ts";

/** Намерение во внешний мир: `execute` дописывает идентификатор, время, автора и корреляцию и пишет его в outbox той же транзакцией. */
export type PendingIntent = Pick<OutboxIntent, "kind" | "effectClass" | "payload" | "dedupeKey"> & { readonly targetNodeId?: string };

/** Проверенные факты команды: их строит `execute` по субъекту, установленному границей (P3B-05d). */
export interface CommandFacts {
  readonly commandId: string;
  readonly requestHash: string;
  readonly assurance: Assurance;
  readonly basis: AttemptBasis | undefined;
  /** Доказательство владельца этой команды проверено в её транзакции: среда проверки, вид и срок. */
  readonly ownerProof: ({ readonly envMode: EnvMode } & Pick<OwnerProof, "kind" | "not_after">) | undefined;
}

/** Подтверждён ли владелец: только проверенным в этой команде доказательством. */
export const ownerProven = (ctx: OperationContext): boolean => ctx.facts?.ownerProof !== undefined;

/** Подтверждение без подписи (D1181): уровень всегда «не гарантировано», строки `approval` у него нет. */
export const unsignedConfirmation = (at: number): NonNullable<CommandFacts["ownerProof"]> => ({ envMode: "P", kind: "primary", not_after: at });

export interface OperationContext {
  readonly tx: Tx;
  readonly envelope: CommandEnvelope;
  /** Субъект, разрешённый транспортом (то же, что `envelope.actor`). */
  readonly actor: CommandEnvelope["actor"];
  /** Время исполнения, мс UTC (из порта часов, не `issued_at` клиента). */
  readonly now: number;
  /** Только у `actor.kind = agent` с `attempt_id`; иначе прав попытки нет. */
  readonly attemptId: string | undefined;
  readonly facts?: CommandFacts;
  /** Сверяет фактическую ревизию сущности с `expected_rev` команды; без `expected_rev` ничего не делает. */
  checkRev(actual: number): void;
  newId(): string;
}

export type AssignmentEvent = { readonly entityRefs: readonly EntityRef[]; readonly payload: unknown };

export interface OperationOutcome {
  readonly entityRefs: readonly EntityRef[];
  readonly newRev?: number;
  /** Факты новых назначений карточек. События пишет execute. */
  readonly assignmentEvents?: readonly AssignmentEvent[];
  /** Содержимое события журнала. */
  readonly payload?: unknown;
  readonly reason?: string;
  /** Уровень достоверности события; по умолчанию `observed`. `reported` — сообщение исполнителя, не наблюдение ядра (`permissions.md` §5а). */
  readonly confidence?: EventConfidence;
  /** Непустой список — операция ждёт внешнего подтверждения: результат `accepted_pending`. */
  readonly pending?: readonly PendingIntent[];
}

export type OperationHandler = (ctx: OperationContext) => OperationOutcome;

/**
 * Допуск до проверки права (К5, T1575): правило, отказывающее своим кодом раньше общих слоёв. `repeated` — команда уже
 * исполнена этим же тредом: ответ `ok` с названными сущностями, без права, обработчика и события. Только чтения.
 */
export type OperationAdmit = (input: {
  readonly reader: SqlReader;
  readonly envelope: CommandEnvelope;
  readonly attemptId: string | undefined;
  readonly toolModel?: Established["toolModel"];
}) => void | { readonly repeated: readonly { readonly type: string; readonly id: string; readonly rev: number }[] };

export interface Operation {
  readonly name: string;
  readonly handler: OperationHandler;
  readonly permissionAction: string;
  /** Единица работы открывается с `BEGIN IMMEDIATE` (P3B-04g): нужна обработчику, который пишет граф. */
  readonly immediate?: boolean;
  readonly admit?: OperationAdmit;
}

export interface OperationRegistry<A extends string = string> {
  registerOperation(name: string, handler: OperationHandler, permissionAction: A, immediate?: boolean, admit?: OperationAdmit): void;
  /** Закрывает регистрацию (после старта, `ready`): дальнейший `registerOperation` — отказ (T203, F-09). */
  seal(): void;
  get(name: string): Operation | undefined;
  names(): string[];
}

const TransitionPayload = z.object({ to: z.enum(TASK_PHASES), change_request_id: nonEmpty.optional() }).strict();
export type TransitionPayload = z.output<typeof TransitionPayload>;

/** Декларация факта защищённой операции (P3B-13): какое право сверх первичного требует разобранное тело. */
export interface FactDeclaration<P = TransitionPayload> {
  /** Первичное действие; его проверяет `execute` до обработчика. */
  readonly action: PermissionAction;
  readonly payload: z.ZodType<P>;
  fact(payload: P): string;
  readonly requires: (fact: string) => readonly PermissionAction[];
}

/** Тело `profile.publish` (P6A-10b). */
const PublishPayload = z.strictObject({
  profile_id: nonEmpty, revision_id: nonEmpty,
  grant: z.strictObject({ content_hash: nonEmpty, widened: z.array(z.string()) }).optional(),
});
export type PublishPayload = z.output<typeof PublishPayload>;

/**
 * Форма тела защищённой операции: `transition` — переход с доказанной целью, `checked` — проверки по читателю и затем записи.
 * Закреплена за именем (T1494-rev): определение её не выбирает.
 */
export type ProtectedForm = "transition" | "checked";

/** Защищённые операции и их декларации — закрытый литерал: действие команды зависит от тела, а его знает только обёртка фактов. */
export const PROTECTED_OPERATIONS: Readonly<Record<string, FactDeclaration<any> & { readonly form: ProtectedForm }>> = Object.freeze({
  "task.transition": Object.freeze<FactDeclaration & { form: ProtectedForm }>({
    form: "transition",
    action: "task.update",
    payload: TransitionPayload,
    fact: ({ to }) => to,
    requires: (to) => (to === "review" ? ["review.request"] : []),
  }),
  // Факт виден из тела: подтверждение расширения — право `grant.expand` той же подписанной командой. Само расширение считает
  // обработчик по базе и без подтверждения не публикует.
  "profile.publish": Object.freeze<FactDeclaration<PublishPayload> & { form: ProtectedForm }>({
    form: "checked",
    action: "profile.publish",
    payload: PublishPayload,
    fact: ({ grant }) => (grant === undefined ? "publish" : "expand"),
    requires: (fact) => (fact === "expand" ? ["grant.expand"] : []),
  }),
});

/** Для чего собрана обёртка фактов. */
export interface FactBinding {
  readonly name: string;
  readonly action: string;
  readonly declaration: FactDeclaration<any>;
}

const bindings = new WeakMap<OperationHandler, FactBinding>();

export function bindFactHandler(handler: OperationHandler, binding: FactBinding): OperationHandler {
  bindings.set(handler, binding);
  return handler;
}

/** Защищённое имя принимает только обёртку фактов, собранную для него; обёртка не годится под другим именем и действием. */
function assertFactBinding(name: string, handler: OperationHandler, action: string): void {
  const bound = bindings.get(handler);
  const declaration = Object.hasOwn(PROTECTED_OPERATIONS, name) ? PROTECTED_OPERATIONS[name] : undefined;
  if (bound === undefined && declaration === undefined) return;
  const own = bound?.name === name && bound.action === action;
  const declared = declaration === undefined || (bound?.declaration === declaration && declaration.action === action);
  if (!own || !declared) {
    throw new Error(`Операция «${name}»: обработчик защищённой операции собран не для этого имени, декларации и действия.`);
  }
}

// Без точки допустимы только два имени каталога ADR-0006 §3 (P3D-05b, D804): список закрыт.
const NAME = /^([a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+|freeze_new|request_stop)$/;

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
    registerOperation(name, handler, permissionAction, immediate, admit) {
      if (sealed) throw new Error(`Регистрация закрыта: операцию «${name}» нельзя добавить после старта.`);
      if (!NAME.test(name)) throw new Error(`Недопустимое имя операции «${name}»: сегменты через точку, латиница в нижнем регистре.`);
      if (typeof permissionAction !== "string" || permissionAction.trim() === "") {
        throw new Error(`У операции «${name}» не указано действие права.`);
      }
      if (options.actions !== undefined && !options.actions.includes(permissionAction)) {
        throw new Error(`У операции «${name}» действие права «${permissionAction}» вне закрытого словаря.`);
      }
      if (operations.has(name)) throw new Error(`Операция «${name}» уже зарегистрирована.`);
      assertFactBinding(name, handler, permissionAction);
      operations.set(name, { name, handler, permissionAction, immediate, ...(admit === undefined ? {} : { admit }) });
    },
    get: (name) => operations.get(name),
    names: () => [...operations.keys()],
  };
}
