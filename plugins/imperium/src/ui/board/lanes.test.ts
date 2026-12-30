import { describe, expect, it } from "vitest";
import { EXECUTION_STATES, PHASES } from "../../core/i18n/index.ts";
import type { BoardTask } from "../ports.ts";
import type { Step } from "../s1/step-table.ts";
import { BOARD_RU } from "../i18n/ru/board.ts";
import { COLUMNS, inColumnOrder, lanesOf, PLACE_TITLES, placeOf, SELECTIONS, standingOf } from "./lanes.ts";

function task(taskId: string, over: Partial<BoardTask> = {}): BoardTask {
  return {
    taskId, rev: 1, title: taskId, priority: 0, project: { id: "p1", name: "web" }, campaign: { id: "c1", title: "Запуск" },
    phase: "work", stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null,
    reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [], ...over,
  };
}
const by = (profileId: string, name: string) => ({ assignee: { profileId, name } });
const names = (lanes: ReturnType<typeof lanesOf>) => lanes.map((lane) => lane.name);

describe("order inside a column", () => {
  it("priority descending, then task id: b(1), a(1), c(2) → c, a, b", () => {
    const tasks = [task("b", { priority: 1 }), task("a", { priority: 1 }), task("c", { priority: 2 })];
    expect(inColumnOrder(tasks).map((t) => t.taskId)).toEqual(["c", "a", "b"]);
    expect(tasks.map((t) => t.taskId)).toEqual(["b", "a", "c"]);
  });
  it("ids compare by code units, not by locale", () => {
    expect(inColumnOrder([task("a"), task("B"), task("a10"), task("a9")]).map((t) => t.taskId)).toEqual(["B", "a", "a10", "a9"]);
  });
});

describe("lanes", () => {
  it("by assignee: «Анна», «Яков», then the unassigned one", () => {
    const lanes = lanesOf([task("n"), task("y", by("a2", "Яков")), task("a", by("a1", "Анна"))], "assignee");
    expect(names(lanes)).toEqual(["Анна", "Яков", null]);
    expect(lanes.map((lane) => lane.tasks.map((t) => t.taskId))).toEqual([["a"], ["y"], ["n"]]);
  });
  it("russian collation, then the identifier", () => {
    const tasks = [task("1", by("z", "ёж")), task("2", by("b", "Ель")), task("3", by("y", "Яна")), task("4", by("a", "ёж"))];
    expect(lanesOf(tasks, "assignee").map((lane) => lane.id)).toEqual(["a", "z", "b", "y"]);
  });
  it("by project and by campaign", () => {
    const tasks = [task("1", { project: { id: "p2", name: "web" }, campaign: { id: "c2", title: "Бета" } }), task("2")];
    expect(lanesOf(tasks, "project").map((lane) => lane.id)).toEqual(["p1", "p2"]);
    expect(names(lanesOf(tasks, "campaign"))).toEqual(["Бета", "Запуск"]);
  });
  it("without grouping there is one nameless lane with every task", () => {
    expect(lanesOf([task("1"), task("2")], "none")).toEqual([{ id: "", name: null, tasks: [task("1"), task("2")] }]);
  });
});

// T1557 (D1201): where a task stands on the board. Literals: Ж — «Ждут вас», Р — «В работе», Н — «Новые», П — «Приняты»,
// О — выборка «Отменённые», А — выборка «Архив». The order of the attempt states is the order of the server's dictionary.
const STATES = ["none", "queued", "dispatching", "running", "awaiting_input", "stop_requested", "stopped", "finished", "failed_agent", "failed_infra", "lost", "unknown", "superseded"] as const;
const PLACES = { Ж: "waiting", Р: "active", Н: "new", П: "accepted", О: "cancelled", А: "archive" } as const;
const TABLE = {
  //          нет ждёт пуск раб. вопр стоп-запр стоп конч сбой-исп сбой-пуска потер неясн замен
  inbox:     "Н   Ж    Р    Р    Ж    Р    Ж    Ж    Ж    Ж    Ж    Ж    Ж",
  analysis:  "Н   Ж    Р    Р    Ж    Р    Ж    Ж    Ж    Ж    Ж    Ж    Ж",
  ready:     "Н   Ж    Р    Р    Ж    Р    Ж    Ж    Ж    Ж    Ж    Ж    Ж",
  work:      "Ж   Ж    Р    Р    Ж    Р    Ж    Ж    Ж    Ж    Ж    Ж    Ж",
  review:    "Ж   Ж    Ж    Ж    Ж    Р    Ж    Ж    Ж    Ж    Ж    Ж    Ж",
  accepted:  "П   П    П    П    П    П    П    П    П    П    П    П    П",
  archived:  "А   А    А    А    А    А    А    А    А    А    А    А    А",
  cancelled: "О   О    О    О    О    О    О    О    О    О    О    О    О",
} as const;

type State = (typeof STATES)[number];
const attempted = (state: State, over: Partial<NonNullable<BoardTask["attempt"]>> = {}): BoardTask["attempt"] =>
  (state === "none" ? null : { attemptNo: 1, executionState: state, nodeId: "n1", hostId: "h1", ...over });

describe("колонка или выборка задачи", () => {
  it("слева направо: «Ждут вас», «В работе», «Новые», «Приняты»; отменённые и архив — не колонки", () => {
    expect(COLUMNS.map((place) => BOARD_RU[PLACE_TITLES[place]])).toEqual(["Ждут вас", "В работе", "Новые", "Приняты"]);
    expect(SELECTIONS.map((place) => BOARD_RU[PLACE_TITLES[place]])).toEqual(["Отменённые", "Архив"]);
  });

  it("каждое сочетание фазы и состояния попытки — ровно в одном месте: 8 × 13", () => {
    const seen = Object.entries(TABLE).flatMap(([phase, row]) => {
      const marks = row.trim().split(/\s+/) as (keyof typeof PLACES)[];
      expect(marks).toHaveLength(STATES.length);
      return STATES.map((state, at) => [phase, state, placeOf(task("t", { phase: phase as BoardTask["phase"], attempt: attempted(state) })), PLACES[marks[at]!]]);
    });
    expect(seen).toHaveLength(104);
    expect(seen.filter(([, , got, expected]) => got !== expected)).toEqual([]);
    // Словари перечислены целиком: новая фаза или состояние сюда не войдут незамеченными.
    expect([Object.keys(TABLE).sort(), [...STATES].sort()]).toEqual([[...PHASES].sort(), [...EXECUTION_STATES].sort()]);
  });

  it("ожидающая попытка с отправленным пуском — в работе; без него ждёт владельца", () => {
    const at = (over: object) => placeOf(task("t", { attempt: attempted("queued", over) }));
    expect([at({ inFlight: true }), at({})]).toEqual(["active", "waiting"]);
  });

  it("вопрос и неясное состояние задачи ставят открытую задачу к «Ждут вас», закрытую не двигают", () => {
    for (const availability of ["waiting_decision", "needs_context", "unknown"] as const) {
      expect([placeOf(task("t", { availability })), placeOf(task("t", { availability, phase: "inbox" })), placeOf(task("t", { availability, attempt: attempted("running") }))]).toEqual(["waiting", "waiting", "waiting"]);
      expect([placeOf(task("t", { availability, phase: "accepted" })), placeOf(task("t", { availability, phase: "cancelled" }))]).toEqual(["accepted", "cancelled"]);
    }
    expect([placeOf(task("t", { phase: "ready", availability: "blocked" })), placeOf(task("t", { phase: "ready", availability: "paused" }))]).toEqual(["new", "new"]);
  });

  it("незнакомая фаза или состояние — не пропадает: «Ждут вас»", () => {
    expect([placeOf(task("t", { phase: "later" as BoardTask["phase"] })), placeOf(task("t", { attempt: attempted("later" as State) }))]).toEqual(["waiting", "waiting"]);
  });
});

describe("строка состояния и следующий шаг", () => {
  const line = (over: Partial<BoardTask>, step?: Step) => BOARD_RU[standingOf(task("t", over), step).line];

  it.each([
    ["inbox", "none", {}, "Новая, ещё не разобрана"], ["analysis", "none", {}, "На разборе"], ["ready", "none", {}, "Готова к запуску"],
    ["work", "none", {}, "Исполнитель не запущен"], ["work", "queued", {}, "Ждёт запуска"], ["work", "queued", { inFlight: true }, "Запуск отправлен"],
    ["work", "dispatching", {}, "Запуск отправлен"], ["work", "dispatching", { awaitingAction: true }, "Тред создан, ждём первого действия исполнителя"],
    ["work", "running", {}, "Исполнитель работает"], ["work", "awaiting_input", {}, "Исполнитель ждёт вашего ответа"],
    ["work", "running", { attention: "silent" }, "Закончил без отчёта"], ["work", "running", { attention: "failed" }, "Упал"],
    ["work", "stop_requested", {}, "Останавливается"], ["work", "stopped", {}, "Остановлена"],
    ["work", "stopped", { stopUnproven: true }, "Остановка не подтверждена BB: тред может ещё работать"],
    ["work", "stopped", { modelMismatch: true }, "Исполнитель работает не на назначенной модели"],
    ["work", "finished", {}, "Исполнитель закончил, но не сдал задачу"], ["work", "failed_agent", {}, "Исполнитель не справился"],
    ["work", "failed_infra", {}, "Запуск сорвался"], ["work", "failed_infra", { withdrawn: true }, "Пуск снят до отправки"],
    ["work", "lost", {}, "Связь с исполнителем потеряна"], ["work", "unknown", {}, "Исход запуска неясен"], ["work", "superseded", {}, "Попытка заменена"],
    ["review", "running", {}, "Сделано, ждёт проверки"], ["review", "stop_requested", {}, "Останавливается"], ["review", "awaiting_input", {}, "Исполнитель ждёт вашего ответа"],
    ["review", "stopped", { stopUnproven: true }, "Остановка не подтверждена BB: тред может ещё работать"],
    ["accepted", "finished", {}, "Принята"], ["cancelled", "stopped", {}, "Отменена"], ["archived", "none", {}, "В архиве"],
  ] as const)("%s × %s %o: «%s»", (phase, state, over, said) => {
    expect(line({ phase, attempt: attempted(state, over) })).toBe(said);
  });

  it("молчаливая отдельная задача переходит в «Ждут вас»", () => {
    expect(standingOf(task("t", { phase: "work", attempt: attempted("running", { attention: "silent" }) })).place).toBe("waiting");
  });

  it("проверка пройдена либо не нужна — «Готово к приёмке»; принятая без неё так и названа", () => {
    expect(line({ phase: "review", reviewComplete: true, evidenceComplete: true })).toBe("Готово к приёмке");
    expect(line({ phase: "review", withoutCheck: true })).toBe("Готово к приёмке");
    expect(line({ phase: "review", reviewComplete: true })).toBe("Сделано, ждёт проверки");
    expect(line({ phase: "accepted", withoutCheck: true })).toBe("Принята без автоматической проверки");
  });

  it("вопрос и неясное состояние задачи названы вперёд состояния попытки", () => {
    const running = { attempt: attempted("running") };
    expect([line({ ...running, availability: "waiting_decision" }), line({ ...running, availability: "needs_context" }), line({ ...running, availability: "unknown" })])
      .toEqual(["Ждёт вашего решения", "Исполнителю не хватает данных", "Состояние неизвестно"]);
  });

  const button = (id: "analyze" | "accept" | "check" | "recheck" | "verify" | "relaunch"): Step => ({ kind: "button", id });

  it("кнопка шага уточняет проверку и сама становится следующим шагом", () => {
    const review = { phase: "review" as const };
    expect(["check", "recheck", "verify", "accept"].map((id) => [line(review, button(id as "check")), standingOf(task("t", review), button(id as "check")).next])).toEqual([
      ["Сделано, ждёт проверки", "check"], ["Проверка не прошла", "recheck"], ["Проверка пройдена, ждёт подтверждения", "verify"], ["Готово к приёмке", "accept"],
    ]);
  });

  it("то, что видно только чтению задачи: прежний тред не остановлен, пуски удержаны", () => {
    const queued = { attempt: attempted("queued") };
    expect(line(queued, { kind: "gate", reason: "attempt_still_open" })).toBe("Прежний тред ещё не остановлен");
    expect([line(queued, { kind: "held" }), line({ attempt: attempted("dispatching") }, { kind: "launchHeld" })]).toEqual(["Запуск удержан после перезапуска", "Запуск удержан после перезапуска"]);
  });

  it("без шага и без кнопки следующего шага нет", () => {
    expect([standingOf(task("t")).next, standingOf(task("t"), { kind: "working" }).next, standingOf(task("t"), button("relaunch")).next]).toEqual([null, null, "relaunch"]);
    expect(standingOf(task("t", { phase: "inbox" }), button("analyze"))).toEqual({ place: "new", line: "board.state.inbox", next: "analyze" });
  });
});
