// P3C-06 (D425, D724): что транспорты подключают. Таблица экспозиции говорит, где операция может быть, эти литералы — где
// она есть: пара вне них не регистрируется и вызовом не достигается (`isExposed`). Каждая пара с обработчиком — в одном
// из двух перечней. Состав приёмки 06-1 — «Закрытый перечень регистрации S1» (`plans/s1-live.md`).
import type { Transport } from "./actor-resolution.ts";
import type { CatalogOperation } from "./exposure.ts";

export const CONNECTED = {
  rpc: [
    "campaign.create", "task.create", "task.assign", "task.transition", "view.filter", "view.history", "project.bind", "project.introduce", "project.scheme.compose", "team.limits.set",
    "launch.settings.set", "node.admit_local", "freeze_new", "launch.unfreeze", "request_stop", "criteria.modify", "check.run", "attempt.start",
    "effects.release", "review.verify", "task.accept", "role.create", "role.resources.set", "role.save", "role.copy", "profile.create", "profile.edit", "profile.publish", "profile.validate", "profile.trial",
    // T1552 (D1184): ежедневные кнопки окна. Отмену идущей задачи окно ведёт через остановку.
    // Пауза не подключена: снятие (`task.resume`) без поставщика фактов в корне не регистрируется.
    "review.reject", "task.update", "task.cancel", "task.archive", "project.unbind", "profile.archive",
    // К8 (T1575): управление заявкой конвейера.
    "pipeline.run.create", "pipeline.run.start", "pipeline.run.pause", "pipeline.run.resume", "pipeline.run.stop", "pipeline.run.accept", "pipeline.run.choose",
    "pipeline.run.update", "pipeline.run.delete", "pipeline.run.delete.selected", "change.create", "change.analyze", "change.decide", "question.answer",
    "pipeline.run.return", "pipeline.run.repeat",
    // К10 (T1575): конвейеры владельца.
    "pipeline.create", "pipeline.save", "pipeline.copy", "pipeline.archive",
  ],
  tool: ["task.transition", "result.report", "review.verify"],
  cli: ["pipeline.run.pause"],
} as const satisfies Readonly<Record<Transport, readonly CatalogOperation[]>>;

/**
 * Пары панели приёмки 06-1, у которых обработчика ещё нет. Карточка справа, сливаясь, переносит свою пару в `CONNECTED`;
 * к приёмке перечень пуст.
 */
export const AWAITING_S1 = {} as const satisfies Readonly<Record<string, string>>;

/** Чтение отказа копии и повтор запуска до регистрации обычных транспортов. */
export const BACKUP_STARTUP_RPC = ["backup.startup", "backup.retry_startup"] as const;

/** Вспомогательные RPC: не операции каталога, только панель. Имя регистрируется вместе со своей функцией. */
export const AUXILIARY = [
  "owner.session.context", "owner.confirm.read", "owner.confirm.set", "backup.list", "backup.make", "backup.restore", "export.list", "export.make", "view.workspace", "view.task", "view.attempt_observation", "view.journal",
  "import.begin", "import.chunk", "import.preview", "import.apply", "import.list", "import.read", "import.delete", "request.delete.preview", "request.delete.apply",
  "view.diagnostics", "projects.list", "projects.candidates", "projects.inventory", "projects.ideas", "projects.map", "projects.map.delete", "projects.map.settings", "projects.scheme", "projects.code_graph", "view.project.passport", "project.passport.set", "view.project.rules", "project.rule.save", "view.roles", "view.models",
  "view.team", "view.attention", "view.board", "view.create_targets", "view.assign_options",
  "view.agents", "view.roster_options", "view.role_resources", "view.launch_gate", "view.profile_trial",
  // К8 (T1575): чтения заявок конвейера.
  "view.runs", "view.run", "view.live_shot", "view.forecasts", "view.changes", "view.pipelines", "view.pipeline", "view.cards", "view.groups", "view.card_interactions", "pipeline.run.answer_interaction",
] as const;

/** Чтения приёмки 06-1, функций которых ещё нет; к приёмке перечень пуст. */
export const AWAITING_READS = {} as const satisfies Readonly<Record<string, string>>;

interface Deferred {
  /** Ответственная за подключение карточка. */
  readonly card: string;
  /** Последнее условие. */
  readonly after: string;
}

const LIVE: Deferred = { card: "P3C-06", after: "живой проход S1 принят" };
const ESTIMATE: Deferred = { card: "P3C-06", after: "P3B-07c" };
/** Ограничения агенту и CLI (группа «в»). */
const STOPS: Deferred = { card: "P3C-06", after: "P3D-05b и живой проход S1" };

/** Пары с обработчиком, отложенные в приёмку 06-2. */
export const DEFERRED = {
  rpc: {
    "task.pause": LIVE, "task.resume": LIVE, "task.dependency_replace": LIVE, "task.estimate.set": ESTIMATE, "task.estimate.get": ESTIMATE,
    "review.request": LIVE, "view.search": LIVE, "context.request": LIVE, "result.report": LIVE, "campaign.pause": LIVE,
    "campaign.resume": LIVE, "campaign.finish": LIVE,
  },
  tool: {
    "freeze_new": STOPS, "request_stop": STOPS, "task.create": LIVE, "task.update": LIVE, "task.assign": LIVE, "task.pause": LIVE,
    "task.resume": LIVE, "task.cancel": { card: "P3B-11", after: "P3D-05d" },
    "task.archive": { card: "P3B-11", after: "P3B-11, проверка (17)" }, "task.estimate.set": ESTIMATE,
    "task.estimate.get": ESTIMATE, "review.request": LIVE, "view.filter": LIVE, "view.history": LIVE, "view.search": LIVE, "context.request": LIVE,
    "campaign.pause": LIVE, "campaign.resume": LIVE, "campaign.finish": LIVE,
  },
  cli: {
    "freeze_new": STOPS, "request_stop": STOPS, "task.pause": LIVE, "task.estimate.get": ESTIMATE, "view.filter": LIVE,
    "view.history": LIVE, "view.search": LIVE, "context.request": LIVE, "campaign.pause": LIVE,
  },
} as const satisfies Readonly<Record<Transport, Readonly<Partial<Record<CatalogOperation, Deferred>>>>>;

/**
 * Ожидаемая ревизия на входе (D805, D812): `required` — панель без неё получает отказ до `execute`; `forbidden` — сущности
 * ещё нет либо её состояние привязано телом, отказывает обработчик; `none` — транспорт ревизию не проверяет.
 */
export const REVISION_AT_ENTRY: Readonly<Record<"required" | "forbidden" | "none", readonly string[]>> = {
  required: [
    "task.assign", "task.transition", "project.bind", "profile.edit", "profile.publish", "criteria.modify", "check.run",
    "attempt.start", "review.verify", "task.accept", "request_stop", "review.reject", "task.update", "task.cancel",
    "task.archive", "project.unbind", "profile.archive", "pipeline.run.start", "pipeline.run.pause", "pipeline.run.resume", "pipeline.run.stop", "pipeline.run.accept", "pipeline.run.choose",
    "pipeline.run.update", "pipeline.run.delete", "change.analyze", "change.decide", "question.answer",
    "pipeline.run.return", "pipeline.run.repeat",
  ],
  forbidden: [
    "task.create", "campaign.create", "role.create", "role.resources.set", "role.save", "role.copy", "profile.create", "profile.validate", "profile.trial", "team.limits.set", "launch.settings.set",
    "node.admit_local", "effects.release", "freeze_new", "launch.unfreeze", "pipeline.run.create", "pipeline.run.delete.selected",
    "pipeline.create", "pipeline.save", "pipeline.copy", "pipeline.archive", "change.create", "project.scheme.compose",
  ],
  none: ["view.filter", "view.history", "result.report", "project.introduce"],
};
