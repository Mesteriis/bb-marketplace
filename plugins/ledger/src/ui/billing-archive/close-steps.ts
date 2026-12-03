import { formatDay } from "../kit/dates.ts";
import type { StepState } from "../kit/steps.tsx";

export type CloseCheck = { id: string; title: string; detail: string; completed: boolean; unassigned?: number };

/** What the month close knows; each source loads on its own. */
export interface CloseFacts {
  checks: { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: readonly CloseCheck[] };
  rate:
    | { status: "loading" }
    | { status: "error"; message: string }
    /** `lastWorkingDay` is null while the month's production calendar is unconfirmed. */
    | { status: "manual"; lastWorkingDay: string | null }
    | { status: "confirmed"; detail: string }
    | { status: "notNeeded" };
  calculation: "loading" | "waiting" | "error" | "ready";
  /** The version of the month's current close, when the month has one. */
  closed: number | null;
  /** The month is closed, but its data changed after that. */
  late: boolean;
}

export type CloseStepAction = { kind: "task"; target: string; label: string } | { kind: "invoices"; label: string }
  /** Opens the manual rate form on a rate step that is not the current one: the rate can be confirmed any time. */
  | { kind: "rate"; label: string };

export interface CloseStep {
  id: "time" | "meetings" | "rate" | "calculation" | "closed";
  label: string;
  state: StepState;
  detail: string;
  action?: CloseStepAction;
}

/** A step before the guided order is applied: `pending` steps wait for data and never become current. */
type Draft = Omit<CloseStep, "state"> & { state: "done" | "open" | "blocked" | "pending" };

const pathChecks = ["time", "meetings"];

function checkStep(facts: CloseFacts, id: "time" | "meetings", label: string, done: string, open: string, action: string): Draft {
  const { checks } = facts;
  if (checks.status === "loading") return { id, label, state: "pending", detail: "Загрузка проверок месяца…" };
  if (checks.status === "error") return { id, label, state: "blocked", detail: checks.message };
  const check = checks.value.find(row => row.id === id);
  if (!check) return { id, label, state: "blocked", detail: "Проверка недоступна." };
  // Meetings without a task never hold the close: the step names them and links to the queue.
  const unassigned = id === "meetings" && check.unassigned ? ` · без задачи: ${check.unassigned}, закрытию не мешают` : "";
  const detail = (id === "meetings" ? check.detail : check.completed ? done : open) + unassigned;
  if (!check.completed) return { id, label, state: "open", detail, action: { kind: "task", target: id, label: action } };
  return unassigned ? { id, label, state: "done", detail, action: { kind: "task", target: id, label: "Открыть очередь" } }
    : { id, label, state: "done", detail };
}

function rateStep({ rate }: CloseFacts): Draft {
  const step = { id: "rate", label: "Курс подтверждён" } as const;
  switch (rate.status) {
    case "loading": return { ...step, state: "pending", detail: "Загрузка расчёта…" };
    case "error": return { ...step, state: "blocked", detail: rate.message };
    case "notNeeded": return { ...step, state: "done", detail: "Расчёт в валюте договора, курс не нужен." };
    case "confirmed": return { ...step, state: "done", detail: rate.detail };
    case "manual": return { ...step, state: "open", detail: rate.lastWorkingDay === null
      ? "Производственный календарь месяца не подтверждён: укажите последний рабочий день и курс ЦБ вручную."
      : `Официальный курс ЦБ на ${formatDay(rate.lastWorkingDay)} не получен автоматически: подтвердите его вручную.` };
  }
}

function calculationStep({ checks, calculation, closed, late }: CloseFacts): Draft {
  const step = { id: "calculation", label: "Расчёт" } as const;
  if (calculation !== "ready") return { ...step, state: "pending", detail: calculation === "loading" ? "Загрузка расчёта…" : "Расчёт появится после курса." };
  if (closed !== null && !late) return { ...step, state: "done", detail: "Сумма подтверждена." };
  if (checks.status === "error") return { ...step, state: "blocked", detail: "Проверки месяца недоступны." };
  if (checks.status === "ready") {
    if (!checks.value.length) return { ...step, state: "blocked", detail: "Проверки месяца недоступны." };
    const others = checks.value.filter(row => !row.completed && !pathChecks.includes(row.id));
    if (others.length) return { ...step, state: "blocked", detail: `Сначала: ${others.map(row => row.title).join(", ")}.`,
      action: { kind: "task", target: others[0].id, label: `Открыть «${others[0].title}»` } };
  }
  return { ...step, state: "open", detail: late
    ? "Есть поздние поправки: подтверждение создаст новую версию."
    : "Проверьте часы и суммы по проектам и подтвердите расчёт." };
}

function closedStep({ closed, late }: CloseFacts): Draft {
  const step = { id: "closed", label: "Закрыт" } as const;
  if (closed !== null && !late) return { ...step, state: "done", detail: `Месяц закрыт · версия ${closed}`,
    action: { kind: "invoices", label: "Перейти к счетам" } };
  return { ...step, state: "pending", detail: closed !== null ? `Закрыта версия ${closed}; поправки ждут подтверждения.` : "Месяц ещё не закрыт." };
}

/**
 * «Время собрано → Встречи разобраны → Курс подтверждён → Расчёт → Закрыт». The first unfinished step whose
 * predecessors are all done is the current one; a step with an obstacle says so whatever its place.
 */
export function closeSteps(facts: CloseFacts): CloseStep[] {
  const drafts = [
    checkStep(facts, "time", "Время собрано", "Все записи месяца отправлены.", "Есть черновики или таймеры по договору.", "Открыть время"),
    checkStep(facts, "meetings", "Встречи разобраны", "", "", "Разобрать встречи"),
    rateStep(facts), calculationStep(facts), closedStep(facts),
  ];
  let clear = true;
  return drafts.map(({ state, ...step }) => {
    if (state === "done") return { ...step, state };
    const current = clear && state === "open";
    clear = false;
    const result: CloseStep = { ...step, state: state === "blocked" ? "blocked" : current ? "active" : "waiting" };
    if (step.id === "rate" && state === "open" && !current) result.action = { kind: "rate", label: "Подтвердить курс" };
    return result;
  });
}
