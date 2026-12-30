// К2 (T1575, design.md §5, §7): пределы заявки — возвраты, часы, карточки и два предела пусков.
import type { Limits, Stage } from "./types.ts";

/** Настройки «Исполнителей одновременно» и «Проверяющих одновременно»: шаг получает их входом. */
export interface LaunchCaps {
  readonly authors: number;
  readonly reviewers: number;
  /** Провайдеры, на которых новых пусков нет: у них исчерпан лимит. */
  readonly halted?: ReadonlySet<string>;
}

export interface Seat {
  readonly task_id: string;
  readonly stage_key: string;
  /** Проверяющая работа: считается по своему пределу. */
  readonly reviewer: boolean;
}

/** `returns` — сколько раз карточку уже возвращал конвейер. */
export const mayReturn = (returns: number, limit: number): boolean => returns < limit;

/** Срок заявки — момент; его сдвигает на простой и поднимает тот, кто ведёт состояние заявки (contract.md, стык 2). */
export const runExpired = (deadlineAt: number | null, now: number): boolean => deadlineAt !== null && now >= deadlineAt;

/** Что разбору плана нужно от версии: сколько карточек ещё помещается и роли стадии, куда план разворачивается. */
export function planRules(stages: readonly Stage[], limits: Limits, planKey: string): { maxCards: number; roles: readonly string[] } {
  const fanout = stages.slice(stages.findIndex((stage) => stage.key === planKey) + 1).find((stage) => stage.kind === "fanout");
  return {
    maxCards: limits.cards - stages.filter((stage) => stage.kind !== "fanout").length,
    roles: fanout && fanout.kind !== "owner" ? fanout.roles.map((entry) => entry.role) : [],
  };
}

/** Кому из ждущих пуска досталось место. Авторы держат общий предел и предел стадии, проверяющие — только свой. */
export function allot(wanted: readonly Seat[], busy: readonly Seat[], caps: LaunchCaps, parallel: (stageKey: string) => number): ReadonlySet<string> {
  const taken = [...busy];
  const fits = (seat: Seat) => {
    const same = taken.filter((other) => other.reviewer === seat.reviewer);
    if (seat.reviewer) return same.length < caps.reviewers;
    return same.length < caps.authors && same.filter((other) => other.stage_key === seat.stage_key).length < parallel(seat.stage_key);
  };
  const granted = new Set<string>();
  for (const seat of wanted) {
    if (!fits(seat)) continue;
    taken.push(seat);
    granted.add(seat.task_id);
  }
  return granted;
}
