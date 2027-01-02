import { introductionPlanRoom } from "./plans.ts";
import { existingProjectPipeline } from "./builtin-existing-project.ts";
import { describe, expect, it } from "vitest";
import { advance, type CardFacts, type StepAction, type StepInput } from "./advance.ts";
import { standingRuns } from "./commands.ts";
import type { PlanCard, PlanParse } from "./plan-file.ts";
import type { PipelineVersion, VerifyStep, WorkStage } from "./types.ts";
import { newProjectPipeline } from "./builtin-new-project.ts";

const sonnet = { provider_id: "claude-code", model_id: "sonnet" };
const opus = { provider_id: "claude-code", model_id: "opus" };
const commands: VerifyStep = { kind: "commands" };
const review: VerifyStep = { kind: "agent", role: "reviewer", model: opus };
const test: VerifyStep = { kind: "agent", role: "tester", model: opus };

const stage = (key: string, kind: WorkStage["kind"], verify: VerifyStep[], over: Partial<WorkStage> = {}): WorkStage => ({
  key, title: key, kind, roles: [{ role: `role-${key}`, model: sonnet }], permissionMode: "full", parallel: 5,
  verify, waitOwner: false, returns: 2, cardMinutes: 60, ...over,
});

// Ревью hot2, находка 1: отчёт «не выполнено», пришедший после сдачи, когда проверка уже идёт.
describe("поздний отказ автора при идущей проверке", () => {
  const late = (over: Partial<CardFacts> = {}) => submitted("model", { gave_up: "Нет доступа к сети", runs: { 0: "pass" }, ...over });
  const open = (over: Partial<CardFacts> = {}) => verdict(1, null, over);

  it("идущая проверяющая снимается раньше возврата", () => {
    expect(advance(input([...done, late(), open()]))).toEqual([{ kind: "withdraw", task_id: "model", works: ["v1"] }]);
  });

  it("пока остановка снятой не подтверждена — ни возврата, ни новой проверяющей", () => {
    expect(advance(input([...done, late(), open({ phase: "cancelled", stop: "pending" })]))).toEqual([]);
  });

  it("остановка подтверждена — возврат со словами автора", () => {
    expect(advance(input([...done, late(), open({ phase: "cancelled" })]))).toEqual([{ kind: "return", task_id: "model", reason: "report", words: "Нет доступа к сети" }]);
  });

  it("идущие команды прежнего круга дожидаются", () => {
    expect(advance(input([...done, late({ runs: { 0: "running" } })]))).toEqual([]);
  });

  it("вердикт вынесен, работа ещё не принята — она принимается, а не снимается, и возврат ждёт", () => {
    expect(advance(input([...done, late(), verdict(1, "fail")]))).toEqual([{ kind: "accept", task_id: "v1" }]);
  });

  it("проверяющая прежнего круга, оставшаяся открытой, снимается — иначе приёмку держит подзадача", () => {
    const stale = verdict(1, null, { task_id: "old" });
    expect(advance(input([...done, submitted("model", { round: 2, runs: { 0: "pass" } }), stale]))).toEqual([{ kind: "withdraw", task_id: "model", works: ["old"] }]);
  });
});

// Ревью hot2, находка 4: замена не пускается, пока прежний тред той же работы не остановлен.
describe("замена ждёт остановки прежнего треда", () => {
  const replaced = (stop: CardFacts["stop"]) => [...done, submitted("model", { runs: { 0: "pass" } }), verdict(1, null, { attempt: "queued", dispatched: false, assigned: true, stop })];

  it("остановка не подтверждена — пуска нет", () => {
    expect(advance(input(replaced("pending")))).toEqual([]);
  });

  it("повторы остановки кончились — она ставится снова, пуска всё нет", () => {
    expect(advance(input(replaced("failed")))).toEqual([{ kind: "restop", task_id: "v1" }]);
  });

  it("подтверждена — пуск", () => {
    expect(kinds(advance(input(replaced(undefined))))).toEqual(["launch"]);
  });
});

const version: PipelineVersion = {
  pipeline_id: "dev", version: 1, limits: { cards: 40, runHours: 12 },
  stages: [
    stage("req", "agent", [review]),
    stage("arch", "agent", [review]),
    stage("plan", "plan", [review]),
    stage("build", "fanout", [commands, review, test, commands]),
    { key: "accept", title: "accept", kind: "owner" },
  ],
};

const planned = (key: string, after: string[] = []): PlanCard =>
  ({ key, title: key, what: "Сделать", role: null, label: null, after, commands: ["go test ./..."] });
const todo = [planned("model"), planned("ui"), planned("api", ["model"]), planned("e2e", ["api", "ui"]), planned("docs", ["e2e"])];

const card = (task_id: string, over: Partial<CardFacts> = {}): CardFacts => ({
  task_id, campaign_id: "run-1", stage_key: "build", kind: "work", plan_key: task_id, role: null, label: null, what: null, commands: null,
  subject_task_id: null, step: null, round: 1, merge: null,
  phase: "ready", attempt: null, dispatched: false, assigned: false, after: [], runs: {}, turnActive: false,
  no: null, returns: 0, return_cause: null, asked_round: null, reminded_round: null, relaunched_round: null, head_branch: null, head_commit: null,
  plan: null, plan_round: null, verdict: null, verdict_text: null, verdict_at: null, wait_reason: null, wait_params: null, wait_since: null, ...over,
});
/** Карточки трёх первых стадий, уже принятые. */
const done = ["req", "arch", "plan"].map((key) => card(key, { stage_key: key, plan_key: null, phase: "accepted", attempt: "finished" }));
/** Сданная автором карточка исполнения: ядро держит попытку `running` до приёмки или возврата. */
const submitted = (task_id: string, over: Partial<CardFacts> = {}) =>
  card(task_id, { phase: "review", attempt: "running", dispatched: true, assigned: true, ...over });
const verdict = (step: number, value: "pass" | "fail" | null, over: Partial<CardFacts> = {}) =>
  card(`v${step}`, { kind: "verify", plan_key: null, subject_task_id: "model", step, verdict: value, phase: "work", attempt: "running", dispatched: true, assigned: true, ...over });

const input = (cards: CardFacts[], over: Partial<StepInput> = {}, plan: PlanParse = { ok: true, cards: [planned("model")] }): StepInput => ({
  run: { campaign_id: "run-1", pipeline_id: "dev", version: 1, branch: "imperium/run-1", state: "running", finish_started: 0, stage_key: null, limits: version.limits, started_at: 0, ended_at: null, result: null, result_head: null, main_thread: null, prompt: null, merging_head: null, deadline_at: 1_000, paused_at: null, confirmed_stage_key: null, seq: 0, rev: 1, author: null,
    wait_reason: null, wait_params: null, wait_since: null },
  version, cards, plans: { plan }, caps: { authors: 5, reviewers: 5 }, now: 1, ...over,
});
const running = (cards: CardFacts[], run: Partial<StepInput["run"]>, over: Partial<StepInput> = {}, plan?: PlanParse): StepInput => {
  const base = input(cards, over, plan);
  return { ...base, run: { ...base.run, ...run } };
};
const state = (value: StepInput["run"]["state"], cards: CardFacts[]) => running(cards, { state: value });
const kinds = (actions: readonly StepAction[]) => actions.map((action) => action.kind);

it("сверяет сданный код после команд и до занятия места ревьюера", () => {
  const steps = (runs: CardFacts["runs"], schemeChecked?: true) => advance(input([...done,
    submitted("model", { runs, schemeChecked }),
  ], { checkArchitecture: true }));
  expect(steps({})).toEqual([{ kind: "run_commands", task_id: "model", step: 0, round: 1 }]);
  expect(steps({ 0: "pass" })).toEqual([{ kind: "check_scheme", task_id: "model", round: 1 }]);
  expect(steps({ 0: "pass" }, true)).toEqual([{ kind: "verify", subject_task_id: "model", stage_key: "build",
    step: 1, role: { role: "reviewer", model: { provider_id: "claude-code", model_id: "opus" } }, round: 1 }]);
});

it("три исследования идут сразу, разведчик после местного, сводка после четырёх", () => {
  const definition = newProjectPipeline(() => sonnet).definition;
  const version = { ...definition, pipeline_id: "research-copy", version: 1,
    stages: definition.stages.map((one, index) => ({ ...one, key: `custom-${index}` })) };
  const plan: PlanParse = { ok: true, cards: [
    { ...planned("product"), role: "imperium-product" },
    { ...planned("code"), role: "imperium-code" },
    { ...planned("tech"), role: "imperium-tech" },
    { ...planned("web", ["code"]), role: "imperium-scout" },
  ] };
  const before = ["custom-0", "custom-1"].map((stage_key) => card(stage_key, { stage_key, plan_key: null, phase: "accepted" }));
  const step = (phase: Readonly<Record<string, CardFacts["phase"]>>) => advance(running([...before,
    ...plan.cards.map((one) => card(one.key, { stage_key: "custom-2", role: one.role, after: one.after,
      phase: phase[one.key] ?? "ready" })),
  ], { confirmed_stage_key: "custom-0" }, { version, plans: { "custom-1": plan }, caps: { authors: 3, reviewers: 0 } }));
  const starts = (phase: Readonly<Record<string, CardFacts["phase"]>>) =>
    step(phase).flatMap((one) => one.kind === "launch" ? [one.task_id] : []);
  const summary = (phase: Readonly<Record<string, CardFacts["phase"]>>) =>
    step(phase).flatMap((one) => one.kind === "create" ? [one.stage_key] : []);
  expect(starts({})).toEqual(["product", "code", "tech"]);
  expect(starts({ code: "accepted" })).toEqual(["product", "tech", "web"]);
  expect(summary({ product: "accepted", code: "accepted", tech: "accepted" })).toEqual([]);
  expect(summary({ product: "accepted", code: "accepted", tech: "accepted", web: "accepted" })).toEqual(["custom-3"]);
});

describe("спор перед выбором", () => {
  const built = newProjectPipeline(() => sonnet).definition;
  const version = { ...built, pipeline_id: "study", version: 1, stages: [
    { ...built.stages[6]!, key: "comment" }, { ...built.stages[7]!, key: "decision" },
  ] };
  const comment = (over: Partial<CardFacts>) => card("opinion", { stage_key: "comment", plan_key: null, ...over });
  const actions = (over: Partial<CardFacts>) => advance(input([comment(over)], { version }));
  it("текстовый отчёт завершает стадию без проверяющей и без слияния", () => {
    const facts = { phase: "work", attempt: "running", reported: true } as const;
    expect(actions(facts)).toEqual([{ kind: "accept", task_id: "opinion" }]);
  });
  it("запрос разрешения не задерживает выбор, пока ход ждёт ответа", () => {
    expect(actions({ phase: "work", attempt: "awaiting_input", turnActive: true, asked_round: 1, wait_reason: "permission_pending" }))
      .toEqual([{ kind: "skip_opponent", task_id: "opinion" }]);
  });

  it("завершённый ход без текста снимается и не повторяется сам", () => {
    expect(actions({ phase: "work", attempt: "running", threadKnown: true }))
      .toEqual([{ kind: "skip_opponent", task_id: "opinion" }]);
  });

  it("после устаревшей пробы заводится новая, выбор ждёт", () => {
    const stages = [{ ...built.stages[4]!, key: "sample" }, version.stages[1]!];
    const archived = card("old", { stage_key: "sample", phase: "archived", plan_key: null });
    expect(advance(input([archived], { version: { ...version, stages } }))).toEqual([
      { kind: "create", card_kind: "work", stage_key: "sample", subject_task_id: null, plan: null, role: null, round: 2 },
    ]);
  });

  it("после двух закрытых раундов новая карточка спора не пускается", () => {
    const first = comment({ phase: "archived", round: 1 });
    const second = { ...comment({ phase: "archived", round: 2 }), task_id: "old-second" };
    const next = { ...comment({ phase: "ready", round: 3 }), task_id: "extra" };
    expect(advance(input([first, second, next], { version }))).toEqual([{ kind: "skip_opponent", task_id: "extra" }]);
  });

  it("после штатного отказа работа снимается и не мешает выбору", () => {
    expect(actions({ phase: "work", attempt: "failed_infra", asked_round: 1, wait_reason: "thread_failed" }))
      .toEqual([{ kind: "skip_opponent", task_id: "opinion" }]);
    expect(actions({ phase: "cancelled", attempt: "failed_infra" })).toEqual([
      { kind: "create", card_kind: "summary", stage_key: "decision", subject_task_id: null, plan: null, role: null, round: 1 },
    ]);
  });
});

/** Подставной сервер: исполняет действия шага над карточками и двигает идущие работы. */
function simulate(plan: PlanParse, failing: ReadonlySet<string> = new Set()) {
  const cards: CardFacts[] = [];
  const log: StepAction[] = [];
  const visible: string[] = [];
  const verifications: string[] = [];
  let finished = false;
  let state: StepInput["run"]["state"] = "running";
  const change = (id: string, over: (card: CardFacts) => Partial<CardFacts>) => {
    const at = cards.findIndex((one) => one.task_id === id);
    cards[at] = { ...cards[at]!, ...over(cards[at]!) };
  };
  type On<K extends StepAction["kind"]> = (action: Extract<StepAction, { kind: K }>) => void;
  const server: { [K in StepAction["kind"]]: On<K> } = {
    create: (action) => {
      const id = action.plan?.key ?? `${action.card_kind}:${action.stage_key}`;
      visible.push(id);
      cards.push(card(id, { kind: action.card_kind, stage_key: action.stage_key, plan_key: action.plan?.key ?? null, round: action.round }));
    },
    verify: (action) => {
      const id = `${action.subject_task_id}:${action.role.role}:${action.round}`;
      verifications.push(id);
      cards.push(card(id, { kind: "verify", stage_key: action.stage_key, plan_key: null, subject_task_id: action.subject_task_id, step: action.step, round: action.round }));
    },
    link: (action) => change(action.task_id, (one) => ({ after: [...one.after, action.after_task_id] })),
    assign: (action) => change(action.task_id, () => ({ assigned: true })),
    // `attempt.start`: задача в работе, попытка отправляется; `running` она станет по первой команде исполнителя.
    launch: (action) => change(action.task_id, () => ({ attempt: "dispatching", dispatched: true, phase: "work", turnActive: true })),
    run_commands: (action) => change(action.task_id, (one) => ({ runs: { ...one.runs, [action.step]: "running" } })),
    check_scheme: (action) => change(action.task_id, () => ({ schemeChecked: true })),
    run_quality: (action) => change(action.task_id, (one) => ({ runs: { ...one.runs, [action.step]: "running" } })),
    merge: (action) => change(action.task_id, () => ({ merge: { round: action.round, outcome: "merged", files: [] } })),
    // `acceptance.record` закрывает попытку (`attempt-progress.ts`).
    accept: (action) => change(action.task_id, () => ({ phase: "accepted", attempt: "finished" })),
    skip_opponent: (action) => change(action.task_id, () => ({ phase: "cancelled" })),
    skip_review_merge: (action) => change(action.task_id, () => ({ phase: "cancelled" })),
    // Как исполнитель: вопрос карточки пишется на неё, вопрос о заявке переводит заявку в ожидание.
    ask_owner: (action) => {
      if (action.task_id === null) return void (state = "waiting_owner");
      const wait = action.reason === "summary" ? {} : { wait_reason: "returns_exceeded" as const, wait_params: {}, wait_since: 1 };
      change(action.task_id, (one) => ({ asked_round: one.round, ...wait }));
    },
    finish_started: () => { state = "paused"; },
    finish: () => { finished = true; },
    record_introduction: () => { throw new Error("Стадия знакомства в обычном конвейере"); },
    withdraw: (action) => action.works.forEach((id) => change(id, () => ({ phase: "cancelled" }))),
    restop: () => undefined,
    return: (action) => change(action.task_id, (one) => ({
      round: one.round + 1, returns: one.returns + 1, phase: "work", attempt: "queued", dispatched: false, runs: {},
    })),
  };
  const apply = (action: StepAction) => (server[action.kind] as (value: StepAction) => void)(action);
  /** Мир: авторы сдают (`review`, попытка остаётся `running`), проверяющие выносят `pass`, команды проходят, итог принят. */
  const tick = () => {
    cards.forEach((one) => change(one.task_id, () => ({
      ...(one.attempt === "dispatching" ? { attempt: "running" as const, turnActive: false, ...(one.kind === "verify" ? { verdict: "pass" as const } : { phase: "review" as const }) } : {}),
      runs: Object.fromEntries(Object.entries(one.runs).map(([step, value]) => [step, value === "running" ? (failing.has(one.task_id) ? "fail" : "pass") : value])),
      ...(one.kind === "summary" && one.asked_round !== null ? { phase: "accepted" as const } : {}),
    })));
  };
  const step = () => advance(running(cards, { state }, {}, plan));
  const go = () => {
    for (let turn = 0; turn < 200 && !finished && state === "running"; turn += 1) {
      for (let actions = step(); actions.length > 0 && !finished; actions = step()) {
        log.push(...actions);
        actions.forEach(apply);
      }
      tick();
    }
  };
  go();
  /** `pipeline.run.repeat` с карточкой: новый круг, счётчик заново, ждавшая заявка снова идёт (стык 13). */
  const answer = (id: string) => {
    change(id, (one) => ({ round: one.round + 1, returns: 0, phase: "work", attempt: "queued", dispatched: false, runs: {}, wait_reason: null, wait_params: null, wait_since: null }));
    state = "running";
    go();
  };
  return { cards, log, visible, verifications, get finished() { return finished; }, state: () => state, answer };
}

describe("шаг конвейера: весь прогон", () => {
  const run = simulate({ ok: true, cards: todo });

  it("todo из пяти задач даёт девять видимых карточек по порядку стадий", () => {
    expect(run.visible).toEqual(["work:req", "work:arch", "work:plan", "model", "ui", "api", "e2e", "docs", "summary:accept"]);
  });

  it("проводит тринадцать проверяющих работ: ревью стадий, затем ревью и тестировщик каждой задачи", () => {
    expect(run.verifications).toEqual([
      "work:req:reviewer:1", "work:arch:reviewer:1", "work:plan:reviewer:1",
      "model:reviewer:1", "ui:reviewer:1", "model:tester:1", "ui:tester:1",
      "api:reviewer:1", "api:tester:1", "e2e:reviewer:1", "e2e:tester:1", "docs:reviewer:1", "docs:tester:1",
    ]);
    expect(run.finished).toBe(true);
  });

  it("ни одно действие не повторяется: шаг по исполненному состоянию его не выдаёт снова", () => {
    const seen = run.log.map((action) => JSON.stringify(action));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("у каждой карточки плана команды запускаются дважды, вливается она один раз, спрашивают владельца только об итоге", () => {
    const of = (kind: StepAction["kind"]) => run.log.filter((action) => action.kind === kind);
    expect(of("run_commands")).toHaveLength(10);
    expect(of("merge")).toHaveLength(8);
    expect(of("ask_owner")).toEqual([{ kind: "ask_owner", task_id: "summary:accept", reason: "summary" }]);
  });

  it("связывает карточки плана по зависимостям", () => {
    expect(run.cards.find((one) => one.task_id === "e2e")!.after).toEqual(["api", "ui"]);
  });
});

describe("шаг конвейера: пуски", () => {
  const five = ["a", "b", "c", "d", "e"];
  const plan: PlanParse = { ok: true, cards: five.map((key) => planned(key)) };
  const ready = () => [...done, ...five.map((key) => card(key))];
  const launched = (actions: readonly StepAction[]) => actions.flatMap((action) => (action.kind === "launch" ? [action.task_id] : []));

  it("при пределе два пускает не больше двух и назначает только пускаемых", () => {
    const actions = advance(input(ready(), { caps: { authors: 2, reviewers: 1 } }, plan));
    expect(launched(actions)).toEqual(["a", "b"]);
    expect(actions.filter((action) => action.kind === "assign")).toHaveLength(2);
  });

  it("идущая попытка занимает место", () => {
    const cards = [...done, card("a", { phase: "work", attempt: "running", dispatched: true, assigned: true, turnActive: true }), ...five.slice(1).map((key) => card(key))];
    expect(launched(advance(input(cards, { caps: { authors: 2, reviewers: 1 } }, plan)))).toEqual(["b"]);
  });

  it("попытку возврата пускает без нового назначения", () => {
    const actions = advance(input([...done, card("model", { phase: "work", attempt: "queued", assigned: true, round: 2 })], { caps: { authors: 1, reviewers: 1 } }));
    expect(actions).toEqual([{ kind: "launch", task_id: "model" }]);
  });

  it("сданная карточка, ждущая проверки, место автора не занимает", () => {
    const cards = [...done, submitted("a", { runs: { 0: "running" }, turnActive: true }), card("b")];
    expect(launched(advance(input(cards, { caps: { authors: 1, reviewers: 1 } }, plan)))).toEqual(["b"]);
  });

  it("отменённая карточка с живым тредом место занимает", () => {
    const cards = [...done, card("x", { phase: "cancelled", attempt: "running", dispatched: true }), card("a")];
    expect(launched(advance(input(cards, { caps: { authors: 1, reviewers: 1 } }, plan)))).toEqual([]);
  });

  it("назначает роль, названную планом, а не первую роль стадии", () => {
    const two: PipelineVersion = { ...version, stages: [stage("req", "agent", [], { roles: [{ role: "developer", model: sonnet }, { role: "tester", model: opus }] })] };
    const actions = advance(input([card("req", { stage_key: "req", plan_key: null, role: "tester" })], { version: two }));
    expect(actions).toEqual([{ kind: "assign", task_id: "req", role: { role: "tester", model: opus } }, { kind: "launch", task_id: "req" }]);
  });

  it.each(["running", "awaiting_input", "unknown", "failed_agent", "stopped"] as const)("попытку в состоянии %s не пускает повторно", (attempt) => {
    expect(advance(input([...done, card("model", { phase: "work", attempt, dispatched: true, assigned: true })]))).toEqual([]);
  });

  it("зависимую не назначает и не пускает, пока связь не записана, даже если предшественница принята", () => {
    const chain: PlanParse = { ok: true, cards: [planned("a"), planned("b", ["a"])] };
    const accepted = card("a", { phase: "accepted", attempt: "finished" });
    expect(advance(input([...done, accepted, card("b")], {}, chain))).toEqual([{ kind: "link", task_id: "b", after_task_id: "a" }]);
    expect(kinds(advance(input([...done, accepted, card("b", { after: ["a"] })], {}, chain)))).toEqual(["assign", "launch"]);
  });

  it("не пускает карточку, пока предшественница не принята", () => {
    const chain: PlanParse = { ok: true, cards: [planned("a"), planned("b", ["a"])] };
    const actions = advance(input([...done, card("a"), card("b", { after: ["a"] })], {}, chain));
    expect(launched(actions)).toEqual(["a"]);
  });

  it.each(["backlog", "stopped", "done"] as const)("заявка в состоянии %s действий не даёт", (value) => {
    expect(advance(state(value, [...done, card("model")]))).toEqual([]);
  });

  it.each(["paused", "waiting_owner"] as const)("в состоянии %s ведёт только слияние и приёмку: ни пусков, ни команд, ни проверяющих", (value) => {
    const two: PlanParse = { ok: true, cards: [planned("model"), planned("x")] };
    const at = (cards: CardFacts[]) => advance({ ...state(value, [...done, ...cards, card("x")]), plans: { plan: two } });
    expect(at([submitted("model")])).toEqual([]);
    expect(at([submitted("model", { runs: { 0: "pass" } })])).toEqual([]);
    expect(at([submitted("model", { runs: { 0: "fail" } })])).toEqual([]);
    const passed = [verdict(1, "pass", { phase: "accepted" }), verdict(2, "pass", { phase: "accepted" })];
    expect(at([submitted("model", { runs: { 0: "pass", 3: "pass" } }), ...passed])).toEqual([{ kind: "merge", task_id: "model", round: 1 }]);
    expect(at([submitted("model", { runs: { 0: "pass", 3: "pass" }, merge: { round: 1, outcome: "merged", files: [] } }), ...passed]))
      .toEqual([{ kind: "accept", task_id: "model" }]);
  });

  it("с наступлением срока заявки спрашивает владельца и новых пусков не даёт", () => {
    expect(advance(input([...done, card("model")], { now: 1_000 }))).toEqual([{ kind: "ask_owner", task_id: null, reason: "run_hours" }]);
    expect(launched(advance(input([...done, card("model")], { now: 999 })))).toEqual(["model"]);
  });

  it("без срока не спрашивает", () => {
    expect(launched(advance(running([...done, card("model")], { deadline_at: null }, { now: 9e12 })))).toEqual(["model"]);
  });

  it("вне running о сроке не спрашивает", () => {
    expect(advance(running([...done, card("model")], { state: "paused" }, { now: 1_000 }))).toEqual([]);
  });

  it("всё принято — заявка кончается и по истечении часов без вопроса", () => {
    const all = [...done, card("model", { phase: "accepted" }), card("summary", { kind: "summary", stage_key: "accept", plan_key: null, phase: "accepted" })];
    expect(advance(input(all, { now: 9e12 }))).toEqual([{ kind: "finish" }]);
  });
});

describe("шаг конвейера: проверка карточки", () => {
  const step = (cards: CardFacts[]) => advance(input([...done, ...cards]));

  it("отказ команд возвращает карточку автору", () => {
    expect(step([submitted("model", { runs: { 0: "fail" } })])).toEqual([{ kind: "return", task_id: "model", reason: "commands", step: 0 }]);
  });

  it("второй возврат ещё идёт без владельца", () => {
    expect(kinds(step([submitted("model", { round: 2, returns: 1, runs: { 0: "fail" } })]))).toEqual(["return"]);
  });

  it("третий возврат — спросить владельца", () => {
    expect(step([submitted("model", { round: 3, returns: 2, runs: { 0: "fail" } })])).toEqual([{ kind: "ask_owner", task_id: "model", reason: "returns", cause: "commands", step: 0 }]);
  });

  it("новый круг после отмены или решения владельца начинает счёт возвратов заново", () => {
    expect(kinds(step([submitted("model", { round: 5, returns: 0, runs: { 0: "fail" } })]))).toEqual(["return"]);
  });

  it("спрошенную в этом круге карточку не трогает", () => {
    expect(step([submitted("model", { round: 3, returns: 2, runs: { 0: "fail" }, asked_round: 3 })])).toEqual([]);
  });

  it("возвращённую владельцем пускает, хотя о прошлом круге его спрашивали", () => {
    expect(step([card("model", { phase: "work", attempt: "queued", assigned: true, round: 4, asked_round: 3 })])).toEqual([{ kind: "launch", task_id: "model" }]);
  });

  it("отказ ревью сначала закрывает проверяющую работу, затем возвращает карточку с ссылкой на неё", () => {
    expect(step([submitted("model", { runs: { 0: "pass" } }), verdict(1, "fail")])).toEqual([{ kind: "accept", task_id: "v1" }]);
    expect(step([submitted("model", { runs: { 0: "pass" } }), verdict(1, "fail", { phase: "accepted" })])).toEqual([
      { kind: "return", task_id: "model", reason: "verdict", step: 1, from_task_id: "v1" },
    ]);
  });

  it("вердикт pass не засчитывается, пока проверяющая работа не принята: ни следующего шага, ни слияния", () => {
    expect(step([submitted("model", { runs: { 0: "pass" } }), verdict(1, "pass")])).toEqual([{ kind: "accept", task_id: "v1" }]);
  });

  it.each(["pass", "fail"] as const)("вердикт %s при ещё идущем ходе проверяющей ждёт его конца", (value) => {
    expect(step([submitted("model", { runs: { 0: "pass" } }), verdict(1, value, { turnActive: true })])).toEqual([]);
  });

  it("после вердикта проверяющую не принимают при её открытом запросе разрешения", () => {
    const subject = submitted("model", { asked_round: 1, wait_reason: "permission_pending", wait_params: { task: "v1" } });
    expect(step([subject, verdict(1, "pass")]).map(({ kind }) => kind)).toEqual(["ask_owner"]);
  });

  it("вердикт прошлого круга не засчитывается", () => {
    expect(step([submitted("model", { round: 2, runs: { 0: "pass" } }), verdict(1, "pass", { phase: "accepted" })])).toEqual([
      { kind: "verify", subject_task_id: "model", stage_key: "build", step: 1, role: { role: "reviewer", model: opus }, round: 2 },
    ]);
  });

  it("после тестировщика запускает команды ещё раз", () => {
    const passed = [verdict(1, "pass", { phase: "accepted" }), verdict(2, "pass", { phase: "accepted" })];
    expect(step([submitted("model", { runs: { 0: "pass" } }), ...passed])).toEqual([{ kind: "run_commands", task_id: "model", step: 3, round: 1 }]);
  });

  it("исход слияния прошлого круга не считается: вливает снова", () => {
    const passed = [verdict(1, "pass", { phase: "accepted", round: 2 }), verdict(2, "pass", { phase: "accepted", round: 2 })];
    const actions = step([submitted("model", { round: 2, runs: { 0: "pass", 3: "pass" }, merge: { round: 1, outcome: "conflict", files: ["a"] } }), ...passed]);
    expect(actions).toEqual([{ kind: "merge", task_id: "model", round: 2 }]);
  });

  it("слияние, отклонённое фильтром git, карточку не принимает, а спрашивает владельца", () => {
    const passed = [verdict(1, "pass", { phase: "accepted" }), verdict(2, "pass", { phase: "accepted" })];
    const filtered = submitted("model", { runs: { 0: "pass", 3: "pass" }, merge: { round: 1, outcome: "filter", files: ["a.bin"] } });
    expect(step([filtered, ...passed])).toEqual([{ kind: "ask_owner", task_id: "model", reason: "merge_filter", files: ["a.bin"] }]);
    expect(step([{ ...filtered, asked_round: 1 }, ...passed])).toEqual([]);
  });

  it("проверяет сданную при идущей попытке, но ждёт конца хода автора", () => {
    expect(kinds(step([submitted("model")]))).toEqual(["run_commands"]);
    expect(step([submitted("model", { turnActive: true })])).toEqual([]);
  });

  it("отменённую проверяющую работу не заводит снова, а спрашивает владельца", () => {
    const cancelled = verdict(1, null, { phase: "cancelled", attempt: null });
    expect(step([submitted("model", { runs: { 0: "pass" } }), cancelled])).toEqual([{ kind: "ask_owner", task_id: "model", reason: "verify_cancelled", step: 1 }]);
    expect(step([submitted("model", { runs: { 0: "pass" }, asked_round: 1 }), cancelled])).toEqual([]);
  });
});

describe("шаг конвейера: замечания владельца (К11)", () => {
  const all = (cards: CardFacts[]) => advance(input([...done, card("model", { phase: "accepted", attempt: "finished" }), ...cards]));

  it("доработка по замечанию идёт, хотя её нет в плане, и держит стадию: итог не открывается", () => {
    expect(all([card("fix", { plan_key: "note:1" })]).map((action) => action.kind)).toEqual(["assign", "launch"]);
    expect(all([card("fix", { plan_key: "note:1", phase: "accepted", attempt: "finished" })])).toEqual([
      expect.objectContaining({ kind: "create", card_kind: "summary" }),
    ]);
  });

  it("владелец вернул с замечанием — возврат идёт без новых проверок и при пределе возвратов; дальше проверки идут снова", () => {
    const zero = { ...version, stages: version.stages.map((one) => (one.key === "build" ? { ...one, returns: 0 } : one)) };
    const at = (one: CardFacts) => advance({ ...input([...done, one]), version: zero });
    const returned = submitted("model", { return_cause: { reason: "owner_note" } });
    expect(at(returned)).toEqual([{ kind: "return", task_id: "model", reason: "owner" }]);
    expect(at({ ...returned, turnActive: true })).toEqual([]);
    expect(at({ ...returned, merge: { round: 1, outcome: "conflict", files: ["a"] } })).toEqual([{ kind: "return", task_id: "model", reason: "owner" }]);
    expect(at(submitted("model", { return_cause: { reason: "owner" } })).map((action) => action.kind)).toEqual(["run_commands"]);
  });
});

describe("шаг конвейера: конфликт слияния", () => {
  const origin = submitted("model", { runs: { 0: "pass", 3: "pass" }, merge: { round: 1, outcome: "conflict", files: ["main.go"] } });
  const fix = (over: Partial<CardFacts> = {}) => card("fix", { kind: "conflict", plan_key: null, subject_task_id: "model", ...over });
  const inReview = { phase: "review", attempt: "running", dispatched: true, assigned: true } as const;
  const step = (cards: CardFacts[]) => advance(input([...done, ...cards]));

  it("заводит карточку «Конфликт слияния» по исходной", () => {
    expect(step([origin])).toEqual([{ kind: "create", card_kind: "conflict", stage_key: "build", subject_task_id: "model", plan: null, role: null, round: 1 }]);
  });

  it("проверяет её тем же порядком и пускает как обычную", () => {
    expect(kinds(step([origin, fix()]))).toEqual(["assign", "launch"]);
    expect(step([origin, fix(inReview)])).toEqual([{ kind: "run_commands", task_id: "fix", step: 0, round: 1 }]);
  });

  it("после её принятия принимает и исходную", () => {
    expect(step([origin, fix({ phase: "accepted" })])).toEqual([{ kind: "accept", task_id: "model" }]);
  });

  it("повторный конфликт возвращает саму карточку конфликта", () => {
    const again = fix({ ...inReview, merge: { round: 1, outcome: "conflict", files: ["main.go"] } });
    expect(step([origin, again])).toEqual([{ kind: "return", task_id: "fix", reason: "merge_conflict" }]);
  });

  it("6293 №16: после возврата по вердикту предельный конфликт становится основанием последнего захода", () => {
    const again = fix({ ...inReview, round: 2, returns: 1, merge: { round: 2, outcome: "conflict", files: ["src/count.ts"] } });
    const at = (returns: number, decision: CardFacts) => advance({ ...input([...done, origin, decision]), version: {
      ...version, stages: version.stages.map((one) => one.kind === "fanout" ? { ...one, returns } : one),
    } });
    expect(at(1, again)).toEqual([{ kind: "ask_owner", task_id: "fix", reason: "returns", cause: "merge_conflict" }]);
    expect(at(3, again)).toEqual([{ kind: "return", task_id: "fix", reason: "merge_conflict" }]);
    expect(at(3, { ...again, specialist: true })).toEqual([{ kind: "ask_owner", task_id: "fix", reason: "returns", cause: "merge_conflict" }]);
  });

  it("карточка конфликта той же роли, что исходная", () => {
    expect(step([{ ...origin, role: "role-build" }])).toMatchObject([{ kind: "create", card_kind: "conflict", role: "role-build" }]);
  });

  it("принятое решение прошлого круга исходную не принимает: берётся решение нынешнего", () => {
    const second = { ...origin, round: 2, merge: { round: 2, outcome: "conflict" as const, files: ["main.go"] } };
    const old = fix({ phase: "accepted" });
    expect(step([second, old])).toMatchObject([{ kind: "create", card_kind: "conflict", round: 2 }]);
    const fresh = card("fix2", { kind: "conflict", plan_key: null, subject_task_id: "model", round: 2, ...inReview });
    expect(step([second, old, fresh])).toEqual([{ kind: "run_commands", task_id: "fix2", step: 0, round: 2 }]);
  });

  it("сверх предела карточек решение не заводит, а спрашивает владельца", () => {
    const tight = input([...done, origin]);
    const actions = advance({ ...tight, run: { ...tight.run, limits: { cards: 4, runHours: 12 } } });
    expect(actions).toEqual([{ kind: "ask_owner", task_id: "model", reason: "cards_limit" }]);
  });
});

describe("шаг конвейера: план, владелец, отмена", () => {
  const planCard = card("plan", { stage_key: "plan", plan_key: null, phase: "review", attempt: "running", dispatched: true, assigned: true });
  const before = done.slice(0, 2);

  it("отклонённый план возвращает техлиду с причиной", () => {
    const rejection = { ok: false, code: "cycle", path: ["a", "b"] } as const;
    expect(advance(input([...before, planCard], {}, rejection))).toEqual([{ kind: "return", task_id: "plan", reason: "plan", plan: rejection }]);
  });

  it.each([
    ["ядро недоступно", { plans: { plan: { ok: false, code: "core_unavailable" } as const } }],
    ["план ещё не прочитан", { plans: {} }],
  ])("ждёт, пока %s", (_name, over) => {
    expect(advance(input([...before, planCard], over))).toEqual([]);
  });

  it.each(["missing", "unreadable", "cycle"] as const)("план принят, а разбор отвечает %s — спрашивает владельца один раз", (code) => {
    const rejection = { ok: false, code } as const;
    expect(advance(input(done, {}, rejection))).toEqual([{ kind: "ask_owner", task_id: "plan", reason: "plan", plan: rejection }]);
    const asked = done.map((one) => (one.task_id === "plan" ? { ...one, asked_round: 1 } : one));
    expect(advance(input(asked, {}, rejection))).toEqual([]);
  });

  it("разобранный план идёт на ревью", () => {
    expect(kinds(advance(input([...before, planCard])))).toEqual(["verify"]);
  });

  describe("стадия с ожиданием владельца", () => {
    const gated: PipelineVersion = {
      ...version,
      stages: [stage("req", "agent", [], { waitOwner: true }), stage("build", "agent", [], { waitOwner: true }), { key: "accept", title: "accept", kind: "owner" }],
    };
    const passed = [card("req", { stage_key: "req", plan_key: null, phase: "accepted" }), card("build", { plan_key: null, phase: "accepted" })];
    const at = (run: Partial<StepInput["run"]>, cards: CardFacts[] = passed) => advance(running(cards, run, { version: gated }));
    const question = (stage_key: string) => [{ kind: "ask_owner", task_id: null, reason: "stage", stage_key }];

    it("принимает карточки сама и спрашивает после стадии", () => {
      const merged = submitted("req", { stage_key: "req", plan_key: null, merge: { round: 1, outcome: "merged", files: [] } });
      expect(at({}, [merged])).toEqual([{ kind: "accept", task_id: "req" }]);
      expect(at({})).toEqual(question("req"));
    });

    it("пока заявка ждёт, вопрос не повторяет и дальше не идёт", () => {
      expect(at({ state: "waiting_owner" })).toEqual([]);
    });

    it("подтверждение одной стадии следующую не подтверждает", () => {
      expect(at({ confirmed_stage_key: "req" })).toEqual(question("build"));
    });

    it("подтверждённой считает и все стадии до названной", () => {
      expect(kinds(at({ confirmed_stage_key: "build" }))).toEqual(["create"]);
    });

    it("пять карточек стадии по плану — один вопрос, следующая стадия не начата", () => {
      const keys = ["a", "b", "c", "d", "e"];
      const gatedFanout: PipelineVersion = { ...version, stages: [stage("plan", "plan", []), stage("build", "fanout", [], { waitOwner: true }), { key: "accept", title: "accept", kind: "owner" }] };
      const cards = [done[2]!, ...keys.map((key) => card(key, { phase: "accepted" }))];
      const five: PlanParse = { ok: true, cards: keys.map((key) => planned(key)) };
      expect(advance(input(cards, { version: gatedFanout }, five))).toEqual(question("build"));
      expect(advance(running(cards, { state: "waiting_owner" }, { version: gatedFanout }, five))).toEqual([]);
    });
  });

  it("вместо отменённой карточки заводит карточку следующего круга", () => {
    expect(advance(input([card("req", { stage_key: "req", plan_key: null, phase: "cancelled" })]))).toEqual([
      { kind: "create", card_kind: "work", stage_key: "req", subject_task_id: null, plan: null, role: null, round: 2 },
    ]);
  });
});

describe("шаг конвейера: вопрос по карточке заявку не останавливает (стык 13)", () => {
  const asked = (task_id: string, over: Partial<CardFacts> = {}) =>
    submitted(task_id, { round: 3, returns: 2, runs: { 0: "fail" }, asked_round: 3, wait_reason: "returns_exceeded", wait_params: {}, wait_since: 1, ...over });
  const two: PlanParse = { ok: true, cards: [planned("model"), planned("x")] };
  const at = (cards: CardFacts[], over: Partial<StepInput> = {}) => advance(input([...done, ...cards], over, two));
  const waiting = [{ kind: "ask_owner", task_id: null, reason: "cards", cards: 1 }];

  it("двигать нечего, а спрошенная есть — вопрос заявки cards", () => {
    expect(at([asked("model"), card("x", { phase: "accepted" })])).toEqual(waiting);
  });

  it("соседняя карточка пускается, идёт или ждёт команд — заявка не ждёт", () => {
    expect(kinds(at([asked("model"), card("x")]))).toEqual(["assign", "launch"]);
    expect(at([asked("model"), card("x", { phase: "work", attempt: "running", dispatched: true, assigned: true, turnActive: true })])).toEqual([]);
    expect(at([asked("model"), submitted("x", { runs: { 0: "running" } })])).toEqual([]);
  });

  it("карточке не хватило общего предела — это не тупик: места освободятся", () => {
    expect(at([asked("model"), card("x")], { caps: { authors: 0, reviewers: 0 } })).toEqual([]);
  });

  it("попытка спрошенной карточки заявку идущей не держит", () => {
    const silent = card("model", { phase: "work", attempt: "running", dispatched: true, assigned: true, turnActive: true, asked_round: 1, wait_reason: "silent", wait_params: {}, wait_since: 1 });
    expect(at([silent, card("x", { phase: "accepted" })])).toEqual(waiting);
  });

  it("проверяющая спрошенной карточки идущей заявку не держит", () => {
    expect(at([asked("model"), verdict(1, null, { turnActive: true }), card("x", { phase: "accepted" })])).toEqual(waiting);
  });

  it("вопрос о самой заявке (итог, план) карточкой ждущей не считается", () => {
    const summary = card("summary", { kind: "summary", stage_key: "accept", plan_key: null, asked_round: 1 });
    expect(at([card("model", { phase: "accepted" }), card("x", { phase: "accepted" }), summary])).toEqual([]);
  });

  it("спрошенную проверяющую работу не пускает заново", () => {
    const review = verdict(1, null, { phase: "work", attempt: "queued", dispatched: false, asked_round: 1, wait_reason: "thread_failed", wait_params: {}, wait_since: 1 });
    expect(at([submitted("model", { runs: { 0: "pass" } }), review, card("x", { phase: "accepted" })])).toEqual(waiting);
  });

  it("у одной исчерпаны возвраты — соседние идут до приёмки, зависимая ждёт; после ответа всё доходит до итога", () => {
    const plan: PlanParse = { ok: true, cards: [planned("c3"), planned("c4"), planned("c5"), planned("c6", ["c3"])] };
    const failing = new Set(["c3"]);
    const run = simulate(plan, failing);
    expect(run.finished).toBe(false);
    expect(run.state()).toBe("waiting_owner");
    const phase = (id: string) => run.cards.find((one) => one.task_id === id)!.phase;
    expect([phase("c3"), phase("c4"), phase("c5"), phase("c6")]).toEqual(["review", "accepted", "accepted", "ready"]);
    expect(run.log.filter((action) => action.kind === "ask_owner")).toEqual([
      { kind: "ask_owner", task_id: "c3", reason: "returns", cause: "commands", step: 0 },
      { kind: "ask_owner", task_id: null, reason: "cards", cards: 1 },
    ]);
    failing.clear();
    run.answer("c3");
    expect(run.finished).toBe(true);
    expect([phase("c3"), phase("c6")]).toEqual(["accepted", "accepted"]);
  });
});

describe("шаг конвейера: тупик — только когда без ответа владельца двигать нечего (живой прогон main-3)", () => {
  const asked = (task_id: string) => submitted(task_id, { asked_round: 1, wait_reason: "permission_pending", wait_params: {}, wait_since: 1 });
  const plan: PlanParse = { ok: true, cards: [planned("asked"), planned("model"), planned("x")] };
  const at = (cards: CardFacts[], over: Partial<StepInput> = {}) => advance(input([...done, asked("asked"), ...cards], over, plan));
  const asks = (actions: readonly StepAction[]) => actions.filter((action) => action.kind === "ask_owner" && action.task_id === null);
  const accepted = card("x", { phase: "accepted" });
  const running = { phase: "work", attempt: "running", dispatched: true, assigned: true } as const;

  it.each([
    ["вердикт есть, а ход проверяющей ещё идёт", [submitted("model", { runs: { 0: "pass" } }), verdict(1, "pass", { turnActive: true }), accepted]],
    ["вердикт есть, проверяющая ещё не принята", [submitted("model", { runs: { 0: "pass" } }), verdict(1, "pass"), accepted]],
    ["автор сдал, а ход ещё идёт", [submitted("model", { turnActive: true }), accepted]],
    ["команды идут", [submitted("model", { runs: { 0: "running" } }), accepted]],
    ["копия занята: вершину ещё не вливали", [submitted("model", { runs: { 0: "pass", 3: "pass" } }), verdict(1, "pass", { phase: "accepted" }), verdict(2, "pass", { phase: "accepted" }), accepted]],
    ["попытка проверяющей сорвалась и ждёт надзора", [submitted("model", { runs: { 0: "pass" } }), verdict(1, null, { attempt: "failed_infra" }), accepted]],
    ["попытка автора сорвалась и ждёт надзора", [card("model", { ...running, attempt: "failed_agent" }), accepted]],
    ["попытка остановлена", [card("model", { ...running, attempt: "stopped" }), accepted]],
    ["предшественница идёт", [card("model", { after: ["x"] }), card("x", running)]],
  ])("%s — заявка не ждёт", (_name, cards) => {
    expect(asks(at(cards))).toEqual([]);
  });

  it("мест нет — не тупик", () => {
    expect(asks(at([card("model"), accepted], { caps: { authors: 0, reviewers: 0 } }))).toEqual([]);
  });

  it("всё прочее принято либо ждёт спрошенную — тупик с числом спрошенных", () => {
    expect(at([card("model", { after: ["asked"] }), accepted])).toContainEqual({ kind: "ask_owner", task_id: null, reason: "cards", cards: 1 });
  });

  it("спрошенная проверяющая держит свой предмет", () => {
    const review = verdict(1, null, { asked_round: 1, wait_reason: "thread_failed", wait_params: {}, wait_since: 1 });
    expect(asks(advance(input([...done, submitted("model", { runs: { 0: "pass" } }), review, accepted], {}, { ok: true, cards: [planned("model"), planned("x")] })))).toHaveLength(1);
  });

  it("проверяющая прошлого круга никого не держит и тупику не мешает", () => {
    const old = verdict(1, null, { round: 1 });
    expect(asks(at([card("model", { after: ["asked"], round: 2 }), old, accepted]))).toHaveLength(1);
  });
});

describe("провайдер с тремя карточками под лимитом", () => {
  const plan: PlanParse = { ok: true, cards: [planned("model"), planned("ui")] };
  const cards = [...done, card("model"), card("ui")];
  const launched = (actions: readonly StepAction[]) => actions.flatMap((action) => (action.kind === "launch" ? [action.task_id] : []));

  it("новых пусков и назначений на нём нет", () => {
    const actions = advance(input(cards, { caps: { authors: 5, reviewers: 5, halted: new Set(["claude-code"]) } }, plan));
    expect(kinds(actions).filter((kind) => kind === "launch" || kind === "assign")).toEqual([]);
  });

  it("на другой провайдер закрытие не действует", () => {
    expect(launched(advance(input(cards, { caps: { authors: 5, reviewers: 5, halted: new Set(["codex"]) } }, plan)))).toEqual(["model", "ui"]);
  });

  it("проверяющую закрывает провайдер её модели, а не автора", () => {
    const codex: VerifyStep = { kind: "agent", role: "reviewer", model: { provider_id: "codex", model_id: "gpt" } };
    const reviewed = { ...version, stages: version.stages.map((one) => (one.key === "build" && one.kind !== "owner" ? { ...one, verify: [codex] } : one)) };
    const waiting = [...done, submitted("model"), verdict(0, null, { attempt: "queued", dispatched: false, phase: "ready" })];
    const at = (halted: string) => launched(advance(input(waiting, { version: reviewed, caps: { authors: 5, reviewers: 5, halted: new Set([halted]) } })));
    expect([at("codex"), at("claude-code")]).toEqual([[], ["v0"]]);
  });
});

describe("исполнитель сам говорит, что работа не выполнена", () => {
  const gaveUp = (over: Partial<CardFacts> = {}) => [...done, submitted("model", { gave_up: "Нет доступа к сети", ...over })];

  it("возврат автору с его же словами — ни проверок, ни проверяющей", () => {
    expect(advance(input(gaveUp()))).toEqual([{ kind: "return", task_id: "model", reason: "report", words: "Нет доступа к сети" }]);
  });

  it("пока ход идёт — ничего: отчёт ещё может смениться", () => {
    expect(kinds(advance(input(gaveUp({ turnActive: true }))))).not.toContain("return");
  });

  it("возвраты исчерпаны — вопрос владельцу с этими словами", () => {
    expect(advance(input(gaveUp({ returns: 3 })))).toContainEqual({ kind: "ask_owner", task_id: "model", reason: "returns", cause: "report", words: "Нет доступа к сети" });
  });
});

// Номера шагов закреплены в плане и в уже записанных запусках.
describe("шаг «качество кода»", () => {
  const quality: VerifyStep = { kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: { go: { complexity: 15 } } };
  const gated: PipelineVersion = { ...version, stages: version.stages.map((one) => (one.key === "build" ? { ...one, verify: [commands, quality, review, test, commands] } : one)) };
  const at = (runs: CardFacts["runs"], over: Partial<CardFacts> = {}) => advance({ ...input([...done, submitted("model", { runs, ...over })]), version: gated });

  it("в старой схеме сначала измеряет качество, сохраняя номера команд и ревью", () => {
    expect(at({})).toEqual([{ kind: "run_quality", task_id: "model", step: 1, round: 1 }]);
    expect(at({ 1: "fail" })).toEqual([{ kind: "return", task_id: "model", reason: "quality", step: 1 }]);
    expect(at({ 1: "pass" })).toEqual([{ kind: "run_commands", task_id: "model", step: 0, round: 1 }]);
  });

  it("с отметкой о неизмеренном качестве запускает команды", () => {
    expect(at({ 1: "unmeasured" })).toEqual([{ kind: "run_commands", task_id: "model", step: 0, round: 1 }]);
  });

  it("команды прошли, исхода нет — одно измерение, ревьюер не заведён", () => {
    expect(at({ 0: "pass" })).toEqual([{ kind: "run_quality", task_id: "model", step: 1, round: 1 }]);
    expect(at({ 0: "pass", 1: "running" })).toEqual([]);
  });

  it("fail — один возврат с причиной quality; после предела — вопрос с той же причиной", () => {
    expect(at({ 0: "pass", 1: "fail" })).toEqual([{ kind: "return", task_id: "model", reason: "quality", step: 1 }]);
    expect(at({ 0: "pass", 1: "fail" }, { returns: 2 })).toEqual([{ kind: "ask_owner", task_id: "model", reason: "returns", cause: "quality", step: 1 }]);
  });

  it("pass — заведён ревьюер", () => {
    expect(at({ 0: "pass", 1: "pass" })).toEqual([
      { kind: "verify", subject_task_id: "model", stage_key: "build", step: 2, role: { role: "reviewer", model: opus }, round: 1 },
    ]);
  });

  it("pass на прежней вершине — только новый шаг качества", () => {
    const cards = [...done, submitted("model", { head_commit: "new", runs: { 0: "pass", 1: "pass" } })];
    const check = { task_id: "model", step: 1, round: 1, outcome: "pass" as const, commit_sha: "old", run_id: null, started_at: 1, finished_at: 2 };
    const current = standingRuns(gated, cards, [check], new Set());
    expect(advance({ ...input(current), version: gated })).toEqual([{ kind: "run_quality", task_id: "model", step: 1, round: 1 }]);
  });
});

describe("отчёт blocked", () => {
  const submittedBlock = (over: Partial<CardFacts> = {}) => submitted("model", {
    gave_up: "Нет доступа к API", reportBlocked: true, returns: 2, ...over,
  });

  it("первый blocked повторяется, даже когда исчерпан предел возвратов", () => {
    expect(advance(input([...done, submittedBlock()]))).toEqual([
      { kind: "return", task_id: "model", reason: "blocked", words: "Нет доступа к API" },
    ]);
  });

  it("второй blocked сразу ставит вопрос со словами исполнителя", () => {
    expect(advance(input([...done, submittedBlock({ round: 2, returns: 0, return_cause: { reason: "blocked" } })]))).toEqual([
      { kind: "ask_owner", task_id: "model", reason: "blocked", words: "Нет доступа к API" },
    ]);
  });

  it("fail между двумя blocked прерывает последовательность", () => {
    expect(advance(input([...done, submittedBlock({ round: 3, returns: 1, return_cause: { reason: "report" } })]))).toEqual([
      { kind: "return", task_id: "model", reason: "blocked", words: "Нет доступа к API" },
    ]);
  });
});

it("создаёт работу заново, когда новый план повторяет ключ принятой работы", () => {
  const prior = { planTaskId: "plan-1", planRound: 1, planHead: "old", fanoutKey: "build", planKey: "model" };
  const old = card("old-model", { phase: "accepted", plan_key: "model", planOrigin: prior });
  const planOrigin = { planTaskId: "plan-2", planRound: 2, planHead: "new", fanoutKey: "build" };
  expect(advance(input([...done, old], { planOrigin }))).toEqual([
    { kind: "create", card_kind: "work", stage_key: "build", subject_task_id: null, role: null, round: 2,
      plan: { key: "model", title: "model", what: "Сделать", role: null, label: null, after: [], commands: ["go test ./..."] } },
  ]);
});

describe("стадии знакомства", () => {
  const intro: PipelineVersion = {
    pipeline_id: "existing-project", version: 1,
    ...existingProjectPipeline(model => ({ provider_id: "claude-code", model_id: model })).definition,
  };
  const split = card("split", { stage_key: "ex-split", plan_key: null, phase: "accepted" });
  const plan: PlanParse = { ok: true, cards: ["a", "b", "c"].map(key => ({ key, title: key, what: "", role: null, label: null, after: [], commands: [] })) };
  const work = (stage: string, keys: (string | null)[]) =>
    keys.map((key, index) => card(`${stage}-${index}`, { stage_key: stage, plan_key: key, phase: "accepted" }));
  const read = work("ex-read", ["a", "b", "c"]);
  const map = work("ex-map", [null]);
  const review = work("ex-review", ["a", "b", "c", "whole"]);
  const recheck = work("ex-recheck", ["a", "b", "c", "whole"]);

  function step(cards: CardFacts[], options: { map: boolean; review: boolean; scheme?: boolean }, state: StepInput["run"]["state"] = "running", reviewMergeReady = false, version = intro) {
    const request = input(cards);
    return advance({ ...request, version, run: { ...request.run, state }, plans: { "ex-split": plan },
      ...(reviewMergeReady ? { reviewMerge: "ready" as const } : {}), introduction: { ...options, commit: "1234567890123456789012345678901234567890" } });
  }
  const created = (actions: readonly StepAction[]) => actions.flatMap(action =>
    action.kind === "create" ? [[action.stage_key, action.plan?.key ?? null]] : []);

  it("разворачивает те же три части, добавляя общий обзор только для ревью и перепроверки", () => {
    const on = { map: true, review: true };
    expect(created(step([split], on))).toEqual([["ex-read", "a"], ["ex-read", "b"], ["ex-read", "c"]]);
    expect(created(step([split, ...read], on))).toEqual([["ex-map", null]]);
    expect(created(step([split, ...read, ...map], on))).toEqual([["ex-review", "a"], ["ex-review", "b"], ["ex-review", "c"], ["ex-review", "whole"]]);
    expect(created(step([split, ...read, ...map, ...review], on))).toEqual([["ex-recheck", "a"], ["ex-recheck", "b"], ["ex-recheck", "c"], ["ex-recheck", "whole"]]);
  });

  it("по галочке ставит архитектора после карты и закрывает знакомство после принятой схемы", () => {
    const on = { map: true, review: false, scheme: true };
    expect(created(step([split, ...read], on))).toEqual([["ex-map", null]]);
    expect(created(step([split, ...read, ...map], on))).toEqual([["ex-scheme", null]]);
    expect(step([split, ...read, ...map, ...work("ex-scheme", [null])], on)).toEqual([{ kind: "record_introduction" }]);
  });

  it("галочки действуют независимо, последняя стадия не требует карточки или вопроса", () => {
    expect(created(step([split], { map: false, review: true }))).toEqual([["ex-review", "a"], ["ex-review", "b"], ["ex-review", "c"], ["ex-review", "whole"]]);
    expect(step([split, ...read, ...map], { map: true, review: false })).toEqual([{ kind: "record_introduction" }]);
    expect(step([split, ...read, ...map, ...review, ...recheck], { map: true, review: true })).toEqual([{ kind: "record_introduction" }]);
  });

  it("открывает одно сведение при двух находках, старая версия его не ждёт", () => {
    const cards = [split, ...read, ...map, ...review, ...recheck];
    const on = { map: true, review: true };
    expect(created(step(cards, on, "running", true))).toEqual([["ex-merge", null]]);
    expect(step(cards, on, "running", false)).toEqual([{ kind: "record_introduction" }]);
    expect(step(cards, on, "running", true, { ...intro, stages: intro.stages.filter(stage => stage.key !== "ex-merge") }))
      .toEqual([{ kind: "record_introduction" }]);
    expect(step([...cards, ...work("ex-merge", [null])], on, "running", true)).toEqual([{ kind: "record_introduction" }]);
  });

  it.each([[false, 5], [true, 7]] as const)("сохраняет одну часть при карте %s и пределе %i", (mapEnabled, limit) => {
    const version = { ...intro, limits: { cards: limit, runHours: 24 } };
    const options = { map: mapEnabled, review: true, commit: "1234567890123456789012345678901234567890" };
    expect(introductionPlanRoom(version, options)).toBe(1);
  });

  it.each([[false, 5], [true, 7]] as const)("при карте %s и пределе %i пишет итог без лишней карточки", (mapEnabled, limit) => {
    const cards = [split, ...work("ex-review", ["a", "whole"]), ...work("ex-recheck", ["a", "whole"]),
      ...(mapEnabled ? [...work("ex-read", ["a"]), ...map] : [])];
    const version = { ...intro, limits: { cards: limit, runHours: 24 } };
    expect(advance(running(cards, { limits: version.limits }, { version, reviewMerge: "ready", plans: { "ex-split": { ok: true, cards: [planned("a")] } },
      introduction: { map: mapEnabled, review: true, commit: "1234567890123456789012345678901234567890" } })))
      .toEqual([{ kind: "record_introduction" }]);
  });

  it("не задерживает итог, если пуск сведения держит предел провайдера", () => {
    const cards = [split, ...read, ...map, ...review, ...recheck, card("merge", { stage_key: "ex-merge", plan_key: null, phase: "ready" })];
    expect(advance(input(cards, { version: intro, reviewMerge: "ready", plans: { "ex-split": plan }, caps: { authors: 5, reviewers: 5, halted: new Set(["claude-code"]) },
      introduction: { map: true, review: true, commit: "1234567890123456789012345678901234567890" } })))
      .toEqual([{ kind: "skip_review_merge", task_id: "merge" }]);
  });

  it("пауза и стоп не открывают следующую стадию и не записывают итог", () => {
    const on = { map: true, review: true };
    for (const cards of [[], [split], [split, ...read], [split, ...read, ...map], [split, ...read, ...map, ...review], [split, ...read, ...map, ...review, ...recheck]]) {
      expect(step(cards, on, "paused")).toEqual([]);
      expect(step(cards, on, "stopped")).toEqual([]);
    }
  });
});

describe("доделать начатое", () => {
  const backlog: PlanCard[] = [
    { ...planned("model"), title: "Сохранить версии счетов", commands: ["go test ./internal/invoice/..."], estimate: { author: [30, 45, 70], verify: [[1, 2, 4], [8, 15, 25], [5, 10, 20], [1, 2, 4]], finish: [2, 5, 10] } },
    { ...planned("api", ["model"]), title: "Отдать версии через API", commands: ["go test ./internal/http/..."], estimate: { author: [20, 30, 50], verify: [[1, 2, 4], [8, 15, 25], [5, 10, 20], [1, 2, 4]], finish: [2, 5, 10] } },
    { ...planned("ui"), title: "Показать историю счёта", commands: ["npm test -- invoices"], estimate: { author: [15, 25, 45], verify: [[1, 2, 4], [8, 15, 25], [5, 10, 20], [1, 2, 4]], finish: [2, 5, 10] } },
  ];
  const pending = [card("api", { after: ["model"], assigned: true }), card("ui", { assigned: true })];
  const drain = (cards: CardFacts[]) =>
    advance(running([...done, ...cards, ...pending], { finish_started: 1, stage_key: "build" }, {}, { ok: true, cards: backlog }));

  it("доделывает команды, ревью и тест начатой карточки, оставляя соседние карточки без пуска", () => {
    const model = (runs: CardFacts["runs"]) => submitted("model", { started: true, runs, head_branch: "invoice-history", head_commit: "abc" });
    expect(drain([model({})])).toEqual([{ kind: "run_commands", task_id: "model", step: 0, round: 1 }]);
    expect(drain([model({ 0: "pass" })])).toEqual([{ kind: "verify", subject_task_id: "model", stage_key: "build",
      step: 1, role: { role: "reviewer", model: { provider_id: "claude-code", model_id: "opus" } }, round: 1 }]);
    expect(drain([model({ 0: "pass" }), verdict(1, null, { phase: "ready", attempt: null, assigned: true, dispatched: false })]))
      .toEqual([{ kind: "launch", task_id: "v1" }]);
    const reviewed = verdict(1, "pass", { phase: "accepted" });
    expect(drain([model({ 0: "pass" }), reviewed])).toEqual([{ kind: "verify", subject_task_id: "model", stage_key: "build",
      step: 2, role: { role: "tester", model: { provider_id: "claude-code", model_id: "opus" } }, round: 1 }]);
    expect(drain([model({ 0: "pass", 3: "pass" }), reviewed, verdict(2, "pass", { phase: "accepted" })]))
      .toEqual([{ kind: "merge", task_id: "model", round: 1 }]);
  });

  it("возвращает автора после попытки и не теряет уже выданный пуск", () => {
    expect(drain([card("model", { started: true, assigned: true, round: 2 })])).toEqual([{ kind: "launch", task_id: "model" }]);
    expect(drain([card("model", { started: true, dispatched: true, attempt: "dispatching", phase: "work" })])).toEqual([]);
  });

  it("ждёт владельца по начатой карточке, хотя в заявке есть другие готовые карточки", () => {
    expect(drain([submitted("model", { started: true, asked_round: 1, wait_reason: "thread_failed" })]))
      .toEqual([{ kind: "ask_owner", task_id: null, reason: "cards", cards: 1 }]);
  });

  it("доделывание не двигает карточку, пока не принята её зависимость", () => {
    const model = card("model", { phase: "work", attempt: "running", started: true, turnActive: true });
    const api = submitted("api", { started: true, after: ["model"], runs: { 0: "pass" } });
    expect(advance(running([...done, model, api], { finish_started: 1 }, {}, { ok: true, cards: backlog }))).toEqual([]);
  });

  it("доделывание ставит на паузу цепочку, запертую незапущенной карточкой", () => {
    const model = card("model", { assigned: true });
    const api = submitted("api", { started: true, after: ["model"], runs: { 0: "pass" } });
    const ui = submitted("ui", { started: true, after: ["api"], runs: { 0: "pass" } });
    expect(advance(running([...done, model, api, ui], { finish_started: 1 }, {}, { ok: true, cards: backlog })))
      .toEqual([{ kind: "finish_started", blockers: ["model"] }]);
  });

  const model = card("model", { assigned: true });
  const blockedApi = submitted("api", { started: true, after: ["model"], runs: { 0: "pass" } });
  const withDependency = (...cards: CardFacts[]) =>
    advance(running([...done, model, ...cards], { finish_started: 1 }, {}, { ok: true, cards: backlog }));

  it.each(["dispatching", "unknown", "queued", "awaiting_input", "stop_requested"] as const)(
    "не ставит на паузу зависимую карточку с попыткой %s", attempt => {
      expect(withDependency({ ...blockedApi, attempt })).toEqual([]);
      expect(withDependency({ ...blockedApi, phase: "cancelled", attempt })).toEqual([{ kind: "finish_started" }]);
      expect(withDependency({ ...blockedApi, phase: "accepted", attempt, turnActive: true })).toEqual([{ kind: "finish_started" }]);
    },
  );

  it("дожидается текущего специалиста, а остановку отменённой попытки оставляет сверке", () => {
    expect(withDependency({ ...blockedApi, phase: "work", specialist: true })).toEqual([]);
    expect(withDependency({ ...blockedApi, phase: "cancelled", attempt: "stopped", stop: "pending" }))
      .toEqual([{ kind: "finish_started" }]);
  });

  it("прошлый круг ревью и остановка заменённого треда не мешают паузе зависимостей", () => {
    const api = { ...blockedApi, round: 2, stop: "pending" as const };
    const previousReview = verdict(1, null, { subject_task_id: "api", round: 1, attempt: "unknown", turnActive: true });
    expect(withDependency(api, previousReview)).toEqual([{ kind: "finish_started", blockers: ["model"] }]);
  });

  it.each([1, 2])("дожидается работающей проверки на шаге %i даже после закрытия предмета", step => {
    const active = verdict(step, null, { subject_task_id: "api", turnActive: true });
    const ended = { ...active, attempt: "finished" as const, turnActive: false, phase: "accepted" as const, verdict: "pass" as const };
    expect(withDependency(blockedApi, active)).toEqual([]);
    const accepted = { ...blockedApi, phase: "accepted" as const, attempt: "finished" as const };
    expect(withDependency(accepted, active)).toEqual([]);
    expect(withDependency(accepted, ended)).toEqual([{ kind: "finish_started" }]);
  });

  it("дожидается тестировщика карточки конфликта", () => {
    const conflict = card("invoice-rebase", { kind: "conflict", subject_task_id: "api", phase: "review", attempt: "finished" });
    expect(withDependency(blockedApi, conflict, verdict(2, null, { subject_task_id: "invoice-rebase", turnActive: true }))).toEqual([]);
  });

  it("показывает вопрос зависимой карточки и вопрос её проверяющей вместо автопаузы", () => {
    const question = { asked_round: 1, wait_reason: "permission_pending", wait_since: 100 } as const;
    expect(withDependency({ ...blockedApi, ...question })).toEqual([{ kind: "ask_owner", task_id: null, reason: "cards", cards: 1 }]);
    expect(withDependency(blockedApi, verdict(1, null, { subject_task_id: "api", ...question })))
      .toEqual([{ kind: "ask_owner", task_id: null, reason: "cards", cards: 1 }]);
  });

  it("дожидается команд как у зависимой, так и у закрытой карточки", () => {
    expect(withDependency({ ...blockedApi, runs: { 0: "running" } })).toEqual([]);
    expect(withDependency({ ...blockedApi, phase: "accepted", attempt: "finished", runs: { 0: "running" } })).toEqual([]);
  });

  it("дожидается слияния итога заявки при завершённых карточках", () => {
    expect(advance(running([...done, model], { finish_started: 1, merging_head: "b".repeat(40) }, {}, { ok: true, cards: backlog }))).toEqual([]);
  });

  it("доделывание ждёт разрешения для уже запущенного разбора изменения", () => {
    const analysis = card("analysis", { plan_key: "change:history", phase: "work", started: true,
      attempt: "awaiting_input", dispatched: true, asked_round: 1, wait_reason: "permission_pending" });
    expect(advance(running([...done, ...pending, analysis], { finish_started: 1 },
      { analysisTaskId: "analysis" }, { ok: true, cards: backlog })))
      .toEqual([{ kind: "ask_owner", task_id: null, reason: "cards", cards: 1 }]);
  });

  it("встаёт на паузу после приёмки, даже если зависимость уже открыла новую карточку", () => {
    expect(drain([card("model", { started: true, phase: "accepted" })])).toEqual([{ kind: "finish_started" }]);
    expect(advance(running([...done, card("model", { started: true, phase: "accepted" })],
      { finish_started: 1 }, {}, { ok: true, cards: [backlog[0]!] }))).toEqual([{ kind: "finish_started" }]);
  });
});
