// P7-08b: очистка исходящих глазами хранилища. Здесь тип и связь с транзакцией; саму очистку подаёт адаптер
// (`core/context/sanitizer.ts`): `storage`, `quality` и `application` от `context` не зависят (ADR-0001).

export interface Sanitizer {
  /** Класс «текст» (исполняется, показывается, обрабатывается дальше): очищенная копия или `null` — проверить нельзя. */
  readonly text: <T>(value: T) => T | null;
  /** Класс «запись диагностики» (хранится для разбора): очищенная копия, дополнительно по именам полей; отказов нет. */
  readonly record: <T>(value: T) => T;
  /** Изменила бы очистка класса «текст» значение, либо проверить его нельзя. */
  readonly dirty: (value: unknown) => boolean;
  /** Есть ли в идентификаторе известное значение (короткие не в счёт) или образец секрета; без списка — `false`. */
  readonly holds: (value: string) => boolean;
}

/** Очистка, какой ею пользуются модули. */
export interface Cleaner {
  /** Для независимых записей одной страницы: непроверяемый текст возвращает null без отказа транзакции. */
  tryText(value: string): string | null;
  /** Очищенный текст; непроверяемый — отказ `sensitive_payload`, единица откатывается. */
  text<T>(value: T): T;
  record<T>(value: T): T;
  /** Собранное кодом из одних идентификаторов: очищается как запись, отказа нет. */
  identifiers<T>(value: T): T;
  /**
   * Сторож буквально сравниваемой строки: заменить её нельзя, известное значение в ней — отказ. Без списка значений
   * пропускается — форму закрывает вход (`closed-id.ts`).
   */
  literal(value: string | null | undefined): void;
  /** Сторож: неподготовленный текст — отказ `sensitive_payload`. Значение не меняется. */
  guard(value: unknown): void;
  dirty(value: unknown): boolean;
}

export const SENSITIVE_PAYLOAD = "sensitive_payload";

/** Для объекта без связи, когда в процессе есть очиститель: это обёртка или копия — свободный текст через неё не пишется. */
let unbound: Cleaner | undefined;

export function createCleaner(sanitizer: Sanitizer, refuse: () => never): Cleaner {
  unbound ??= { tryText: () => null, text: refuse, record: refuse, identifiers: refuse, literal: refuse, guard: refuse, dirty: () => true };
  return {
    tryText: (value) => sanitizer.text(value),
    text<T>(value: T): T {
      const cleaned = sanitizer.text(value);
      return cleaned === null && value !== null ? refuse() : (cleaned as T);
    },
    record: (value) => sanitizer.record(value),
    // Как запись диагностики: короткие значения не ищутся, без списка значений идентификаторы остаются как есть.
    identifiers: (value) => sanitizer.record(value),
    literal(value) {
      if (value != null && sanitizer.holds(value)) refuse();
    },
    guard(value) {
      if (sanitizer.dirty(value)) refuse();
    },
    dirty: (value) => sanitizer.dirty(value),
  };
}

// Связь по самому объекту, а не свойством: интерфейсы `Tx` и `UnitOfWork` не меняются, а без очистителя модули не делают
// ни одного лишнего обращения (эталоны дифференциальных тестов). `null` — единица работы изолированного теста: создана без
// очистителя и пишет как есть. Объект, которого здесь нет, после появления очистителя в процессе писать не может.
const bound = new WeakMap<object, Cleaner | null>();

export function bindCleaner(owner: object, cleaner: Cleaner | undefined): void {
  bound.set(owner, cleaner ?? null);
}

/** Очиститель транзакции либо единицы работы; `undefined` — писать как есть (изолированные тесты). */
export function cleanerOf(owner: object): Cleaner | undefined {
  const found = bound.get(owner);
  return found === undefined ? unbound : (found ?? undefined);
}
