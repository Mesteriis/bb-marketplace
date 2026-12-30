// Политики автоматизации (P3B-05d, P3B-05c): закрытый перечень имён с классом инварианта, действиями словаря и видами
// области. Имя политики пределов не заменяет. Файл вне `permissions/`: сторожевой тест держит там ровно пять исходников.
import type { CommandScope } from "./envelope.ts";
import type { InvariantClass, PermissionLayer } from "./permissions/effective.ts";
import type { PermissionAction } from "./permissions/vocab.ts";

interface PolicyLimits {
  readonly invariantClass: InvariantClass;
  readonly actions: readonly PermissionAction[];
  /** Виды области: в области команды есть хотя бы один из них и нет ни одного другого. */
  readonly scopes: readonly (keyof CommandScope)[];
}

const policy = <T extends PolicyLimits>(limits: T): Readonly<T> => {
  Object.freeze(limits.actions);
  Object.freeze(limits.scopes);
  return Object.freeze(limits);
};

export const AUTOMATION_POLICIES = Object.freeze({
  scheduler: policy({ invariantClass: "ordinary", actions: ["task.view", "campaign.view", "node.view"], scopes: ["task", "campaign", "node"] }),
  commissar: policy({
    invariantClass: "supervision",
    actions: ["task.view", "campaign.view", "history.view", "journal.view", "task.pause", "task.resume", "freeze_new", "request_stop", "question.ask"],
    scopes: ["task", "campaign", "project"],
  }),
  reconcile: policy({
    invariantClass: "ordinary",
    actions: ["task.view", "campaign.view", "history.view", "journal.view", "node.view", "task.pause", "freeze_new", "request_stop", "question.ask"],
    scopes: ["task", "campaign", "node"],
  }),
  // К6 (T1575, контракт «Стыки сервера» 12): шаг конвейера. Только карточки своей заявки и только пока она это позволяет;
  // проект в области называет только приёмка — всё это `pipeline-gate`. Публикации профилей нет. `review.request` — ради
  // перевода проверяющей работы на проверку перед приёмкой.
  pipeline: policy({
    invariantClass: "ordinary",
    actions: [
      "task.view", "campaign.view", "task.create", "task.update", "task.assign", "attempt.start", "check.run", "review.request",
      "review.verify", "acceptance.record",
    ],
    scopes: ["task", "campaign", "project"],
  }),
});

export type AutomationPolicy = keyof typeof AUTOMATION_POLICIES;

export const isAutomationPolicy = (name: unknown): name is AutomationPolicy =>
  typeof name === "string" && Object.hasOwn(AUTOMATION_POLICIES, name);

/** Слой роли политики: запись без области на каждое действие; имени вне перечня — ничего. Портом слоёв подключает P6A-12. */
export const policyLayer = (name: unknown): PermissionLayer =>
  ({ allow: isAutomationPolicy(name) ? AUTOMATION_POLICIES[name].actions.map((action) => ({ action })) : [] });

/** Записью слоя виды области не выразить: их сверяет установление субъекта, до проверки права. */
export function policyCoversScope(name: AutomationPolicy, scope: CommandScope): boolean {
  const kinds: readonly string[] = AUTOMATION_POLICIES[name].scopes;
  const given = Object.entries(scope).filter(([, id]) => id !== undefined);
  return given.length > 0 && given.every(([kind]) => kinds.includes(kind));
}
