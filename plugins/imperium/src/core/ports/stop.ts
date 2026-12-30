// P3D-05b: узкий порт остановки и заморозки для application. Реализует orchestration, связывает композиция: обратного
// импорта нет. Транзакция — параметр типа: порты не знают хранилища. Разрешающего значения по умолчанию у порта нет.
export interface FreezeScope {
  readonly kind: "campaign" | "project" | "node";
  readonly id: string;
}

/** Сверка заморозки для назначения: `true` — назначать нельзя. */
export interface FreezeCheck<Tx> {
  assignmentFrozen(tx: Tx, taskId: string, nodeId: string): boolean;
}

/** Команда, по которой просят остановку: от её имени идёт намерение, когда родителя `request_stop` нет (D810). */
export interface StopCommand {
  readonly kind: "command";
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly commandId: string;
}

export interface StopRules<Tx> extends FreezeCheck<Tx> {
  /** Возврат на доработку при живом треде (T1552-r1): `true` — остановка прежней попытки записана и ведётся. */
  returnStop(tx: Tx, attemptId: string, command: StopCommand): boolean;
  freezeNew(tx: Tx, scope: FreezeScope, now: number): void;
  unfreeze(tx: Tx, scope: FreezeScope, now: number): void;
  /** `confirmed` — остановка уже доказана; иначе обязательство записано и его ведёт проход диспетчера. */
  requestStop(tx: Tx, attemptId: string, command: StopCommand): {
    readonly outcome: "confirmed" | "stopping" | "unconfirmed";
    /** Новая выдача поставлена поверх определённого отказа хоста (P3D-05e). */
    readonly previous?: { readonly outcome: "refused"; readonly code: string };
  };
}
