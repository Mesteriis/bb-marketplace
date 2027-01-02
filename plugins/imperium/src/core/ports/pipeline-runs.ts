// К8 (T1575): записи прогона для операций заявки. Хранилище конвейера живёт в `orchestration`, а операции — в
// `application`: между ними этот порт, связывает композиция.
import type { SchemeConflict } from "../domain/scheme-proposal.ts";

export type RunState = "backlog" | "running" | "paused" | "waiting_owner" | "stopped" | "done";

export interface RunStamp {
  readonly actor: string;
  readonly now: number;
}

/** Автор коммитов владельца из его git; `null` — не задан. */
export type RunAuthor = { readonly name: string; readonly email: string } | null;

/** Карточка глазами «вернуть» и «повторить» (К11). */
export interface ControlCard {
  readonly task_id: string;
  readonly stage_key: string;
  readonly kind: "work" | "verify" | "conflict" | "summary";
  readonly plan_key: string | null;
  readonly what: string | null;
  readonly commands: readonly string[] | null;
  readonly subject_task_id: string | null;
  readonly round: number;
  readonly phase: string;
  /** `null` — карточку ни разу не пускали. */
  readonly attempt: string | null;
  readonly after: readonly string[];
  readonly asked_round: number | null;
  readonly wait_reason: string | null;
  /** У вопроса про проверяющую работу называет её задачу (`task`). */
  readonly wait_params: Readonly<Record<string, string | number>> | null;
  /** Исход последнего слияния и его круг. */
  readonly merge: { readonly round: number; readonly outcome: string } | null;
}

export interface ControlTarget {
  readonly kind: "return" | "repeat";
  readonly stage_key: string;
  /** Замечание владельца; у повтора его может не быть. */
  readonly note: string | null;
}

/** `renew` — новый круг карточки `of` новой задачей; `extra` — «Доработка по замечанию» стадии карточек плана. */
export type ControlAction =
  | { readonly kind: "cancel"; readonly task_id: string }
  | { readonly kind: "archive"; readonly task_id: string }
  | { readonly kind: "renew"; readonly of: string; readonly round: number; readonly what: string | null; readonly continuesStarted?: true }
  | { readonly kind: "extra"; readonly stage_key: string; readonly plan_key: string; readonly round: number; readonly what: string; readonly commands: readonly string[] }
  | { readonly kind: "note"; readonly task_id: string; readonly what: string }
  | { readonly kind: "unmark"; readonly task_id: string }
  /** Новый круг той же карточки: шаг проверки повторяется. */
  | { readonly kind: "round"; readonly task_id: string }
  /** Только слияние ещё раз: проверки прежнего круга в силе. */
  | { readonly kind: "remerge"; readonly task_id: string }
  /** Счётчик возвратов обнуляется: владелец ответил замечанием. */
  | { readonly kind: "forgive"; readonly task_id: string }
  /** Шаг вернёт карточку автору, не проверяя заново; счётчик возвратов обнуляется при замечании. */
  | { readonly kind: "send_back"; readonly task_id: string; readonly keepReturns?: true }
  /** Сорвавшаяся работа (`task_id` — карточки или проверяющей) снова ждёт пуска. */
  | { readonly kind: "relaunch"; readonly task_id: string }
  /** Живая работа: молчание считается заново. */
  | { readonly kind: "listen"; readonly task_id: string }
  /** Замечание в тред живой работы. */
  | { readonly kind: "tell"; readonly task_id: string; readonly text: string };

export type ControlPlan =
  | { readonly ok: true; readonly actions: readonly ControlAction[] }
  | { readonly ok: false; readonly code: "stage_not_found" | "stage_ahead" | "run_state_conflict" | "card_not_found" | "card_not_waiting" };

export interface PipelineRunsPort<Tx> {
  pipelineState(tx: Tx, pipelineId: string): "active" | "archived" | undefined;
  /** Заявка в бэклоге. */
  create(tx: Tx, run: { readonly campaign_id: string; readonly pipeline_id: string; readonly branch: string }, by: RunStamp): void;
  run(tx: Tx, campaignId: string): {
    readonly pipeline_id: string;
    readonly state: RunState;
    readonly finish_started: 0 | 1;
    readonly rev: number;
    readonly wait_reason: string | null;
    readonly wait_params?: Readonly<Record<string, string | number>> | null;
    readonly result_head: string | null;
    readonly merging_head?: string | null;
  } | undefined;
  requiresProjectChoice(tx: Tx, campaignId: string): boolean;
  wholeOfferReady(tx: Tx, campaignId: string): boolean;
  showAsIs(tx: Tx, campaignId: string, taskId: string, by: RunStamp): boolean;
  /** Из бэклога в работу; `false` — конвейер в архиве. */
  start(tx: Tx, campaignId: string, by: RunStamp, author: RunAuthor): boolean;
  /** Пояснение владельца при «Отдать в работу»: уходит первым сообщением главного треда и в файл заявки. */
  explain(tx: Tx, campaignId: string, prompt: string, by: RunStamp): void;
  finishStarted(tx: Tx, campaignId: string, by: RunStamp): void;
  editWhileFinishing(tx: Tx, campaignId: string, by: RunStamp): void;
  pause(tx: Tx, campaignId: string, by: RunStamp): void;
  /**
   * Снимает причину ожидания: срок, предел карточек, подтверждение стадии. Из паузы с неснятым вопросом заявка возвращается
   * ждать его; `refused` — вопрос «Продолжить» не решает.
   */
  waitsForSurvey(tx: Tx, campaignId: string): boolean;
  resume(tx: Tx, campaignId: string, by: RunStamp, note?: string): "running" | "waiting_owner" | "refused";
  /** Итог принят: заявка закрыта, вопрос снят. Конфликты схемы остаются для бэклога. */
  finish(tx: Tx, campaignId: string, result: "merged" | "branch_kept", by: RunStamp, shownHead?: string, commandId?: string): readonly SchemeConflict[] | void;
  /** Останавливает заявку и называет живые попытки её карточек: остановить их — дело зовущего. */
  stop(tx: Tx, campaignId: string, by: RunStamp): readonly string[];
  /** Что сделать, чтобы вернуть заявку на стадию либо повторить её. Только чтения. */
  control(tx: Tx, campaignId: string, target: ControlTarget): ControlPlan;
  /** Ответ на вопрос одной карточки заявки. Только чтения. */
  answer(tx: Tx, campaignId: string, taskId: string, note: string | null): ControlPlan;
  /** Карточка для уже заведённой задачи по действию `renew` или `extra`. */
  /** Идея исправлена: новая ревизия заявки и, если назван, другой конвейер. */
  revise(tx: Tx, campaignId: string, pipelineId: string | undefined, by: RunStamp): void;
  /** «Повторить» отказавший шаг заявки без карточки: вопрос снят, переделывать нечего. Негодная стадия — отказ без записи. */
  retried(tx: Tx, campaignId: string, stageKey: string, by: RunStamp): "stage_not_found" | "stage_ahead" | null;
  /** Отдаёт команды проверки заведённой карточки: по ним задача получает обязательные критерии. */
  addControlCard(tx: Tx, campaignId: string, taskId: string, action: Extract<ControlAction, { kind: "renew" | "extra" }>, by: RunStamp): readonly string[];
  /** Чем заменить работу, которую нельзя пустить заново: новой задачей либо новым кругом предмета. */
  replacement(tx: Tx, campaignId: string, taskId: string): readonly ControlAction[];
  markCard(tx: Tx, action: Extract<ControlAction, { kind: "note" | "unmark" | "round" | "remerge" | "send_back" | "listen" | "forgive" }>, by: RunStamp): void;
  /** Заявка встала на стадию: ожидание снято, подтверждение этой и следующих стадий отменено, ждавшая идёт дальше. */
  returned(tx: Tx, campaignId: string, stageKey: string, by: RunStamp): void;
  /** Добавляет точные пути в допуск заявки и обновляет её открытые вопросы о защите. */
  allowProtectedPaths(tx: Tx, campaignId: string, paths: readonly string[], by: RunStamp): void;
  /** Заявка, ждавшая только ответов по карточкам (`cards_waiting`), идёт дальше. */
  answered(tx: Tx, campaignId: string, by: RunStamp): void;
}
