// P4-14: таблица кнопки шага. По случаю на каждую из двенадцати строк; имена и тела команд набраны литералами и сверены
// со схемами входа панели.
import { describe, expect, it } from "vitest";
import { PAYLOAD_SCHEMAS } from "../../core/application/transports/rpc-schemas.ts";
import { canStop, stepCommand, stepOf, stopCommand, type StepFacts } from "./step-table.ts";

const facts = (over: Partial<StepFacts> = {}): StepFacts => ({
  ownerReady: true, phase: "inbox", hasCriteria: true, assignment: { hostId: "h1" }, launchGate: { allowed: true, reason: null },
  check: "none", reviewConfirmed: false, attempt: "running", held: false, threadId: "thr_1", ...over,
});
const button = (id: string) => ({ kind: "button", id });

describe("строки таблицы кнопки шага", () => {
  it("1: владелец не настроен либо операции владельца закрыты — кнопки нет ни в одной фазе", () => {
    for (const phase of ["inbox", "analysis", "ready", "work", "review", "accepted"]) {
      expect(stepOf(facts({ ownerReady: false, phase }))).toStrictEqual({ kind: "none" });
    }
  });
  it("2: inbox — «В анализ»", () => expect(stepOf(facts())).toStrictEqual(button("analyze")));
  it("3: analysis без критериев — «Готово к работе»: критерий необязателен (D1187)", () =>
    expect(stepOf(facts({ phase: "analysis", hasCriteria: false }))).toStrictEqual(button("ready")));
  it("4: analysis с критериями — «Готово к работе»", () => expect(stepOf(facts({ phase: "analysis" }))).toStrictEqual(button("ready")));
  it("5: ready без назначения — «Назначить», даже когда пуск закрыт", () =>
    expect(stepOf(facts({ phase: "ready", assignment: null, launchGate: { allowed: false, reason: "attempt_active" } }))).toStrictEqual(button("assign")));
  it("6: ready, пуск разрешён и host сохранён — «Запустить»", () => expect(stepOf(facts({ phase: "ready" }))).toStrictEqual(button("launch")));
  it("7: ready, пуск закрыт — кнопки нет, причина сервера названа", () =>
    expect(stepOf(facts({ phase: "ready", launchGate: { allowed: false, reason: "attempt_active" } }))).toStrictEqual({ kind: "gate", reason: "attempt_active" }));
  it("7: источник пуска не подключён — кнопки нет и об этом сказано", () =>
    expect(stepOf(facts({ phase: "ready", launchGate: null }))).toStrictEqual({ kind: "gateUnknown" }));
  it("7: host назначения не сохранён — пуск закрыт при любом ответе пуска", () => {
    for (const launchGate of [{ allowed: true, reason: null }, { allowed: false, reason: "attempt_active" }, null]) {
      expect(stepOf(facts({ phase: "ready", assignment: { hostId: null }, launchGate }))).toStrictEqual({ kind: "host" });
    }
  });
  it("8: work с действующей попыткой — кнопки нет, исполнитель работает (D1046)", () => {
    for (const attempt of ["running", "awaiting_input"]) {
      expect(stepOf(facts({ phase: "work", attempt, launchGate: { allowed: true, reason: null } }))).toStrictEqual({ kind: "working" });
    }
  });
  it("видна причина остановки отдельной задачи, пока прежний тред числится работающим", () => {
    expect(stepOf(facts({ phase: "work", attempt: "running", attention: "silent" }))).toEqual({ kind: "silent" });
    expect(stepOf(facts({ phase: "work", attempt: "running", attention: "failed" }))).toEqual({ kind: "threadFailed" });
  });
  it("прежний тред возврата не остановлен — об этом, а не кнопка пуска и не совет остановить (D1212)", () => {
    for (const attempt of ["queued", "superseded"]) {
      expect(stepOf(facts({ phase: "work", attempt, previousWorking: true, launchGate: { allowed: false, reason: "attempt_still_open" } }))).toStrictEqual({ kind: "previousWorking" });
    }
  });
  it("8а: попытка остановлена, сорвана, неизвестна либо её нет — «Запустить снова», когда пуск открыт", () => {
    for (const attempt of ["finished", "failed_agent", "failed_infra", "lost", "unknown", "superseded", "none", null]) {
      expect(stepOf(facts({ phase: "work", attempt }))).toStrictEqual(button("relaunch"));
    }
  });
  it("8б: пуск закрыт, не подключён либо host не сохранён — без кнопки; остановка запрошена — кнопки нет вовсе", () => {
    const failed = { phase: "work", attempt: "failed_infra" };
    expect(stepOf(facts({ ...failed, launchGate: { allowed: false, reason: "attempt_active" } }))).toStrictEqual({ kind: "gate", reason: "attempt_active" });
    expect(stepOf(facts({ ...failed, launchGate: null }))).toStrictEqual({ kind: "gateUnknown" });
    expect(stepOf(facts({ ...failed, assignment: { hostId: null } }))).toStrictEqual({ kind: "host" });
    expect(stepOf(facts({ ...failed, assignment: null }))).toStrictEqual({ kind: "host" });
    expect(stepOf(facts({ phase: "work", attempt: "stop_requested" }))).toStrictEqual({ kind: "none" });
  });
  it("8в: ожидающая попытка возврата — решает допуск: открыт — «Запустить снова», пуск уже отправлен — без «работает»", () => {
    const queued = { phase: "work", attempt: "queued" };
    expect(stepOf(facts(queued))).toStrictEqual(button("relaunch"));
    const sent = { allowed: false, reason: "attempt_exists" };
    expect(stepOf(facts({ ...queued, launchGate: sent }))).toStrictEqual({ kind: "launchSent" });
    expect(stepOf(facts({ ...queued, launchGate: sent, assignment: { hostId: null } }))).toStrictEqual({ kind: "launchSent" });
    expect(stepOf(facts({ ...queued, launchGate: { allowed: false, reason: "launch_limit_reached" } })))
      .toStrictEqual({ kind: "gate", reason: "launch_limit_reached" });
    expect(stepOf(facts({ ...queued, launchGate: null }))).toStrictEqual({ kind: "gateUnknown" });
  });
  it("9: review без проверок — «Проверить», что бы ни говорило подтверждение", () => {
    for (const reviewConfirmed of [false, true, null]) expect(stepOf(facts({ phase: "review", reviewConfirmed }))).toStrictEqual(button("check"));
  });
  it("9а: последняя проверка не пройдена или прервана — «Проверить снова», что бы ни говорило подтверждение (D1042)", () => {
    for (const reviewConfirmed of [false, true, null]) {
      expect(stepOf(facts({ phase: "review", check: "unsuccessful", reviewConfirmed }))).toStrictEqual(button("recheck"));
    }
  });
  it("10: review, проверка есть, подтверждения нет либо поле чтения не подключено — «Подтвердить проверку»", () => {
    for (const reviewConfirmed of [false, null]) {
      expect(stepOf(facts({ phase: "review", check: "done", reviewConfirmed }))).toStrictEqual(button("verify"));
    }
  });
  it("11: review с подтверждённой проверкой — «Принять»", () =>
    expect(stepOf(facts({ phase: "review", check: "done", reviewConfirmed: true }))).toStrictEqual(button("accept")));
  it("12: принятая, архивная, отменённая и незнакомая фазы — кнопки нет", () => {
    for (const phase of ["accepted", "archived", "cancelled", "toString"]) expect(stepOf(facts({ phase }))).toStrictEqual({ kind: "none" });
  });
});

const TASK = { id: "t1", projectId: "p1", campaignId: "c1", rev: 7 };
const own = { task: "t1" };

describe("команды кнопок", () => {
  it.each([
    ["analyze", "task.transition", own, { to: "analysis" }],
    ["ready", "task.transition", own, { to: "ready" }],
    ["launch", "attempt.start", own, {}],
    ["relaunch", "attempt.start", own, {}],
    ["check", "check.run", own, {}],
    ["recheck", "check.run", own, {}],
    ["verify", "review.verify", own, { result: "pass" }],
    ["accept", "task.accept", { task: "t1", project: "p1", campaign: "c1" }, {}],
  ] as const)("%s → %s: область, тело и увиденная ревизия", (id, name, scope, payload) => {
    expect(stepCommand(id, TASK)).toStrictEqual({ name, scope, expectedRev: 7, payload });
    expect(PAYLOAD_SCHEMAS[name].safeParse(payload).success).toBe(true);
  });

  it("критерий и назначение получают тело из формы", () => {
    const criterion = { change: "add", text: "Отчёт есть", check: { path: "REPORT.md", expect: { kind: "exists" } } };
    const assign = { profile_revision_id: "pr1", assignee_node_id: "n1", assignee_host_id: "h1" };
    expect(stepCommand("criterion", TASK, criterion)).toStrictEqual({ name: "criteria.modify", scope: own, expectedRev: 7, payload: criterion });
    expect(stepCommand("assign", TASK, assign)).toStrictEqual({ name: "task.assign", scope: own, expectedRev: 7, payload: assign });
    expect(PAYLOAD_SCHEMAS["criteria.modify"].safeParse(criterion).success).toBe(true);
    expect(PAYLOAD_SCHEMAS["task.assign"].safeParse(assign).success).toBe(true);
  });
});

describe("остановка попытки (D1047)", () => {
  const work = (over: Partial<StepFacts>) => facts({ phase: "work", ...over });
  const can = (over: Partial<StepFacts>, refused = false) => canStop(work(over), refused);

  it("действующую попытку остановить можно; отправленный пуск — тоже", () => {
    for (const attempt of ["dispatching", "running", "awaiting_input"]) expect(can({ attempt })).toBe(true);
    expect(can({ attempt: "queued", launchGate: { allowed: false, reason: "attempt_exists" } })).toBe(true);
    expect(canStop(facts({ phase: "review", attempt: "running" }), false)).toBe(true);
  });

  it("закрытую, неизвестную, не отправленную и уже останавливаемую — нет; после отказа хоста — снова да", () => {
    for (const attempt of ["stopped", "finished", "failed_agent", "failed_infra", "superseded", "unknown", "stop_requested", "queued", null]) {
      expect(can({ attempt })).toBe(false);
    }
    expect(can({ attempt: "stop_requested" }, true)).toBe(true);
  });

  it("операции владельца закрыты либо задача принята — остановки нет", () => {
    expect(can({ ownerReady: false })).toBe(false);
    for (const phase of ["accepted", "cancelled"]) expect(canStop(facts({ phase, attempt: "running" }), false)).toBe(false);
  });

  it("команда — request_stop по задаче с номером попытки и увиденной ревизией", () => {
    const draft = stopCommand({ id: "t1", projectId: "p1", campaignId: "c1", rev: 7 }, "at1");
    expect(draft).toStrictEqual({ name: "request_stop", scope: { task: "t1" }, expectedRev: 7, payload: { attempt_id: "at1" } });
    expect(PAYLOAD_SCHEMAS["request_stop"]!.safeParse(draft.payload).success).toBe(true);
  });
});

describe("удержание и пуск без треда (D1123)", () => {
  const work = (over: Partial<StepFacts>) => facts({ phase: "work", ...over });

  it("удержание включено — вместо «Запустить» и «Запустить снова» так и сказано; назначить можно", () => {
    expect(stepOf(facts({ phase: "ready", held: true }))).toStrictEqual({ kind: "held" });
    expect(stepOf(work({ held: true, attempt: "failed_infra" }))).toStrictEqual({ kind: "held" });
    expect(stepOf(facts({ phase: "ready", held: true, assignment: null }))).toStrictEqual(button("assign"));
    expect(stepOf(facts({ phase: "ready", held: true, assignment: { hostId: null } }))).toStrictEqual({ kind: "host" });
  });

  it("попытка отправляется, а треда нет — «Запуск отправлен»; при удержании — «Запуск удержан»", () => {
    const sent = { attempt: "dispatching", threadId: null };
    expect(stepOf(work(sent))).toStrictEqual({ kind: "launchSent" });
    expect(stepOf(work({ ...sent, held: true }))).toStrictEqual({ kind: "launchHeld" });
    expect(stepOf(work({ attempt: "queued", threadId: null, held: true, launchGate: { allowed: false, reason: "attempt_exists" } })))
      .toStrictEqual({ kind: "launchHeld" });
  });

  it("D1147: тред есть, а исполнитель ещё не действовал — не «работает», а «тред создан»", () => {
    expect(stepOf(work({ attempt: "dispatching", threadId: "th1" }))).toStrictEqual({ kind: "threadStarted" });
    expect(stepOf(work({ attempt: "dispatching", threadId: "th1", held: true }))).toStrictEqual({ kind: "threadStarted" });
    expect(stepOf(work({ attempt: "running", threadId: "th1" }))).toStrictEqual({ kind: "working" });
  });
});

describe("работа, из которой пуском не выйти (T1528-r2)", () => {
  const work = (over: Partial<StepFacts>) => facts({ phase: "work", ...over });

  it("остановленную без подтверждения BB сервер заново не пускает — при любом допуске и удержании", () => {
    for (const over of [{}, { held: true }, { launchGate: null }, { launchGate: { allowed: false, reason: "task_not_ready" } }]) {
      expect(stepOf(work({ attempt: "stopped", ...over }))).toStrictEqual({ kind: "ended" });
    }
  });

  it("неясный исход без треда — потерянный ответ на создание треда; с тредом — по допуску", () => {
    expect(stepOf(work({ attempt: "unknown", threadId: null }))).toStrictEqual({ kind: "spawnLost" });
    expect(stepOf(work({ attempt: "unknown" }))).toStrictEqual(button("relaunch"));
  });
});


describe("без критерия принимает владелец по отчёту (D1184)", () => {
  it("на проверке — сразу «Принять»: ни «Проверить», ни «Подтвердить проверку», что бы ни говорили проверки", () => {
    for (const check of ["none", "unsuccessful", "done"] as const) {
      for (const reviewConfirmed of [false, true, null]) {
        expect(stepOf(facts({ phase: "review", hasCriteria: false, check, reviewConfirmed }))).toStrictEqual(button("accept"));
      }
    }
  });
  it("с критерием — прежний путь; владелец не настроен — кнопки нет", () => {
    expect(stepOf(facts({ phase: "review", check: "none" }))).toStrictEqual(button("check"));
    expect(stepOf(facts({ phase: "review", hasCriteria: false, ownerReady: false }))).toStrictEqual({ kind: "none" });
  });
});

describe("остановленная попытка (T1561)", () => {
  const facts = (over: object) => ({
    ownerReady: true, phase: "work", hasCriteria: true, assignment: { hostId: "h1" }, launchGate: { allowed: true, reason: null },
    check: "none" as const, reviewConfirmed: null, attempt: "stopped", held: false, threadId: "th-1", ...over,
  });
  it("подтверждённая BB — «Запустить снова»", () => {
    expect(stepOf(facts({ stopProven: true }))).toEqual({ kind: "button", id: "relaunch" });
  });
  it("без подтверждения — пуска нет", () => {
    expect(stepOf(facts({ stopProven: false }))).toEqual({ kind: "ended" });
  });
});

describe("«Остановить попытку» у потерянной (T1565)", () => {
  const facts = (over: object) => ({
    ownerReady: true, phase: "work", hasCriteria: true, assignment: { hostId: "h1" }, launchGate: null,
    check: "none" as const, reviewConfirmed: null, attempt: "lost", held: false, threadId: "th-1", ...over,
  });
  it("не останавливали — можно; просили — нечем, пока BB не отказал", () => {
    expect(canStop(facts({}), false)).toBe(true);
    expect(canStop(facts({ stopAsked: true }), false)).toBe(false);
    expect(canStop(facts({ stopAsked: true }), true)).toBe(true);
  });
});

describe("приёмка по показанному (T1566)", () => {
  const target = { id: "t1", projectId: "p1", campaignId: "k1", rev: 3 };

  it("команда приёмки несёт отпечаток показанного; прочие шаги его не берут", () => {
    expect(stepCommand("accept", { ...target, shownMark: "abc" }).payload).toEqual({ shown_mark: "abc" });
    expect(stepCommand("check", { ...target, shownMark: "abc" }).payload).toEqual({});
  });
});

describe("отказ о неподтверждённом исполнителе (T1569)", () => {
  const facts: StepFacts = {
    ownerReady: true, phase: "ready", hasCriteria: true, assignment: { hostId: "h1" }, launchGate: null, check: "none", reviewConfirmed: null,
    attempt: null, held: false, threadId: null,
  };

  it("шаг несёт провайдера и профиль из допуска; без них — прежний вид", () => {
    const named = { allowed: false, reason: "executor_not_attested", provider: "claude-code", profileId: "prof-live" };
    expect(stepOf({ ...facts, launchGate: named })).toStrictEqual({ kind: "gate", reason: "executor_not_attested", provider: "claude-code", profileId: "prof-live" });
    expect(stepOf({ ...facts, launchGate: { allowed: false, reason: "executor_not_attested" } })).toStrictEqual({ kind: "gate", reason: "executor_not_attested" });
  });
});
