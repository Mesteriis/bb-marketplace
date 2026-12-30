// P7-14, выход (11а), D741: состояние критериев задачи для панели — только тип порта. Реализация — `readCriteriaState` в
// хранилище проверки; читатель задаёт тот, кто связывает (`ports` хранилище не импортирует).

export interface CriteriaState {
  /** Номер последнего запуска текущей попытки; `null` — запусков нет. */
  readonly runNo: number | null;
  readonly complete: boolean;
  /** Обязательные критерии задачи; `passed` — только при полном последнем живом запуске с итогом `pass`. */
  readonly criteria: readonly { readonly criterionId: string; readonly version: number; readonly passed: boolean }[];
}

export type CriteriaStatePort<R> = (reader: R, taskId: string) => CriteriaState;
