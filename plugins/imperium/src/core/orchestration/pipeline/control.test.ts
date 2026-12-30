// К11 (T1575): цель «вернуть на стадию» либо «повторить стадию» → действия. Чистая функция, ожидаемое — литералами.
import { describe, expect, it } from "vitest";
import { newProjectPipeline } from "./builtin-new-project.ts";
import { answer, control, noted, type ControlInput } from "./control.ts";
import type { ControlCard } from "../../ports/pipeline-runs.ts";
import type { PipelineVersion } from "./types.ts";

const model = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };
const roles = [{ role: "developer", model }];
const work = (key: string, kind: "agent" | "plan" | "fanout") =>
  ({ key, title: key, kind, roles, permissionMode: "full" as const, parallel: 3, verify: [], waitOwner: false, returns: 3, cardMinutes: 60 });
const version: PipelineVersion = {
  pipeline_id: "dev", version: 1, limits: { cards: 40, runHours: 12 },
  stages: [work("arch", "agent"), work("plan", "plan"), work("build", "fanout"), { key: "accept", title: "accept", kind: "owner" }],
};

const card = (task_id: string, over: Partial<ControlCard> = {}): ControlCard => ({
  task_id, stage_key: "build", kind: "work", plan_key: task_id, what: "Сделать", commands: ["go test ./..."], subject_task_id: null, round: 1,
  phase: "work", attempt: "running", after: [], asked_round: null, wait_reason: null, wait_params: null, merge: null, ...over,
});
const accepted = (task_id: string, over: Partial<ControlCard> = {}) => card(task_id, { phase: "accepted", attempt: "finished", ...over });
const arch = accepted("arch", { stage_key: "arch", plan_key: null, what: null, commands: null });
const plan = accepted("plan", { stage_key: "plan", plan_key: null, what: null, commands: null });
const fresh = (task_id: string, over: Partial<ControlCard> = {}) => card(task_id, { phase: "ready", attempt: null, ...over });
/** Идёт исполнение: одна карточка принята, одна идёт, одна ещё не пускалась. */
const building = [arch, plan, accepted("model"), card("ui", { phase: "review" }), fresh("api", { after: ["model"] })];

const run = (cards: ControlCard[], over: Partial<ControlInput> = {}) =>
  control({ version, current: "build", cards, kind: "return", target: "build", note: "Поправить", ...over });
const actions = (cards: ControlCard[], over: Partial<ControlInput> = {}) => {
  const out = run(cards, over);
  if (!out.ok) throw new Error(out.code);
  return out.actions;
};
const NOTE = "Замечание владельца: Поправить";

describe("замечание в поле what", () => {
  it("дописывается строкой к тому, что сделать; прежние замечания остаются, то же дважды не пишется", () => {
    expect([noted(null, "Поправить"), noted("Сделать", "Поправить")]).toStrictEqual([NOTE, `Сделать\n\n${NOTE}`]);
    const before = "Сделать\n\nЗамечание владельца: старое";
    expect(noted(before, "Поправить")).toBe(`${before}\n\n${NOTE}`);
    expect(noted(noted(before, "Поправить"), "Поправить")).toBe(`${before}\n\n${NOTE}`);
  });
});

describe("отказы", () => {
  it.each([["нет такой стадии", { target: "deploy" }, "stage_not_found"], ["стадия впереди идущей", { target: "accept" }, "stage_ahead"]])(
    "%s", (_name, over, code) => expect(run(building, over)).toStrictEqual({ ok: false, code }),
  );

  it("повтор без замечания стадии, где всё принято, — нечего повторять", () => {
    const done = [arch, plan, accepted("model")];
    expect(run(done, { kind: "repeat", note: null })).toStrictEqual({ ok: false, code: "run_state_conflict" });
    expect(run(done, { kind: "repeat", note: null, target: "arch" })).toStrictEqual({ ok: false, code: "run_state_conflict" });
  });
});

describe("есть непринятые", () => {
  it("возврат с исполнения на архитектуру: непринятые исполнения отменены, принятые целы, у архитектора карточка круга 2", () => {
    expect(actions(building, { target: "arch" })).toStrictEqual([
      { kind: "cancel", task_id: "ui" }, { kind: "cancel", task_id: "api" },
      { kind: "renew", of: "arch", round: 2, what: NOTE },
    ]);
  });

  it("повтор исполнения — заново идут только непринятые; ни разу не пущенная остаётся как есть", () => {
    expect(actions(building, { kind: "repeat", note: null })).toStrictEqual([
      { kind: "cancel", task_id: "ui" }, { kind: "renew", of: "ui", round: 2, what: "Сделать" },
    ]);
  });

  it("возврат на исполнение: переделываются непринятые, не пущенной замечание дописывается", () => {
    expect(actions(building)).toStrictEqual([
      { kind: "cancel", task_id: "ui" }, { kind: "renew", of: "ui", round: 2, what: `Сделать\n\n${NOTE}` },
      { kind: "note", task_id: "api", what: `Сделать\n\n${NOTE}` },
    ]);
  });

  it("проверяющая работа и конфликт непринятой карточки отменяются вместе с ней и заново не заводятся", () => {
    const review = card("v", { kind: "verify", plan_key: null, subject_task_id: "ui", what: null });
    const conflict = card("c", { kind: "conflict", plan_key: null, subject_task_id: "ui", what: null });
    expect(actions([...building, review, conflict], { kind: "repeat", note: null })).toStrictEqual([
      { kind: "cancel", task_id: "ui" }, { kind: "cancel", task_id: "v" }, { kind: "cancel", task_id: "c" },
      { kind: "renew", of: "ui", round: 2, what: "Сделать" },
    ]);
  });

  it("не пущенная, но зависящая от отменяемой, заводится заново: прежняя связь держала бы её вечно", () => {
    const cards = [arch, plan, card("model"), fresh("api", { after: ["model"] })];
    expect(actions(cards, { kind: "repeat", note: null })).toStrictEqual([
      { kind: "cancel", task_id: "model" }, { kind: "cancel", task_id: "api" },
      { kind: "renew", of: "model", round: 2, what: "Сделать" }, { kind: "renew", of: "api", round: 2, what: "Сделать" },
    ]);
  });

  it("круг считается и по отменённым: второй повтор заводит третий", () => {
    const cards = [arch, plan, card("ui", { phase: "cancelled" }), card("ui2", { plan_key: "ui", round: 2 })];
    expect(actions(cards, { kind: "repeat", note: null })).toStrictEqual([
      { kind: "cancel", task_id: "ui2" }, { kind: "renew", of: "ui2", round: 3, what: "Сделать" },
    ]);
  });
});

describe("всё принято", () => {
  const done = [arch, plan, accepted("model", { commands: ["go test ./...", "go vet ./..."] }), accepted("ui", { commands: ["npm test", "go test ./..."] })];
  const summary = fresh("sum", { stage_key: "accept", kind: "summary", plan_key: null, what: null, commands: null, attempt: null });

  it("возврат на стадию карточек плана — одна карточка «Доработка» с замечанием и командами всех карточек без повторов", () => {
    expect(actions([...done, summary], { current: "accept" })).toStrictEqual([
      { kind: "cancel", task_id: "sum" },
      { kind: "extra", stage_key: "build", plan_key: "note:1", round: 1, what: NOTE, commands: ["go test ./...", "go vet ./...", "npm test"] },
    ]);
  });

  it("три замечания подряд: непринятой доработке новое дописывается новым кругом, после принятой заводится следующая", () => {
    const [first] = actions(done, { note: "раз" });
    expect(first).toMatchObject({ kind: "extra", plan_key: "note:1", round: 1, what: "Замечание владельца: раз" });
    const running = card("fix1", { plan_key: "note:1", what: "Замечание владельца: раз" });
    const both = "Замечание владельца: раз\n\nЗамечание владельца: два";
    expect(actions([...done, running], { note: "два" })).toStrictEqual([
      { kind: "cancel", task_id: "fix1" }, { kind: "renew", of: "fix1", round: 2, what: both },
    ]);
    const merged = [card("fix1", { plan_key: "note:1", phase: "cancelled" }), accepted("fix1b", { plan_key: "note:1", round: 2, what: both, commands: ["go test ./..."] })];
    expect(actions([...done, ...merged], { note: "три" })).toStrictEqual([
      { kind: "extra", stage_key: "build", plan_key: "note:2", round: 1, what: "Замечание владельца: три", commands: ["go test ./...", "go vet ./...", "npm test"] },
    ]);
  });

  it("повтор с замечанием — как возврат", () => {
    expect(actions(done, { kind: "repeat" })).toStrictEqual(actions(done));
  });

  it("стадия из одной карточки — новый круг этой карточки", () => {
    expect(actions(done, { target: "plan" })).toStrictEqual([{ kind: "renew", of: "plan", round: 2, what: NOTE }]);
  });
});

describe("повторное применение", () => {
  it.each([
    ["возврат на архитектуру", { target: "arch" }, [plan, accepted("model"), accepted("arch", { stage_key: "arch", plan_key: null }), fresh("arch2", { stage_key: "arch", plan_key: null, round: 2, what: NOTE, commands: null })]],
    ["повтор исполнения", { kind: "repeat" as const, note: null }, [arch, plan, accepted("model"), card("ui", { phase: "cancelled" }), fresh("ui2", { plan_key: "ui", round: 2 })]],
    ["доработка", {}, [arch, plan, accepted("model"), fresh("fix", { plan_key: "note:1", what: NOTE })]],
  ])("%s уже применён — действий 0", (_name, over, cards) => expect(actions(cards, over)).toStrictEqual([]));
});

const asked = (wait_reason: ControlCard["wait_reason"], over: Partial<ControlCard> = {}) =>
  card("stuck", { asked_round: 1, wait_reason, phase: "review", ...over });
/** Живая либо сорвавшаяся работа автора: задача ещё не сдана. */
const working = (wait_reason: ControlCard["wait_reason"]) => asked(wait_reason, { phase: "work" });
const unmark = { kind: "unmark", task_id: "stuck" };
const written = { kind: "note", task_id: "stuck", what: `Сделать\n\n${NOTE}` };
const forgive = { kind: "forgive", task_id: "stuck" };
const round = { kind: "round", task_id: "stuck" };
const back = { kind: "send_back", task_id: "stuck" };

describe("помеченные «ждут вас»", () => {
  it("повтор стадии действует только на них — как ответ по каждой; остальные не трогаются", () => {
    expect(actions([...building, asked("returns_exceeded")], { kind: "repeat", note: null })).toStrictEqual([unmark, round]);
    expect(actions([...building, working("thread_failed")], { kind: "repeat", note: null })).toStrictEqual([unmark, { kind: "relaunch", task_id: "stuck" }]);
  });
});

describe("ответ по карточке без замечания: повторяется шаг, на котором встали, без автора", () => {
  const answered = (one: ControlCard) => answer(one, null);

  it.each(["returns_exceeded", "conflict_unresolved", "check_cancelled", "command_unavailable"] as const)("%s — новый круг проверки", (reason) => {
    expect(answered(asked(reason))).toStrictEqual({ ok: true, actions: [unmark, round] });
  });

  it("merge_filter после проверок — только слияние ещё раз; на фиксации — новый круг", () => {
    expect(answered(asked("merge_filter", { merge: { round: 1, outcome: "filter" } }))).toStrictEqual({ ok: true, actions: [unmark, { kind: "remerge", task_id: "stuck" }] });
    expect(answered(asked("merge_filter"))).toStrictEqual({ ok: true, actions: [unmark, round] });
  });

  it("повтор после blocked возвращает сданную работу, сохраняя счёт возвратов", () => {
    expect(answered(asked("report_blocked"))).toStrictEqual({ ok: true, actions: [unmark, { ...back, keepReturns: true }] });
  });

  it("thread_failed — новый пуск той же работы", () => {
    expect(answered(working("thread_failed"))).toStrictEqual({ ok: true, actions: [unmark, { kind: "relaunch", task_id: "stuck" }] });
  });

  it.each(["silent", "permission_pending"] as const)("%s — пометка снята, попытка жива, отсчёт молчания с начала", (reason) => {
    expect(answered(working(reason))).toStrictEqual({ ok: true, actions: [unmark, { kind: "listen", task_id: "stuck" }] });
  });

  it("вопрос про проверяющую работу — действие над ней, а не над автором", () => {
    expect(answered(asked("thread_failed", { wait_params: { task: "v" } }))).toStrictEqual({ ok: true, actions: [unmark, { kind: "relaunch", task_id: "v" }] });
    expect(answered(asked("silent", { wait_params: { task: "v" } }))).toStrictEqual({ ok: true, actions: [unmark, { kind: "listen", task_id: "v" }] });
  });

  it("вопрос о заявке (причины на карточке нет) по карточке не отвечается; повтор стадии возвращает её автору", () => {
    expect(answered(asked(null))).toStrictEqual({ ok: false, code: "card_not_waiting" });
    expect(actions([...building, asked(null)], { kind: "repeat", note: null })).toStrictEqual([unmark, back]);
  });

  it("step_refused — только пометка: шаг пробуется снова тем же кругом", () => {
    expect(answered(asked("step_refused"))).toStrictEqual({ ok: true, actions: [unmark] });
    expect(answered(asked("step_refused", { wait_params: { code: "x", task: "v" } }))).toStrictEqual({ ok: true, actions: [unmark] });
  });
});

describe("ответ на вопрос о самом шаге: повторяется он же, без нового круга", () => {
  it.each(["step_refused", "reconcile_question", "limit_cards"])("%s — только снять пометку", (reason) => {
    expect(answer(asked(reason), null)).toStrictEqual({ ok: true, actions: [unmark] });
  });
});

describe("ответ по карточке с замечанием: карточка идёт автору", () => {
  const answered = (one: ControlCard) => answer(one, "Поправить");

  it.each(["returns_exceeded", "conflict_unresolved", "merge_filter", "check_cancelled", "command_unavailable"] as const)("%s — возврат автору", (reason) => {
    expect(answered(asked(reason))).toStrictEqual({ ok: true, actions: [written, unmark, back] });
  });

  it("автор сорвался — новый круг и новый пуск с дописанным заданием", () => {
    expect(answered(working("thread_failed"))).toStrictEqual({ ok: true, actions: [written, unmark, forgive, round, { kind: "relaunch", task_id: "stuck" }] });
  });

  it.each(["silent", "permission_pending"] as const)("автор жив (%s) — замечание уходит ему в тред: второго треда на карточку не бывает", (reason) => {
    expect(answered(working(reason))).toStrictEqual({ ok: true, actions: [
      written, unmark, forgive, { kind: "tell", task_id: "stuck", text: NOTE },
    ] });
  });

  it("вопрос про проверяющую работу — она отменяется, карточка идёт автору", () => {
    expect(answered(asked("silent", { wait_params: { task: "v" } }))).toStrictEqual({ ok: true, actions: [written, unmark, { kind: "cancel", task_id: "v" }, back] });
  });
});

describe("ответ по карточке: отказы", () => {
  it.each([
    ["нет такой", undefined, "card_not_found"],
    ["не спрошена", card("free"), "card_not_waiting"],
    ["спрошена в прошлом круге", card("old", { asked_round: 1, round: 2 }), "card_not_waiting"],
    ["уже принята", accepted("done", { asked_round: 1 }), "card_not_waiting"],
    ["отменена", card("gone", { asked_round: 1, phase: "cancelled" }), "card_not_waiting"],
  ] as const)("%s — %s", (_name, one, code) => expect(answer(one, null)).toStrictEqual({ ok: false, code }));
});

describe("замечания не растут без предела", () => {
  it("старые опускаются с пометкой, задание и последнее замечание целы", () => {
    const base = "Сделать список";
    let what: string = base;
    for (let no = 1; no <= 8; no += 1) what = noted(what, `${no}-${"я".repeat(3990)}`);
    expect(what.length).toBeLessThanOrEqual(9_000);
    expect(what.startsWith(`${base}\n\nБолее ранние замечания опущены.\n\nЗамечание владельца: `)).toBe(true);
    expect(what.endsWith(`8-${"я".repeat(3990)}`)).toBe(true);
    expect(noted(what, `8-${"я".repeat(3990)}`)).toBe(what);
  });
});


const built = newProjectPipeline(() => ({ provider_id: "claude-code", model_id: "claude-sonnet-5-6" })).definition;
const keys = ["compare", "trial", "briefing", "opinion", "decision"];
const studyVersion = { ...built, pipeline_id: "study", version: 1, stages: built.stages.slice(3).map((stage, index) => ({ ...stage, key: keys[index]! })) };
const studyCard = (task_id: string, phase = "accepted", round = 1): ControlCard => ({
  task_id, phase, round, stage_key: task_id, kind: task_id === "decision" ? "summary" : "work",
  plan_key: null, what: null, commands: null, subject_task_id: null, attempt: "finished", after: [], asked_round: null, wait_reason: null, wait_params: null, merge: null,
});
const input = { version: studyVersion, current: "decision", kind: "return", note: "Сверить ещё раз" } as const;

it("возврат к сравнению выводит старые результаты последующих стадий из работы", () => {
  const cards = keys.map((key) => studyCard(key, key === "decision" ? "ready" : "accepted"));
  expect(control({ ...input, cards, target: "compare" })).toEqual({ ok: true, actions: [
    { kind: "cancel", task_id: "decision" },
    { kind: "archive", task_id: "trial" },
    { kind: "archive", task_id: "briefing" },
    { kind: "archive", task_id: "opinion" },
    { kind: "renew", of: "compare", round: 2, what: "Замечание владельца: Сверить ещё раз" },
  ] });
});

it("после отказа первого оппонента возврат пускает второй круг", () => {
  const cards = [studyCard("opinion", "cancelled"), studyCard("decision", "ready")];
  expect(control({ ...input, cards, target: "opinion" })).toEqual({ ok: true, actions: [
    { kind: "cancel", task_id: "decision" },
    { kind: "renew", of: "opinion", round: 2, what: "Замечание владельца: Сверить ещё раз" },
  ] });
});
