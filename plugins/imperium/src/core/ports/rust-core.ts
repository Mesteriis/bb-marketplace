// Формы обмена с Rust-ядром для решений оркестрации (PR-05a, ADR-0013 §3). Только типы: ни импортов хоста, ни реализации.
// Отдельного порта здесь нет. Вызывает адаптер `createRustCore(...).call(op, payload)` (src/adapters/bb/rust-core.ts).
// `RustCorePort` из src/core/domain/dependencies.ts типизирован только нагрузкой графа и эти формы не принимает:
// расширить его должен потребитель `decide` (PR-05b).
// Времена — строки целых миллисекунд (ADR-0013 §3).

export type RustCoreDispatch =
  | { readonly state: "none" }
  | { readonly state: "sent" }
  | { readonly state: "unknown"; readonly since: string };

export interface RustCoreTaskFact {
  readonly id: string;
  readonly rev: number;
  readonly phase: "inbox" | "analysis" | "ready" | "work" | "review" | "accepted" | "archived" | "cancelled";
  readonly availability: "runnable" | "blocked" | "waiting_decision" | "needs_context" | "paused" | "unknown";
  /** `task.block_reason` из словаря data-schema §0; иное значение — unsupported_value. */
  readonly block_reason: string | null;
  readonly phase_since: string;
  readonly independent_review: boolean;
  readonly fingerprint_repeats: number;
  readonly dispatch: RustCoreDispatch;
  readonly budget_exceeded: boolean;
  /** Момент завершения треда без результата (S1); срок — `policy.t_ms`. */
  readonly finished_without_result_since: string | null;
  readonly continuations: number;
  readonly ready_without_executor_since: string | null;
  /** Когда S2 последний раз эскалировал задачу («один раз за окно»). */
  readonly no_executor_escalated_at: string | null;
  readonly handoff_unaccepted_since: string | null;
  readonly nudges: number;
  readonly quiet_since: string | null;
  readonly status_check: RustCoreStatusCheck;
  /** Сколько запросов статуса отправлено за эту тишину. */
  readonly status_requests: number;
}

/** Факты проверки статуса (решение T1137): нет / запрошена до срока / объяснена фактом / исполнитель не работает. */
export type RustCoreStatusCheck =
  | { readonly state: "none" }
  | { readonly state: "requested"; readonly until: string }
  | { readonly state: "explained"; readonly by: "tool_busy" | "approval_required" | "rate_limited" | "node_unreachable" }
  | { readonly state: "not_working" };

export interface RustCoreDecideInput {
  readonly snapshot: { readonly tasks: readonly RustCoreTaskFact[] };
  readonly signal: { readonly kind: "evaluate" };
  readonly policy: {
    readonly t_ms: string;
    readonly t_settle_ms: string;
    readonly same_failure_limit: number;
    readonly max_continuations: number;
    readonly max_nudges: number;
    /** Запросов статуса до эскалации, от 1; умолчание задаёт вызывающий. */
    readonly max_status_requests: number;
    /** Окно S2 «один раз за окно», мс, от 1; умолчание задаёт вызывающий. */
    readonly no_executor_window_ms: string;
  };
  readonly now: string;
}

/** Действие привязано к задаче снимка; нет действий — ничего не делать. */
export interface RustCoreAction {
  readonly task_id: string;
  readonly intent:
    | "create_assignment"
    | "reserve_slot"
    | "retry"
    | "reassign"
    | "escalate"
    | "wait_until"
    | "request_status"
    | "nudge_recipient"
    | "propose_replacement";
  readonly reason: string;
}

export interface RustCoreDecision {
  readonly actions: readonly RustCoreAction[];
  readonly wakeAt: string | null;
  readonly preconditions: readonly { readonly entity: "task"; readonly id: string; readonly rev: number }[];
}

export interface RustCoreTransitionInput {
  readonly machine: "task" | "attempt" | "assignment" | "handoff";
  readonly state: string;
  readonly event: string;
}

// --- тик планировщика (PR-05b, D377): `decide` со `signal.kind="tick"` --------------------------------

/** Кандидат исполнения; годность — факт вызывающего (P6B-01), ядро её не вычисляет. */
export interface RustCoreTickCandidate {
  readonly node_id: string;
  readonly host_id: string;
  /** `busy` — узел годен, но занят: без единого `ok` это `limit_reached`. */
  readonly state: "ok" | "busy" | "node_unreachable" | "node_incompatible";
}

export interface RustCoreTickTask {
  readonly id: string;
  readonly rev: number;
  readonly phase: RustCoreTaskFact["phase"];
  readonly availability: RustCoreTaskFact["availability"];
  /** Пусто ровно при `availability: "runnable"`; причина паузы — ровно при `"paused"`. */
  readonly block_reason: string | null;
  /** У задачи есть назначение в живом состоянии: действий она не получает и слота не занимает. */
  readonly has_live_assignment: boolean;
  /** Больше — раньше в очереди. */
  readonly priority: number;
  readonly created: string;
  readonly campaign_id: string;
  readonly inputs_current: boolean;
  /** `closed` — по правилу data-schema §0a.3. */
  readonly depends_on: readonly { readonly task_id: string; readonly closed: boolean }[];
  readonly executors: readonly RustCoreTickCandidate[];
}

/**
 * Состояние справедливости между тиками (D421): вызывающий хранит его и возвращает как есть. Кампании, которой
 * в `campaigns[]` уже нет, ядро не считает отказом: такие записи отбрасывает (D427). Первый тик —
 * `{ last_campaign: null, run: 0, slot_seq: 0, waiting: [] }`.
 */
export interface RustCoreTickFairness {
  readonly last_campaign: string | null;
  readonly run: number;
  readonly slot_seq: number;
  readonly waiting: readonly { readonly campaign_id: string; readonly since: number }[];
}

export interface RustCoreTickInput {
  readonly snapshot: {
    readonly tasks: readonly RustCoreTickTask[];
    readonly campaigns: readonly {
      readonly id: string;
      /** Вид паузы: от него зависит, кто вправе её снять. */
      readonly pause: null | "paused_by_owner" | "paused_unverified";
    }[];
    readonly limits: { readonly parallel_capacity: number; readonly parallel_used: number };
    readonly fairness: RustCoreTickFairness;
  };
  readonly signal: { readonly kind: "tick" };
  /** Слотов подряд у одной кампании при чужой очереди, от 1; умолчание задаёт вызывающий. */
  readonly policy: { readonly fair_run_limit: number };
  readonly now: string;
}

/** Выбранная пара задачи: ровно одна запись на каждое `create_assignment`, в порядке этих действий. */
export interface RustCoreTickPlacement {
  readonly task_id: string;
  readonly node_id: string;
  readonly host_id: string;
}

/**
 * Форма PR-05a, `placements` и `fairness` после выдач тика; действия идут в порядке очереди, у выбранной задачи `reserve_slot` перед
 * `create_assignment`; `wakeAt` тика всегда `null`. Ответ `evaluate` поля `placements` не несёт.
 */
export type RustCoreTickDecision = RustCoreDecision & {
  readonly placements: readonly RustCoreTickPlacement[];
  readonly fairness: RustCoreTickFairness;
};
