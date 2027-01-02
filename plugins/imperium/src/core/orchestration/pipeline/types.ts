import type { ChangeBudget } from "../../domain/card-scope.ts";
// К1 (T1575, design.md §1): модель конвейера и заявки. Конвейер — данные: версия хранит стадии, заявка — кампания на
// своей версии, карточка — задача с пометкой стадии. Имён стадий в коде нет: код различает только вид стадии.
import type { SeatObservation } from "../../domain/attempt-seat.ts";
import type { QualityStep } from "../../domain/pipeline-checks.ts";
export type { QualityStep } from "../../domain/pipeline-checks.ts";

/** Модель исполнителя. Равная пара — один исполнитель (D370): проверять такой моделью свою же работу нельзя. */
export interface ModelRef {
  readonly provider_id: string;
  readonly model_id: string;
}

/** Режим разрешений треда стадии — значения BB. */
export type PermissionMode = "accept-edits" | "auto" | "full";

/** Роль агента (`agent_role.id`) на модели; профиль под эту пару подбирает код при пуске. */
export interface StageRole {
  readonly role: string;
  readonly model: ModelRef;
}

/** Команды и качество проверяет код; вердикт агента — дочерняя проверяющая работа. */
export type VerifyStep = { readonly kind: "commands" } | ({ readonly kind: "agent" } & StageRole) | QualityStep;

interface StageBase {
  /** Ключ стадии внутри версии: им помечаются карточки. */
  readonly key: string;
  /** Подпись для владельца. */
  readonly title: string;
  /**
   * Файл стадии: путь в ветке заявки от корня репозитория. `{run}` код заменяет на идентификатор заявки.
   */
  readonly produces?: string;
}

/**
 * `agent` — одна карточка; `plan` — одна карточка, чей файл разворачивается в карточки следующей стадии;
 * `fanout` — карточки из плана.
 */
export interface WorkStage extends StageBase {
  readonly kind: "agent" | "plan" | "fanout";
  /** Более ранний план, по которому разворачивается стадия знакомства. */
  readonly source?: string;
  /** Первая — по умолчанию; карточка плана может назвать другую из списка. */
  readonly roles: readonly StageRole[];
  readonly permissionMode: PermissionMode;
  /** Карточек стадии одновременно. */
  readonly parallel: number;
  /** Проверки карточки по порядку; `commands` бывает только у `fanout`: команды есть лишь у карточек плана. */
  readonly verify: readonly VerifyStep[];
  /** Ждать владельца после стадии. */
  readonly waitOwner: boolean;
  /** Возвратов одной карточки без вопроса владельцу. */
  readonly returns: number;
  /** Сколько минут молчания карточки терпеть. */
  readonly cardMinutes: number;
  readonly changeBudget?: ChangeBudget;
}

/** Итог владельцу. */
export interface OwnerStage extends StageBase {
  readonly kind: "owner";
  readonly decision?: "new-project" | "existing-project";
  readonly live?: StageRole & { readonly returns: number; readonly cardMinutes: number };
}

export type Stage = WorkStage | OwnerStage;
export type StageKind = Stage["kind"];

/** Пределы заявки; оба обязательны. */
export interface Limits {
  /** Видимых карточек в заявке. */
  readonly cards: number;
  /** Часов работы заявки. */
  readonly runHours: number;
}

/** Тело версии конвейера: стадии идут по порядку записи. */
export interface PipelineDefinition {
  readonly stages: readonly Stage[];
  readonly limits: Limits;
}

export interface Pipeline {
  readonly id: string;
  readonly name: string;
  readonly state: "active" | "archived";
  /** Версия, на которой начнётся следующая отданная в работу заявка. */
  readonly head_version: number;
  /** Номер изменения для `view.changes`: общий счёт конвейеров и заявок. */
  readonly seq: number;
}

/** Записанная версия не меняется. */
export interface PipelineVersion extends PipelineDefinition {
  readonly pipeline_id: string;
  readonly version: number;
}

/** Одно чтение для двух решений: можно ли фиксировать работу и занято ли место запуска. */
export interface ThreadTurn {
  readonly active: boolean;
  readonly seat: SeatObservation;
}

export type RunState = "backlog" | "running" | "paused" | "waiting_owner" | "stopped" | "done";

/** Почему ждут владельца — имена `WaitReason` из контракта окна. */
export type WaitReason =
  | "result_ready" | "returns_exceeded" | "permission_pending" | "thread_failed" | "silent" | "plan_rejected" | "limit_cards"
  | "main_thread_closed" | "limit_time" | "conflict_unresolved" | "reconcile_question" | "stage_ready" | "merge_filter" | "profile_missing"
  | "change_damaged" | "protected_paths" | "check_cancelled" | "command_unavailable" | "cards_waiting" | "step_refused" | "report_blocked" | "run_stalled"
  | "introduction_binding_lost" | "finish_started_done" | "finish_started_blocked";

/** Ожидание владельца: у заявки — без карточки, у карточки — её собственное. Все три заданы вместе либо все `null`. */
export interface Waiting {
  readonly wait_reason: WaitReason | null;
  readonly wait_params: Readonly<Record<string, string | number>> | null;
  /** Мс UTC. */
  readonly wait_since: number | null;
}

/**
 * Заявка: кампания и есть прогон, другого ключа у неё нет. До отдачи в работу (`backlog`) версии, стадии, пределов и
 * начала у неё нет — версия закрепляется командой владельца.
 */
/** От чьего имени код коммитит работу заявки. */
export interface Author {
  readonly name: string;
  readonly email: string;
}

export interface PipelineRun extends Waiting {
  readonly campaign_id: string;
  readonly pipeline_id: string;
  readonly version: number | null;
  /** Ветка заявки: в неё вливаются ветки карточек. */
  readonly branch: string;
  readonly state: RunState;
  readonly finish_started: 0 | 1;
  /** Идущая стадия. */
  readonly stage_key: string | null;
  readonly limits: Limits | null;
  /** Из git владельца, читается один раз при отдаче в работу; `null` — «Империум». */
  readonly author: Author | null;
  /** Мс UTC: отдана в работу; «Продолжить» его не сдвигает. */
  readonly started_at: number | null;
  /** Мс UTC: перешла в `done` либо `stopped`. */
  readonly ended_at: number | null;
  /** Чем кончился итог. */
  readonly result: "merged" | "branch_kept" | null;
  /** Вершина ветки заявки, записанная при `result_ready`: её видит владелец. */
  readonly result_head: string | null;
  readonly main_thread: string | null;
  /** Слова владельца при «Отдать в работу»; после старта не меняются. */
  readonly prompt: string | null;
  /** Коммит начатого слияния: пока стоит, исход неизвестен и сверяется по репозиторию. */
  readonly merging_head: string | null;
  /** Мс UTC: срок заявки; идёт только в `running`. */
  readonly deadline_at: number | null;
  /** Мс UTC: вышла из `running`; на этот простой сдвинется срок. */
  readonly paused_at: number | null;
  /** До какой стадии владелец подтвердил после `waitOwner`. */
  readonly confirmed_stage_key: string | null;
  /** Номер изменения для `view.changes`: растёт и от записи карточек и запусков команд. */
  readonly seq: number;
  /** Ревизия самой заявки — `expectedRev` её команд; от карточек не растёт. */
  readonly rev: number;
}

/**
 * `work` — видимая карточка стадии либо плана; `verify` — проверяющая работа внутри карточки (дочерняя задача);
 * `conflict` — «Конфликт слияния»; `summary` — «Итог».
 */
export type CardKind = "work" | "verify" | "conflict" | "summary";

/** Приставка ключа карточки «Доработка по замечанию» (К11): вне плана, по ключу на замечание; в `plan.json` двоеточие невозможно. */
export const NOTE_KEY = "note:";

/** Исход последнего слияния ветки карточки: слияние — действие без карточки. */
export interface MergeOutcome {
  /** Круг карточки, чью ветку вливали: у следующего круга исхода ещё нет. */
  readonly round: number;
  /** `filter` — слияние отклонено из-за фильтра git, ничего не тронуто. */
  readonly outcome: "merged" | "conflict" | "filter";
  /** Файлы конфликта либо фильтра; у `merged` пусто. */
  readonly files: readonly string[];
  readonly requestHead?: string;
}

/**
 * Карточка: задача с пометкой стадии. Название — у задачи, зависимости — в `task_dependency`. Двух карточек с равными
 * стадией, видом, ключом плана, предметом, шагом и кругом в заявке нет — на этом держится повтор после перезагрузки.
 */
export interface PipelineCard extends Waiting {
  readonly task_id: string;
  readonly campaign_id: string;
  readonly stage_key: string;
  readonly kind: CardKind;
  /** Ключ задачи в `plan.json`; `null` у карточек не из плана. */
  readonly plan_key: string | null;
  /** Роль, названная планом; `null` — первая роль стадии. */
  readonly role: string | null;
  /** Метка и «что сделать» из плана. */
  readonly label: string | null;
  readonly what: string | null;
  /** Команды проверки из плана. */
  readonly commands: readonly string[] | null;
  /** Карточка, которую проверяет или выручает эта (`verify`, `conflict`). */
  readonly subject_task_id: string | null;
  /** Номер записи в `verify` стадии предмета — только у `verify`. */
  readonly step: number | null;
  /** С единицы; растёт с каждым возвратом. */
  readonly round: number;
  readonly merge: MergeOutcome | null;
  /** Номер карточки в заявке; у проверяющей работы `null`. Выдаёт `addCard`. */
  readonly no: number | null;
  /** Возвраты по проверке — отдельно от `round`: предел считает только их. */
  readonly returns: number;
  /** Причина последнего возврата. */
  readonly return_cause: unknown;
  /** Круг, на котором спросили владельца: «спрошен» — пока он равен `round`. */
  readonly asked_round: number | null;
  /** Надзор: на этом круге напомнили и перепустили после сбоя — по одному разу. */
  readonly reminded_round: number | null;
  readonly relaunched_round: number | null;
  /** Вершина карточки после фиксации кодом: что вливать и где шли команды. */
  readonly head_branch: string | null;
  readonly head_commit: string | null;
  /** У карточки стадии `plan`: разобранный план либо отказ разбора и круг, на котором разобран. */
  readonly plan: unknown;
  readonly plan_round: number | null;
  /** Только у `verify`: пишет операция вердикта. */
  readonly verdict: "pass" | "fail" | null;
  readonly verdict_text: string | null;
  readonly verdict_at: number | null;
}

/** Запуск команд карточки: шаг стадии и круг. Без исхода — ещё идёт. */
export interface PipelineCheck {
  readonly task_id: string;
  /** Номер записи `verify`. */
  readonly step: number;
  readonly round: number;
  /** Номер запуска проверки; пока не выдан — `null`. */
  readonly run_id: string | null;
  readonly commit_sha: string;
  readonly started_at: number;
  readonly finished_at: number | null;
  readonly outcome: "pass" | "fail" | null;
}
