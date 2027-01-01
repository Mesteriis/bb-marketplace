import { wholeOfferState } from "./whole-check.ts";
import { deleteProjectMap } from "../../storage/project-map.ts";
// К6 (T1575, design.md §2): итог заявки пишет код — файл в ветке заявки, который владелец читает до «Принять и влить».
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedLaunchWorld } from "../../../../tests/support/launch-world.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { reported } from "../../../../tests/support/reported.ts";
import { keepStripped } from "../../storage/skipped-paths.ts";
import { discussionReport } from "./reports.ts";
import { resultFile } from "./result-file.ts";
import { newProjectPipeline } from "./builtin-new-project.ts";
import { addCard, createRun, patchCard, readRun, readVersion, saveVersion, startRun, type NewCard } from "./store.ts";
import type { VerifyStep } from "./types.ts";

const MODEL = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };
const agent = (key: string, title: string) => ({
  key, title, kind: "agent" as const, roles: [{ role: "role-dev", model: MODEL }], permissionMode: "full" as const, parallel: 1, verify: [], waitOwner: false, returns: 3, cardMinutes: 60,
});
const definition = (produces?: string, verify: VerifyStep[] = []) => ({
  stages: [agent("need", "Требования"), { ...agent("build", "Исполнение"), verify }, { key: "own", title: "Приёмка", kind: "owner" as const, ...(produces === undefined ? {} : { produces }) }],
  limits: { cards: 10, runHours: 12 },
});

let st: TestStorage;
let uow: UnitOfWork;
const run = <T>(fn: (tx: Tx) => T): T => {
  const done = uow.run(fn);
  if (!done.ok) throw new Error(`${done.error.code}/${done.error.reason}`);
  return done.value;
};
const by = { actor: "pipeline", now: 1 };

const report = (tx: Tx, taskId: string, result: string, summary: string, seq: number) => reported(tx, taskId, result, summary, seq);

/** Карточка заявки с принятой (или нет) задачей. */
function card(id: string, over: Partial<NewCard>, title: string, phase = "accepted") {
  run((tx) => {
    tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, ?, 'runnable', 1, 1, 1, 'pipeline')", [id, title, phase]);
    addCard(tx, { task_id: id, campaign_id: "c1", stage_key: "build", kind: "work", plan_key: id, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1, ...over }, by);
  });
}
const file = () => resultFile(st.port, readRun(st.port, "c1")!, readVersion(st.port, "p", 1)!);
const seeded = (produces?: string, verify?: VerifyStep[]) => run((tx) => {
  tx.run("UPDATE campaign SET title = 'Заявка' WHERE id = 'c1'");
  expect(saveVersion(tx, { id: "p", name: "Проба", definition: definition(produces, verify), base_version: 0 }, by)).toMatchObject({ ok: true });
  createRun(tx, { campaign_id: "c1", pipeline_id: "p", branch: "imperium/c1" }, by);
  startRun(tx, "c1", by, null);
});

beforeEach(() => {
  st = createTestStorage();
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok) throw new Error("migrations");
  uow = createUnitOfWork(st.port, () => null);
  run(seedLaunchWorld);
});
afterEach(() => st.close());

function discussion() {
  const built = newProjectPipeline(() => MODEL);
  run((tx) => {
    expect(saveVersion(tx, { id: "p", name: "Проба", definition: built.definition, base_version: 0 }, by)).toMatchObject({ ok: true });
    createRun(tx, { campaign_id: "c1", pipeline_id: "p", branch: "imperium/c1" }, by);
    startRun(tx, "c1", by, null);
  });
  return built.definition.stages[6]!.key;
}

it("возражения уточняются только по исходным номерам и не становятся вердиктом", () => {
  const stage_key = discussion();
  card("o1", { stage_key, round: 1 }, "Обсуждение");
  card("o2", { stage_key, round: 2 }, "Обсуждение");
  run((tx) => {
    report(tx, "o1", "pass", "1. Риск миграции\n3. Цена поддержки\n4. Лишнее возражение", 1);
    report(tx, "o2", "pass", "1. Миграция нужна поэтапно\n2. Новый номер не годится", 2);
  });
  expect(file().text).toContain("## Возражения оппонента\n\n- №1 — Миграция нужна поэтапно\n- №3 — Цена поддержки\n");
  expect(file().text).not.toMatch(/Риск миграции|Лишнее возражение|Новый номер|вердикт/);
});

it("сбой оппонента оставляет в итоге отметку об отсутствии мнения", () => {
  const stage_key = discussion();
  card("o1", { stage_key }, "Обсуждение", "cancelled");
  expect(file().text).toContain("## Возражения оппонента\n\nМнения нет.\n");
});

it("пустой ход и отказ расходуют оба раунда", () => {
  const stage_key = discussion();
  card("o1", { stage_key, round: 1 }, "Обсуждение", "cancelled");
  card("o2", { stage_key, round: 2 }, "Обсуждение", "accepted");
  run((tx) => report(tx, "o2", "pass", "", 2));
  expect(discussionReport(st.port, "c1", stage_key)).toEqual({ rounds: 2, objections: [] });
});

describe("итог заявки", () => {
  it("по стадиям: принятые карточки, их команды, возвраты и замечания проверяющих", () => {
    seeded();
    card("k1", { stage_key: "need", plan_key: null }, "Требования");
    card("k2", { commands: ["go test ./...", "go vet ./..."] }, "Модель");
    card("v1", { kind: "verify", plan_key: null, subject_task_id: "k2", step: 0 }, "Проверка");
    card("k3", {}, "Отменённая", "cancelled");
    card("k4", { kind: "summary", stage_key: "own", plan_key: null }, "Приёмка", "inbox");
    run((tx) => {
      patchCard(tx, "k2", { returns: 2 }, by);
      patchCard(tx, "v1", { verdict: "pass", verdict_text: "Замечаний нет", verdict_at: 2 }, by);
    });
    expect(file()).toEqual({
      path: "docs/imperium/c1/RESULT.md",
      text: [
        "# Итог заявки «Заявка»", "", "Ветка: `imperium/c1`. Текст заявки: `docs/imperium/c1/request.md`.", "",
        "## Требования", "", "- Требования (№1)", "",
        "## Исполнение", "", "- Модель (№2), возвратов: 2", "  - команды проверки: `go test ./...`, `go vet ./...`", "  - проверяющая: Замечаний нет", "",
      ].join("\n"),
    });
  });

  it("не проверенное автором — отдельным разделом, по последнему отчёту нынешней попытки", () => {
    seeded();
    card("k1", {}, "Браузер");
    card("k2", {}, "Модель");
    run((tx) => {
      report(tx, "k1", "inconclusive", "Браузера нет:\nширину 360 не смотрел", 1);
      report(tx, "k2", "inconclusive", "старое", 2);
      report(tx, "k2", "pass", "Сделано", 3);
    });
    expect(file().text.slice(file().text.indexOf("## Не проверено"))).toBe("## Не проверено\n\n- Браузер (№1): Браузера нет: ширину 360 не смотрел\n");
  });

  it("всё проверено — раздела нет", () => {
    seeded();
    card("k1", {}, "Модель");
    expect(file().text).not.toContain("Не проверено");
  });

  it("объясняет пропуски измерения Python и Go в итоговом файле", () => {
    seeded(undefined, [{ kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: {} }]);
    card("k1", {}, "Разбор");
    const report = {
      base: "1111111111111111111111111111111111111111", head: "2222222222222222222222222222222222222222",
      mode: "no-regression", policy: "pipeline", measured: [], findings: [], blocked: [],
      status: "unmeasured", unmeasuredFiles: 2,
      unmeasured: [
        { language: "python", metric: "complexity", files: 1, reason: "tool_version" },
        { language: "go", metric: "govet", files: 1, reason: "excluded" },
      ],
    };
    run((tx) => tx.run(
      "INSERT INTO pipeline_check (task_id, step, round, commit_sha, started_at, finished_at, outcome, report_json, created_at, updated_at, created_by) VALUES ('k1', 0, 1, ?, 1, 2, 'pass', ?, 1, 2, 'pipeline')",
      [report.head, JSON.stringify(report)],
    ));
    expect(file().text).toContain("Не измерено: python, сложность, 1 файл(ов) — Файл не разобран: в нём ошибка или нужна более новая версия инструмента");
    expect(file().text).toContain("Не измерено: go, замечаний go vet, 1 файл(ов) — исключён из проверки");
    expect(file().text).toContain("Качество не измерено: 2 файла");
  });

  it("путь берётся из стадии приёмки", () => {
    seeded("отчёты/{run}.md");
    expect(file().path).toBe("отчёты/c1.md");
  });

  it("называет снятые служебные папки машины — по карточкам, все круги", () => {
    seeded();
    card("k1", {}, "Модель");
    card("k2", {}, "Окно");
    run((tx) => {
      keepStripped(tx, "k1", [".zed/"], 1);
      keepStripped(tx, "k1", [".serena/", ".zed/"], 2);
    });
    expect(file().text).toContain("## Служебное машины, не взятое в ветку\n\n- Модель (№1): .serena/, .zed/\n");
    expect(file().text).not.toContain("Окно (№2):");
  });

  it("снимать было нечего — раздела нет", () => {
    seeded();
    card("k1", {}, "Модель");
    expect(file().text).not.toContain("Служебное машины");
  });
});

it("называет в итоге удалённую карту и снятое предложение схемы", () => {
  seeded();
  run(tx => {
    tx.run("INSERT OR IGNORE INTO project(id,name,created_at,updated_at,created_by) VALUES ('p1','Стенд',1,1,'seed')");
    tx.run("INSERT INTO project_scheme_proposal(campaign_id,project_id,base_json,scheme_json,updated_at) VALUES ('c1','p1','{}','{}',1)");
    tx.run("UPDATE pipeline_run SET state='waiting_owner',wait_reason='result_ready',wait_params_json='{}',wait_since=1 WHERE campaign_id='c1'");
    deleteProjectMap(tx, "p1");
  });
  expect(wholeOfferState(st.port, readRun(st.port, "c1")!)).toBe("stale");
  expect(file().text).toContain("## Сверка архитектурной схемы\n\n- Предложение схемы снято, потому что карта проекта удалена. Заявка продолжена без схемы.");
});
