// К1 (T1575): версии конвейера, заявка, карточки и запуски команд в хранилище.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSanitizer } from "../../context/sanitizer.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { bindCleaner, createCleaner } from "../../storage/sanitizer.ts";
import { SqlConstraintError } from "../../storage/sql-port.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import {
  addCard, createRun, finishCheck, patchCard, patchRun, readCard, readCards, readChecks, readPipeline, readPipelines, readRun, readRuns, readVersion,
  saveVersion, setCardMerge, setCardRound, setRunStage, setRunState, startCheck, startRun, touchRun, type NewCard,
} from "./store.ts";
import { activeRequirementsRoute } from "./requirements-flow.ts";
import { developmentPipeline } from "./builtin-development.ts";
import { requirementsVersion } from "../../storage/pipeline-requirements.ts";
import type { PipelineCard, PipelineDefinition, RunState } from "./types.ts";

const sonnet = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };
const stage = {
  key: "s-first", title: "Первая", kind: "agent" as const, roles: [{ role: "r-author", model: sonnet }], permissionMode: "full" as const,
  parallel: 1, verify: [], waitOwner: false, returns: 3, cardMinutes: 60,
};
const owner = { key: "s-end", title: "Итог", kind: "owner" as const };
const DEFINITION: PipelineDefinition = { stages: [stage, owner], limits: { cards: 40, runHours: 12 } };
const EDITED: PipelineDefinition = { stages: [{ ...stage, key: "s-other" }, owner], limits: { cards: 5, runHours: 1 } };
const HOUR = 3_600_000;

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

/** Пишущие функции живут только внутри единицы работы; отказ единицы — брошенная здесь ошибка. */
const write = <T>(fn: (tx: Tx) => T): T => {
  let value: T | undefined;
  let thrown: unknown;
  const done = uow.run((tx) => {
    try {
      value = fn(tx);
    } catch (error) {
      thrown = error;
      throw error;
    }
  });
  if (thrown !== undefined) throw thrown;
  expect(done.ok).toBe(true);
  return value!;
};
const by = (now = 10) => ({ actor: "owner", now });
const save = (definition: PipelineDefinition = DEFINITION, over: { id?: string; name?: string; base_version?: number } = {}) =>
  write((tx) => saveVersion(tx, { id: "p1", name: "Мой", definition, base_version: readPipeline(tx, over.id ?? "p1")?.head_version ?? 0, ...over }, by()));
const create = (campaign = "k1") => write((tx) => createRun(tx, { campaign_id: campaign, pipeline_id: "p1", branch: `imperium/${campaign}` }, by()));
const start = (campaign = "k1", now = 10) => write((tx) => startRun(tx, campaign, by(now)));
const move = (state: RunState, now = 10, campaign = "k1") => write((tx) => setRunState(tx, campaign, state, by(now)));
const run = (campaign = "k1") => readRun(st.port, campaign)!;

const NEW: NewCard = {
  task_id: "t1", campaign_id: "k1", stage_key: "s-first", kind: "work", plan_key: "api", role: "r-author", label: "Бэкенд", what: "Сделать API",
  commands: ["go test ./..."], subject_task_id: null, step: null, round: 1,
};
const CARD: PipelineCard = {
  ...NEW, merge: null, no: 1, returns: 0, return_cause: null, asked_round: null, wait_reason: null, wait_params: null, wait_since: null,
  reminded_round: null, relaunched_round: null, head_branch: null, head_commit: null, plan: null, plan_round: null, verdict: null, verdict_text: null, verdict_at: null,
};
const add = (over: Partial<NewCard> = {}) => write((tx) => addCard(tx, { ...NEW, ...over }, by()));
/** Ожидания нет, ничего не случилось: так выглядит новая заявка. */
const FRESH = { ended_at: null, result: null, result_head: null, merging_head: null, main_thread: null, prompt: null, paused_at: null, confirmed_stage_key: null, wait_reason: null, wait_params: null, wait_since: null };

describe("версии конвейера", () => {
  it("первое сохранение — версия 1, следующее — 2; прежняя не меняется, номер изменения растёт", () => {
    expect(save()).toEqual({ ok: true, version: 1 });
    const first = readPipeline(st.port, "p1")!.seq;
    expect(save(EDITED, { name: "Мой 2" })).toEqual({ ok: true, version: 2 });
    expect(readPipelines(st.port)).toEqual([{ id: "p1", name: "Мой 2", state: "active", head_version: 2, seq: first + 1 }]);
    expect(readVersion(st.port, "p1", 1)).toEqual({ pipeline_id: "p1", version: 1, ...DEFINITION });
    expect(readVersion(st.port, "p1", 2)).toEqual({ pipeline_id: "p1", version: 2, ...EDITED });
    expect(readVersion(st.port, "p1", 3)).toBeUndefined();
  });

  it("второе сохранение от той же базы — version_conflict, правка первого цела", () => {
    save();
    expect(save(EDITED, { base_version: 1 })).toEqual({ ok: true, version: 2 });
    expect(save(DEFINITION, { base_version: 1 })).toEqual({ ok: false, code: "version_conflict" });
    expect(save(DEFINITION, { base_version: 0 })).toEqual({ ok: false, code: "version_conflict" });
    expect(readPipeline(st.port, "p1")!.head_version).toBe(2);
    expect(readVersion(st.port, "p1", 2)!.limits).toEqual({ cards: 5, runHours: 1 });
  });

  it("имя занято другим конвейером (без учёта регистра) и архив — отказ; своё имя сохранить можно", () => {
    save();
    expect(save(DEFINITION, { id: "p2", name: " МОЙ " })).toEqual({ ok: false, code: "name_taken" });
    expect(save(EDITED)).toEqual({ ok: true, version: 2 });
    st.port.run("UPDATE pipeline SET state = 'archived'");
    expect(save()).toEqual({ ok: false, code: "pipeline_archived" });
    expect(readPipelines(st.port)).toHaveLength(1);
  });

  it("негодная версия не записывается", () => {
    expect(save({ ...DEFINITION, stages: [] })).toEqual({ ok: false, code: "pipeline_invalid", issues: [{ stage_key: null, field: "stages", code: "stages_empty" }] });
    expect(readPipeline(st.port, "p1")).toBeUndefined();
  });
});

describe("заявка", () => {
  it("создаётся в бэклоге без версии; отдача в работу закрепляет последнюю и ставит срок", () => {
    save();
    create();
    expect(run()).toEqual({
      campaign_id: "k1", pipeline_id: "p1", version: null, branch: "imperium/k1", state: "backlog", stage_key: null, limits: null, author: null, started_at: null,
      deadline_at: null, finish_started: 0, ...FRESH, rev: 1, seq: run().seq,
    });
    save(EDITED);
    expect(start("k1", 20)).toBe(true);
    save();
    expect(run()).toMatchObject({
      version: 2, state: "running", stage_key: "s-other", limits: { cards: 5, runHours: 1 }, started_at: 20, deadline_at: 20 + HOUR, rev: 2,
    });
  });

  it("новая «Разработка» версии 2 закрепляет маршрут разбора, уже идущая заявка сохраняет режим", () => {
    const { id, name, definition } = developmentPipeline((family) => ({ ...sonnet, model_id: family }));
    save(definition, { id, name, base_version: 0 });
    expect(save(definition, { id, name, base_version: 1 })).toEqual({ ok: true, version: 2 });
    const addDevelopment = (campaign_id: string) => write((tx) =>
      createRun(tx, { campaign_id, pipeline_id: id, branch: `imperium/${campaign_id}` }, by()));
    addDevelopment("old");
    st.port.run("UPDATE pipeline_run SET version = 2, state = 'running' WHERE campaign_id = 'old'");
    addDevelopment("new");
    expect(requirementsVersion(st.port, "new")).toBeUndefined();
    expect(start("old")).toBe(false);
    expect(requirementsVersion(st.port, "old")).toBeUndefined();
    expect(start("new")).toBe(true);
    expect(run("new").version).toBe(2);
    expect(activeRequirementsRoute(st.port, "new", readVersion(st.port, id, 2)!)).toMatchObject({
      analyst: { key: "dev-requirements", produces: "docs/imperium/{run}/requirements.md" },
      plan: { key: "dev-plan" }, fanout: { key: "dev-build" },
    });
  });

  it("автор коммитов записывается при отдаче в работу и дальше не меняется", () => {
    save();
    create();
    const author = { name: "Владелец", email: "owner@example.invalid" };
    expect(write((tx) => startRun(tx, "k1", by(20), author))).toBe(true);
    expect(write((tx) => startRun(tx, "k1", by(30), { name: "Другой", email: "x@example.invalid" }))).toBe(false);
    write((tx) => patchRun(tx, "k1", { author: null } as never, by()));
    move("paused");
    move("running");
    expect(run().author).toEqual(author);
    create("k2");
    start("k2");
    expect(run("k2").author).toBeNull();
  });

  it("отдать в работу можно один раз и только живой конвейер", () => {
    save();
    create();
    expect(start()).toBe(true);
    expect(start()).toBe(false);
    expect(start("нет")).toBe(false);
    create("k2");
    st.port.run("UPDATE pipeline SET state = 'archived'");
    expect(start("k2")).toBe(false);
    expect(run("k2").state).toBe("backlog");
  });

  it.each([
    ["backlog", ["stopped"]],
    ["running", ["paused", "waiting_owner", "stopped", "done"]],
    ["paused", ["running", "waiting_owner", "stopped"]],
    ["waiting_owner", ["running", "paused", "stopped", "done"]],
    ["stopped", []],
    ["done", []],
  ] as const)("из «%s» можно только в %j", (from, allowed) => {
    save();
    const states: readonly RunState[] = ["backlog", "running", "paused", "waiting_owner", "stopped", "done"];
    const reached = states.filter((to) => {
      const campaign = `${from}-${to}`;
      create(campaign);
      if (from !== "backlog") {
        start(campaign);
        if (from !== "running") expect(move(from, 10, campaign)).toBe(true);
      }
      return move(to, 11, campaign);
    });
    expect(reached).toEqual(allowed);
  });

  it("срок идёт только в running: простой сдвигает его, начало не меняется; конец отмечается", () => {
    save();
    create();
    start("k1", 1000);
    const deadline = 1000 + 12 * HOUR;
    move("paused", 2000);
    expect(run()).toMatchObject({ paused_at: 2000, deadline_at: deadline });
    move("waiting_owner", 3000);
    expect(run().paused_at).toBe(2000);
    move("running", 7000);
    expect(run()).toMatchObject({ paused_at: null, deadline_at: deadline + 5000, started_at: 1000, ended_at: null });
    move("done", 9000);
    expect(run()).toMatchObject({ state: "done", ended_at: 9000 });
  });

  it("поля шага пишутся по одному; номер изменения растёт от них, карточек и запусков, ревизия — только от самой заявки", () => {
    save();
    create();
    start();
    const before = run();
    expect(write((tx) => patchRun(tx, "k1", { confirmed_stage_key: "s-first", wait_reason: "stage_ready", wait_params: { stageKey: "s-first" }, wait_since: 30 }, by()))).toBe(true);
    write((tx) => setRunStage(tx, "k1", "s-end", by()));
    expect(run()).toMatchObject({ stage_key: "s-end", confirmed_stage_key: "s-first", wait_reason: "stage_ready", wait_params: { stageKey: "s-first" }, wait_since: 30, rev: before.rev + 2 });
    const { seq, rev } = run();
    add();
    write((tx) => touchRun(tx, "k1"));
    expect([run().seq, run().rev]).toEqual([seq + 2, rev]);
    expect(write((tx) => patchRun(tx, "k1", { wait_reason: null, wait_params: null, wait_since: null }, by()))).toBe(true);
    expect(run().wait_reason).toBeNull();
    expect(write((tx) => patchRun(tx, "нет", { result: "merged" }, by()))).toBe(false);
    expect(write((tx) => patchRun(tx, "k1", {}, by()))).toBe(true);
    expect(readRuns(st.port, "running").map((r) => r.campaign_id)).toEqual(["k1"]);
    expect(readRuns(st.port, "paused")).toEqual([]);
  });
});

describe("карточки", () => {
  beforeEach(() => {
    save();
    create();
  });

  it("записывается и читается целиком, номер выдаётся по порядку; у проверяющей работы номера нет", () => {
    expect(add()).toBe(1);
    expect(add({ task_id: "v1", kind: "verify", plan_key: null, subject_task_id: "t1", step: 0 })).toBeNull();
    expect(add({ task_id: "t2", plan_key: "ui" })).toBe(2);
    expect(readCard(st.port, "t1")).toEqual(CARD);
    expect(readCard(st.port, "нет")).toBeUndefined();
    expect(readCards(st.port, "другая")).toEqual([]);
  });

  it("читаются в порядке заведения, а не по идентификатору", () => {
    for (const [task_id, plan_key] of [["t9", "c"], ["t1", "a"], ["t5", "b"]] as const) add({ task_id, plan_key });
    expect(readCards(st.port, "k1").map((card) => card.task_id)).toEqual(["t9", "t1", "t5"]);
  });

  it("поля шага, надзора и вердикта пишутся; круг идёт только вперёд", () => {
    add();
    const patch = {
      returns: 2, return_cause: { reason: "commands" }, asked_round: 1, wait_reason: "silent", wait_params: { text: "…" }, wait_since: 40,
      reminded_round: 1, relaunched_round: 1, head_branch: "card/1", head_commit: "abc", plan: { ok: true, cards: [] }, plan_round: 1,
      verdict: "fail", verdict_text: "нет теста", verdict_at: 41,
    } as const;
    expect(write((tx) => patchCard(tx, "t1", patch, by()))).toBe(true);
    write((tx) => setCardMerge(tx, "t1", { round: 1, outcome: "filter", files: ["a.bin"] }, by()));
    expect(write((tx) => setCardRound(tx, "t1", 3, by()))).toBe(true);
    expect(readCard(st.port, "t1")).toEqual({ ...CARD, ...patch, round: 3, merge: { round: 1, outcome: "filter", files: ["a.bin"] } });
    expect(write((tx) => setCardRound(tx, "t1", 2, by()))).toBe(false);
    expect(write((tx) => setCardRound(tx, "t1", 3, by()))).toBe(false);
    expect(write((tx) => setCardRound(tx, "нет", 9, by()))).toBe(false);
    expect(write((tx) => patchCard(tx, "нет", { returns: 1 }, by()))).toBe(false);
    expect(readCard(st.port, "t1")!.round).toBe(3);
  });

  it("вторая такая же карточка — отказ хранилища", () => {
    add();
    expect(() => add({ task_id: "t2" })).toThrow(SqlConstraintError);
  });
});

describe("запуски команд", () => {
  beforeEach(() => {
    save();
    create();
    add();
  });
  const KEY = { task_id: "t1", step: 0, round: 1 };
  const begin = (commit_sha = "abc", now = 50) => write((tx) => startCheck(tx, { ...KEY, run_id: null, commit_sha }, by(now)));
  const end = (outcome: "pass" | "fail", now = 60) => write((tx) => finishCheck(tx, { ...KEY, outcome }, by(now)));

  it("начат, прерванный начат заново, кончен; конченный не переписывается", () => {
    const seq = run().seq;
    expect(begin()).toBe(true);
    expect(begin("def", 55)).toBe(true);
    expect(readChecks(st.port, "k1")).toEqual([{ ...KEY, run_id: null, commit_sha: "def", started_at: 55, finished_at: null, outcome: null }]);
    expect(end("pass")).toBe(true);
    expect(end("fail", 70)).toBe(false);
    expect(begin("ghi", 80)).toBe(false);
    expect(readChecks(st.port, "k1")).toEqual([{ ...KEY, run_id: null, commit_sha: "def", started_at: 55, finished_at: 60, outcome: "pass" }]);
    expect(run().seq).toBe(seq + 3);
    expect(readChecks(st.port, "другая")).toEqual([]);
  });
});

describe("очистка записываемого текста", () => {
  /** Секрет — слово «СЕКРЕТ»: текст очищается, буквально исполняемое отклоняется. */
  const clean = () => {
    uow = createUnitOfWork(st.port, () => null, {
      text: (value) => (typeof value === "string" ? (value.replaceAll("СЕКРЕТ", "***") as typeof value) : value),
      record: (value) => JSON.parse(JSON.stringify(value).replaceAll("СЕКРЕТ", "***")) as typeof value,
      dirty: (value) => JSON.stringify(value ?? null).includes("СЕКРЕТ"),
      holds: (value) => value.includes("СЕКРЕТ"),
    });
  };
  beforeEach(() => {
    save();
    create();
    add();
    clean();
  });

  it("название, метка, «что сделать», замечание, причины и файлы конфликта очищаются", () => {
    save(EDITED, { name: "Мой СЕКРЕТ" });
    add({ task_id: "t2", plan_key: "ui", label: "СЕКРЕТ", what: "ключ СЕКРЕТ" });
    write((tx) => patchCard(tx, "t2", { verdict_text: "СЕКРЕТ", return_cause: { tail: "СЕКРЕТ" }, wait_params: { text: "СЕКРЕТ" }, wait_reason: "silent", wait_since: 1 }, by()));
    write((tx) => setCardMerge(tx, "t2", { round: 1, outcome: "conflict", files: ["СЕКРЕТ.env"] }, by()));
    expect(readPipeline(st.port, "p1")!.name).toBe("Мой ***");
    expect(readCard(st.port, "t2")).toMatchObject({ label: "***", what: "ключ ***", verdict_text: "***", return_cause: { tail: "***" }, wait_params: { text: "***" }, merge: { files: ["***.env"] } });
  });

  it.each([
    ["тело версии", () => save({ ...DEFINITION, stages: [{ ...stage, title: "СЕКРЕТ" }, owner] })],
    ["команды", () => add({ task_id: "t2", plan_key: "ui", commands: ["curl -H СЕКРЕТ"] })],
    ["ключ плана", () => add({ task_id: "t2", plan_key: "СЕКРЕТ" })],
    ["разобранный план", () => write((tx) => patchCard(tx, "t1", { plan: { cards: ["СЕКРЕТ"] } }, by()))],
    ["ветка карточки", () => write((tx) => patchCard(tx, "t1", { head_branch: "СЕКРЕТ" }, by()))],
    ["автор коммитов", () => write((tx) => startRun(tx, "k1", by(), { name: "СЕКРЕТ", email: "a@example.invalid" }))],
  ])("%s с секретом — отказ, а не подмена", (_name, attempt) => {
    expect(() => attempt()).toThrow();
    expect(readCard(st.port, "t2")).toBeUndefined();
    expect(readPipeline(st.port, "p1")!.head_version).toBe(1);
    expect(readCard(st.port, "t1")).toEqual(CARD);
  });
});

describe("«Продолжить» после стадии под настоящей очисткой", () => {
  it("название подтверждаемой стадии не принимается за секретный ключ", () => {
    save();
    create();
    start();
    uow = createUnitOfWork(st.port, () => null, createSanitizer(() => []));
    write((tx) => {
      setRunState(tx, "k1", "waiting_owner", by());
      patchRun(tx, "k1", { wait_reason: "stage_ready", wait_params: { stageKey: "s-first" }, wait_since: 10 }, by());
    });
    expect(run()).toMatchObject({ wait_reason: "stage_ready", wait_params: { stageKey: "s-first" } });
  });
});
