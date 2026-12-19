import { fail, ok, type Result } from "./errors.ts";

export type TransitionTable<S extends string> = Readonly<Record<S, readonly S[]>>;

/** Общий шаг автомата: проверяет словарь и таблицу переходов (все пары вне таблицы — `transition_denied`). */
export function stepMachine<S extends string>(
  what: string,
  vocab: readonly S[],
  table: TransitionTable<S>,
  from: S,
  to: S,
): Result<{ from: S; to: S }> {
  if (!vocab.includes(from) || !vocab.includes(to)) {
    return fail("invalid_state", `Значение вне словаря (${what}): «${String(from)}» → «${String(to)}».`);
  }
  if (!table[from].includes(to)) {
    return fail("transition_denied", `Переход запрещён (${what}): «${from}» → «${to}».`);
  }
  return ok({ from, to });
}
