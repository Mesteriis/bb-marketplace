// P3D-10 (3), (8): наблюдения хоста читаются до команды и живут в ячейке только на время своего `execute`. База и миграции
// настоящие; приложение и порты хоста — двойники.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedAssignedTask, seedLaunchWorld, seedRevision } from "../../../tests/support/launch-world.ts";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import { addCard, createRun, saveVersion } from "../../core/orchestration/pipeline/store.ts";
import { newProjectPipeline } from "../../core/orchestration/pipeline/builtin-new-project.ts";
import type { Application } from "../../core/application/execute.ts";
import type { Result } from "../../core/application/result.ts";
import type { ProvidersPort } from "../../core/ports/index.ts";
import { createLaunchPrepare, type LaunchHostPorts } from "./launch-prepare.ts";

let k: Kit;
let reads: string[];

beforeEach(() => {
  k = createOpsKit();
  const done = k.uow.run((tx) => {
    seedLaunchWorld(tx);
    seedRevision(tx, { id: "pr2", set: { "model.provider_id": "codex", "model.model_id": "gpt-x" } });
    seedAssignedTask(tx, { task: "t2", assignment: "as2", host: "h2", revision: "pr2" });
  });
  if (!done.ok) throw new Error(done.error.code);
  reads = [];
});
afterEach(() => k.close());

const PROVIDERS: Pick<ProvidersPort, "listModels" | "checkExecutablePresent"> = {
  listModels: async (providerId) => (reads.push(`models:${providerId}`), { ok: true, value: providerId === "codex" ? ["gpt-x"] : ["claude-sonnet-5-5"] }),
  checkExecutablePresent: async (providerId, hostId) => (reads.push(`executable:${providerId}:${hostId}`), { ok: true, value: true }),
};
const SKILLS = { listSkills: async () => ({ ok: true as const, value: [] }) } as unknown as LaunchHostPorts["skills"];
const ANSWER = { status: "ok" } as unknown as Result;

/** Приложение-двойник запоминает, какую ячейку видела каждая команда. */
function prepared(ports: LaunchHostPorts = { providers: PROVIDERS, skills: SKILLS }, execute?: () => Result) {
  const prepare = createLaunchPrepare({ createPorts: () => ports });
  const seen: unknown[] = [];
  const application: Application = {
    execute: (raw, evidence) => (seen.push({ raw, evidence, cell: prepare.observations() }), execute === undefined ? ANSWER : execute()),
  };
  prepare.transports({ bb: { sdk: {} as never }, application, storage: { uow: k.uow } });
  return { prepare, seen };
}
/** Назначению `t1` — ревизия `pr3` с одной привязкой `sb1` на навык хоста `reg-2`. */
function giveSkill() {
  const done = k.uow.run((tx) => {
    seedRevision(tx, { id: "pr3", set: { skills: ["sb1"] } });
    tx.run("UPDATE assignment SET profile_revision_id = 'pr3' WHERE id = 'as1'");
    tx.run("INSERT INTO skill_binding (id, name, source_json, tree_hash, mode, delivery, body_json, created_at, updated_at, created_by) VALUES ('sb1', 'н', '{}', ?, 'mandatory', 'snapshot_inline', ?, 1, 1, 'seed')",
      ["a".repeat(64), JSON.stringify({ id: "sb1", source: { kind: "bb_user", registration_id: "reg-2" } })]);
  });
  expect(done).toMatchObject({ ok: true });
}
const command = (task: string, id = "c1") => ({ command_id: id, name: "attempt.start", scope: { task }, payload: {} });
const EVIDENCE = { channel: "rpc" } as never;
const T1 = {
  hostId: "h1", providerId: "claude-code", modelId: "claude-sonnet-5-5", models: ["claude-sonnet-5-5"], executablePresent: true, catalog: [],
};
const T2 = { hostId: "h2", providerId: "codex", modelId: "gpt-x", models: ["gpt-x"], executablePresent: true, catalog: [] };

describe("подготовка пуска", () => {
  it("читает источники для host и модели назначения, отдаёт их только этой команде и снимает после", async () => {
    const { prepare, seen } = prepared();
    expect(await prepare.execute(command("t1"), EVIDENCE)).toBe(ANSWER);
    expect(seen).toEqual([{ raw: command("t1"), evidence: EVIDENCE, cell: T1 }]);
    expect(reads).toEqual(["models:claude-code", "executable:claude-code:h1"]);
    expect(prepare.observations()).toBeUndefined();
  });

  it("две команды подряд и внахлёст: каждая видит свои наблюдения", async () => {
    const { prepare, seen } = prepared();
    await Promise.all([prepare.execute(command("t1", "a"), EVIDENCE), prepare.execute(command("t2", "b"), EVIDENCE)]);
    expect(seen.map((entry) => (entry as { cell: unknown }).cell)).toEqual([T1, T2]);
  });

  it("исключение из execute ячейку не оставляет", async () => {
    const { prepare } = prepared(undefined, () => { throw new Error("x"); });
    await expect(prepare.execute(command("t1"), EVIDENCE)).rejects.toThrow("x");
    expect(prepare.observations()).toBeUndefined();
  });

  it("источник не ответил или бросил — в ячейке null, а не пустой список", async () => {
    giveSkill();
    const { prepare, seen } = prepared({
      providers: {
        listModels: async () => ({ ok: false, error: { code: "AdapterUnavailable", message: "x" } }) as never,
        checkExecutablePresent: async () => { throw new Error("путь /Users/x"); },
      },
      skills: { listSkills: async () => ({ ok: false, error: { code: "AdapterUnavailable", message: "x" } }) } as never,
    });
    await prepare.execute(command("t1"), EVIDENCE);
    expect((seen[0] as { cell: unknown }).cell).toEqual({ ...T1, models: null, executablePresent: null, catalog: null, skillRefs: ["sb1"] });
  });

  it.each<[string, unknown]>([
    ["задачи нет", command("t9")], ["без области", { name: "attempt.start" }], ["не объект", "x"],
    ["другая команда", { ...command("t1"), name: "task.create" }],
  ])("%s: команда исполняется без ячейки и без чтений хоста", async (_name, raw) => {
    const { prepare, seen } = prepared();
    await prepare.execute(raw, EVIDENCE);
    expect(seen).toEqual([{ raw, evidence: EVIDENCE, cell: undefined }]);
    expect(reads).toEqual([]);
  });

  // T1523: на BB с сотнями навыков чтение всего каталога держит «Запустить» минутами.
  /** `bb.sdk` хоста с тремя навыками: каждое обращение к навыкам записано. */
  function skillsHost() {
    const asked: string[] = [];
    const sdk = {
      providers: { models: async () => ({ models: [{ model: "claude-sonnet-5-5" }], modelLoadError: null }) },
      hosts: { providerCliStatus: async () => ({ "claude-code": { installed: true } }) },
      skills: {
        list: async () => (asked.push("list"), { skills: ["reg-1", "reg-2", "reg-3"].map((id) => ({ id, name: `навык ${id}` })) }),
        listFiles: async ({ skillId }: { skillId: string }) => (asked.push(`files:${skillId}`), { files: ["SKILL.md"], truncated: false }),
        getContent: async ({ skillId, path }: { skillId: string; path: string }) => (asked.push(`content:${skillId}:${path}`), { content: "# Навык" }),
      },
    };
    return { asked, sdk };
  }
  /** Настоящие порты хоста участка: от `bb.sdk` до ячейки. */
  async function launchCell(sdk: object) {
    const prepare = createLaunchPrepare();
    const cells: unknown[] = [];
    const application: Application = { execute: () => (cells.push(prepare.observations()), ANSWER) };
    prepare.transports({ bb: { sdk: sdk as never }, application, storage: { uow: k.uow } });
    await prepare.execute(command("t1"), EVIDENCE);
    return cells[0] as { catalog: { sources: { id: string }[] }[] | null; skillRefs?: string[] };
  }

  it("у ревизии нет навыков — к skills ни одного обращения, источник честно пуст", async () => {
    const { asked, sdk } = skillsHost();
    const cell = await launchCell(sdk);
    expect(asked).toEqual([]);
    expect(cell.catalog).toEqual([]);
  });

  it("у ревизии есть привязки — читаются только привязанные навыки", async () => {
    giveSkill();
    const { asked, sdk } = skillsHost();
    const cell = await launchCell(sdk);
    expect(asked).toEqual(["list", "files:reg-2", "files:reg-2", "content:reg-2:SKILL.md"]);
    expect(cell.catalog?.map((entry) => entry.sources.map((source) => source.id))).toEqual([["reg-2"]]);
    expect(cell.skillRefs).toEqual(["sb1"]);
  });

  it("до запуска участка команда не исполняется", async () => {
    await expect(createLaunchPrepare().execute(command("t1"), EVIDENCE)).rejects.toThrow("launch_prepare_not_started");
  });
});

function cardsWithCommands() {
  const inserted = k.uow.run(tx => {
    const by = { actor: "seed", now: 1 };
    const { definition } = newProjectPipeline(() => ({ provider_id: "codex", model_id: "gpt-x" }));
    saveVersion(tx, { id: "p", name: "Проба", definition, base_version: 0 }, by);
    createRun(tx, { campaign_id: "c1", pipeline_id: "p", branch: "imperium/c1" }, by);
    for (const id of ["t1", "t2"]) addCard(tx, { task_id: id, campaign_id: "c1", stage_key: "build", kind: "work",
      plan_key: id, role: null, label: null, what: null, commands: ["go test ./..."], subject_task_id: null, step: null, round: 1 }, by);
  });
  if (!inserted.ok) throw new Error(JSON.stringify(inserted.error));
}

it("первые пуски ждут установку обёртки, если она успевает", async () => {
  cardsWithCommands();
  const install = vi.fn(async () => {
    await new Promise(done => setTimeout(done, 60));
    return "'/машина/imperium-check'";
  });
  const prepare = createLaunchPrepare({
    createPorts: () => ({ providers: PROVIDERS, skills: SKILLS }), installChecker: install, checkerWaitMs: 2000,
  });
  const commands: (string | undefined)[] = [];
  prepare.transports({ bb: { sdk: {} as never }, storage: { uow: k.uow },
    application: { execute: () => (commands.push(prepare.checker("t2", "h2")), ANSWER) } });
  await Promise.all([prepare.execute(command("t2"), EVIDENCE), prepare.execute(command("t2"), EVIDENCE)]);
  expect(commands).toEqual(["'/машина/imperium-check'", "'/машина/imperium-check'"]);
  expect(install).toHaveBeenCalledOnce();
});

it("зависшую установку ждёт только до срока, берёт обёртку машины назначения и после отказа пускает без неё", async () => {
  cardsWithCommands();
  const started: string[] = [];
  let installed!: (command: string | null) => void;
  const remote = new Promise<string | null>(resolve => { installed = resolve; });
  const prepare = createLaunchPrepare({
    createPorts: () => ({ providers: PROVIDERS, skills: SKILLS }),
    installChecker: (_sdk, hostId) => {
      started.push(hostId);
      return hostId === "h2" ? remote : Promise.reject(new Error("worker недоступен"));
    },
    checkerWaitMs: 20,
  });
  const commands: (string | undefined)[] = [];
  prepare.transports({ bb: { sdk: {} as never }, storage: { uow: k.uow },
    application: { execute: () => {
      const host = prepare.observations()?.hostId;
      commands.push(prepare.checker(host === "h1" ? "t1" : "t2", host ?? ""));
      return ANSWER;
    } },
  });
  expect(await prepare.execute(command("t2"), EVIDENCE)).toBe(ANSWER);
  expect(started).toEqual(["h2"]);
  expect(commands).toEqual([undefined]);
  installed("'/удалённая машина/imperium-check'");
  await remote;
  expect(await prepare.execute(command("t2"), EVIDENCE)).toBe(ANSWER);
  expect(await prepare.execute(command("t1"), EVIDENCE)).toBe(ANSWER);
  expect(commands).toEqual([undefined, "'/удалённая машина/imperium-check'", undefined]);
  expect(started).toEqual(["h2", "h1"]);
});
