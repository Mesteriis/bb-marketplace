// Роль среза (P6A-10b): источник наполнения ревизии, не прав при исполнении. Права роли и ревизии проверяются против
// шаблона ведомства; шаблон и признак «действие выдаётся агентам» приходят аргументами (`organization` не знает `application`).

export interface RightsTemplate {
  readonly base: readonly string[];
  /** Выдаётся только перечнем прав роли: окно и наполнение ревизии из шаблона его не берут. */
  readonly roleOnly?: readonly string[];
  readonly denied: readonly string[];
}

/** Действия вне шаблона: нет ни в `base`, ни в `roleOnly`, есть в `denied` либо агентам не выдаётся. По возрастанию, без повторов. */
export function outsideTemplate(actions: readonly string[], template: RightsTemplate, grantable: (action: string) => boolean): string[] {
  const named = (action: string): boolean => template.base.includes(action) || template.roleOnly?.includes(action) === true;
  const allowed = (action: string): boolean => named(action) && !template.denied.includes(action) && grantable(action);
  return [...new Set(actions.filter((action) => !allowed(action)))].sort();
}

/** Ключ сравнения имён ролей: без краевых пробелов, в нижнем регистре. */
export const roleNameKey = (name: string): string => name.trim().toLowerCase();
