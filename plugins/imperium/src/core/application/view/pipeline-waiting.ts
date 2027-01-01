// К8 (T1575, contract.md «Waiting»): ожидание владельца — причина и что он может сделать.

/** Вопрос карточки заявку не останавливает; `stop` — вся заявка (стык 13). */
const CARD_ANSWER = ["repeat", "open_thread", "stop"] as const;

/** Те же причины у карточки и у заявки различаются тем, чем на них отвечают. */
const ON_CARD: Readonly<Record<string, readonly string[]>> = { run_stalled: ["repeat", "stop"], limit_cards: ["repeat", "stop"], reconcile_question: CARD_ANSWER };

const ACTIONS: Readonly<Record<string, readonly string[]>> = {
  returns_exceeded: CARD_ANSWER,
  report_blocked: CARD_ANSWER,
  run_stalled: ["resume", "stop"],
  conflict_unresolved: CARD_ANSWER,
  check_cancelled: CARD_ANSWER,
  command_unavailable: CARD_ANSWER,
  step_refused: CARD_ANSWER,
  introduction_binding_lost: ["stop"],
  thread_failed: CARD_ANSWER,
  silent: CARD_ANSWER,
  permission_pending: CARD_ANSWER,
  // Треда, ведущего к ответу, у фильтра git нет: правят репозиторий и повторяют.
  merge_filter: ["repeat", "stop"],
  result_ready: ["accept_merge", "accept_keep", "return", "stop"],
  stage_ready: ["resume", "return", "stop"],
  plan_rejected: ["repeat", "stop"],
  limit_cards: ["resume", "stop"],
  limit_time: ["resume", "stop"],
  profile_missing: ["resume", "stop"],
  main_thread_closed: ["resume", "stop"],
  reconcile_question: ["open_thread", "stop"],
  // Ждут карточки: отвечают по ним, у самой заявки — только остановка.
  cards_waiting: ["stop"],
};

export interface Waiting {
  readonly reason: string;
  readonly cardId: string | null;
  readonly since: number;
  readonly params: Record<string, string | number>;
  readonly actions: readonly string[];
}

export const choiceWaiting = (since: number): Waiting => ({ reason: "reconcile_question", cardId: null,
  since, params: { productChoice: 1 }, actions: ["stop"] });

interface Waited {
  readonly wait_reason: string | null;
  readonly wait_params_json: string | null;
  readonly wait_since: number | null;
}

function protectedActions(params: Record<string, string | number>): readonly string[] {
  return typeof params.protectedPaths === "string" ? ["allow_protected", "return_protected", "stop"] : ["return_protected", "stop"];
}

export function waitingOf({ wait_reason, wait_params_json, wait_since }: Waited, cardId: string | null, projectChoice = false): Waiting | null {
  if (wait_reason === null) return null;
  const params = wait_params_json === null ? {} : (JSON.parse(wait_params_json) as Record<string, string | number>);
  const actions = params.productChoice === 1 ? ["stop"]
    : projectChoice && cardId === null && wait_reason === "result_ready" ? ["choose", "return", "stop"]
    : cardId !== null && typeof params.wholeCheckHead === "string" && typeof params.wholeCheckWarning === "string" ? ["repeat", "show_as_is", "stop"]
    : cardId === null && wait_reason === "returns_exceeded" && params.cause === "live"
      ? typeof params.retryStage === "string" ? ["repeat", "stop"] : ["stop"]
    : wait_reason === "protected_paths" ? protectedActions(params)
    : (cardId === null ? undefined : ON_CARD[wait_reason]) ?? ACTIONS[wait_reason] ?? ["stop"];
  return { reason: wait_reason, cardId, since: wait_since!, params, actions };
}
