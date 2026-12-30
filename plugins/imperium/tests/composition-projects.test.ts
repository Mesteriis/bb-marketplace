// P3B-09, проверки (22)–(26), (28): серверная обёртка из настоящей композиции — сбор фактов до команды, ячейка снимка и
// канал. Транзакция настоящая, источник фактов подставной. (16), (21): поиск по исходникам.
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { composeApplication } from "../src/composition/application.ts";
import { composeProjects, projectsSection } from "../src/composition/projects.ts";
import type { Application } from "../src/core/application/execute.ts";
import { createOperationRegistry } from "../src/core/application/registry.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import type { RepoFacts } from "../src/core/application/projects/repo-facts.ts";
import { repoFactsContract } from "../src/adapters/bb/projects-repo-facts-host.ts";
import type { RepoFactsBb } from "../src/adapters/bb/projects-repo-facts.ts";
import { createOpsKit, OPEN_LAYERS, type Kit, forged, literalSubject } from "./support/ops-kit.ts";
import { bbOfSource } from "./support/p3c-repo-facts.ts";
import { facts, fakeSource, NODE, OTHER_ROOT, ROOT } from "./support/projects-kit.ts";

// Отпечатки репозиториев с одним корнем `1` × 40 и `2` × 40.
const F1 = "81c77a46869b0d48c3b4b433588549185b2e51a8e8b69bf3288c7ffb208ae3f5";

let kits: Kit[] = [];
afterEach(() => {
  for (const k of kits.splice(0)) k.close();
});

function build(over: (bb: RepoFactsBb) => RepoFactsBb = (bb) => bb) {
  const base = createOpsKit();
  kits.push(base);
  const source = fakeSource();
  let id = 0;
  const composed = composeApplication({
    uow: base.uow, originNodeId: NODE, now: () => base.clock.now,
    newId: () => `01930000-0000-7000-a000-${String(++id).padStart(12, "0")}`, reportPersistFailure: () => undefined,
    boundary: base.subjects.boundary, ownerProof: base.subjects.ownerProof,
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" as const, profileId: "p" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  });
  const fault = { armed: false };
  const application: Application = {
    execute: (raw, subject) => {
      if (fault.armed) throw new Error("сбой execute");
      return composed.application.execute(raw, subject);
    },
  };
  const projects = composeProjects({
    registerOperation: composed.registerOperation, nodeId: NODE, uow: base.uow, application, boundary: base.subjects.boundary,
    bb: over(bbOfSource(source, NODE)),
  });
  composed.ready();
  let n = 0;
  const envelope = (over: Record<string, unknown> = {}) => ({
    command_id: `01930000-0000-7000-b000-${String(++n).padStart(12, "0")}`, name: "project.bind", scope: {},
    payload: { new_project_name: "web", node_id: NODE, bb_project_id: "bb-web" }, expected_rev: 0, issued_at: 1, correlation_id: "c",
    ...over,
  });
  const signed = (command: ReturnType<typeof envelope>) => base.subjects.rpc(base.subjects.proof(command as never));
  const rows = <T>(sql: string) => base.st.port.all(sql) as T[];
  const state = () => ({
    bindings: rows("SELECT repo_identity_hash FROM project_binding").length, events: rows("SELECT seq FROM event").length,
    commands: rows("SELECT command_id FROM command_log").length,
  });
  return { base, source, fault, projects, direct: composed.application, envelope, signed, rows, state };
}

/** Ответы источника по очереди вызовов, каждый отпускается отдельно. */
function held(source: ReturnType<typeof fakeSource>) {
  const release: ((value: RepoFacts) => void)[] = [];
  source.answer = () => new Promise<RepoFacts>((resolve) => release.push(resolve));
  return release;
}

describe("(22): два параллельных обращения", () => {
  it("один command_id: отпечаток от ответившего раньше, первый получает его сохранённый ответ", async () => {
    const k = build();
    const release = held(k.source);
    const command = k.envelope();
    const first = k.projects.bind(command, k.signed(command));
    const second = k.projects.bind(command, k.signed(command));
    await vi.waitFor(() => expect(release).toHaveLength(2));
    release[1]!(facts({ roots: [OTHER_ROOT] }));
    const done = await second;
    release[0]!(facts({ roots: [ROOT] }));
    expect(await first).toEqual(done);
    expect(done.status).toBe("ok");
    expect(k.state()).toEqual({ bindings: 1, events: 1, commands: 1 });
    expect(k.rows<{ repo_identity_hash: string }>("SELECT repo_identity_hash FROM project_binding")[0]!.repo_identity_hash).not.toBe(F1);
  });

  it("разные тела под одним command_id: первый получает command_id_reused", async () => {
    const k = build();
    const release = held(k.source);
    const command = k.envelope();
    const other = { ...command, payload: { new_project_name: "other", node_id: NODE, bb_project_id: "bb-web" } };
    const first = k.projects.bind(command, k.signed(command));
    const second = k.projects.bind(other, k.signed(other));
    await vi.waitFor(() => expect(release).toHaveLength(2));
    release[1]!(facts({ roots: [OTHER_ROOT] }));
    expect((await second).status).toBe("ok");
    release[0]!(facts());
    expect((await first).error?.code).toBe("command_id_reused");
    expect(k.state()).toEqual({ bindings: 1, events: 1, commands: 1 });
  });
});

describe("(23): прямой вызов во время сбора", () => {
  it("снимка не получает и не записывается; сбор затем завершается привязкой", async () => {
    const k = build();
    const release = held(k.source);
    const command = k.envelope();
    const waiting = k.projects.bind(command, k.signed(command));
    await vi.waitFor(() => expect(release).toHaveLength(1));
    const direct = k.direct.execute(command, k.signed(command));
    expect([direct.error?.code, direct.error?.retryable]).toEqual(["repo_facts_unavailable", true]);
    expect(k.state()).toEqual({ bindings: 0, events: 0, commands: 0 });
    release[0]!(facts());
    expect((await waiting).status).toBe("ok");
    expect(k.state()).toEqual({ bindings: 1, events: 1, commands: 1 });
  });
});

describe("(24): канал", () => {
  it.each([
    ["инструмент", (k: ReturnType<typeof build>) => k.base.subjects.tool("th-1")],
    ["CLI", (k: ReturnType<typeof build>) => k.base.subjects.cli()],
    ["автоматизация", (k: ReturnType<typeof build>) => k.base.subjects.automation("scheduler")],
    ["копия свидетельства панели", (k: ReturnType<typeof build>) => forged(k.base.subjects.rpc())[0]![1]],
    ["литерал субъекта", () => literalSubject({ kind: "user", id: "owner", via: "ui", assurance: "A2" })],
  ])("%s: источник не опрашивается", async (_name, evidence) => {
    const k = build();
    const result = await k.projects.bind(k.envelope(), evidence(k));
    expect(result.status).toBe("rejected");
    expect([k.source.requests.length, k.state().bindings, k.state().events]).toEqual([0, 0, 0]);
  });

  it.each([
    ["не конверт", "строка"],
    ["тело с лишним полем", { payload: { new_project_name: "web", node_id: NODE, bb_project_id: "bb-web", source_ref: "x" } }],
    ["тело без узла", { payload: { new_project_name: "web", bb_project_id: "bb-web" } }],
    ["другая операция", { name: "project.unbind", payload: { binding_id: "b" } }],
    ["без command_id", { command_id: undefined }],
  ])("%s: сразу в execute, без источника", async (_name, over) => {
    const k = build();
    const raw = typeof over === "string" ? over : k.envelope(over as never);
    const result = await k.projects.bind(raw, k.base.subjects.rpc());
    expect(result.status).toBe("rejected");
    expect(k.source.requests).toHaveLength(0);
  });
});

describe("(iv): что получает источник", () => {
  it("узел и проект BB из тела; у существующего проекта — опорный коммит якоря", async () => {
    const k = build();
    const command = k.envelope();
    const first = await k.projects.bind(command, k.signed(command));
    const project = first.entity_refs.find((r) => r.type === "project")!.id;
    const next = k.envelope({ scope: { project }, payload: { project_id: project, node_id: NODE, bb_project_id: "bb-two" }, expected_rev: 1 });
    k.source.answer = () => undefined;
    await k.projects.bind(next, k.signed(next));
    expect(k.source.requests).toEqual([
      { nodeId: NODE, bbProjectId: "bb-web" }, { nodeId: NODE, bbProjectId: "bb-two", anchorCommit: "c".repeat(40) },
    ]);
  });

  it("проекта нет — отказ без опроса источника", async () => {
    const k = build();
    const command = k.envelope({ scope: { project: "p-none" }, payload: { project_id: "p-none", node_id: NODE, bb_project_id: "bb-web" } });
    expect((await k.projects.bind(command, k.signed(command))).error?.code).toBe("project_not_found");
    expect(k.source.requests).toHaveLength(0);
  });
});

describe("(25): повтор при недоступном источнике", () => {
  it("сохранённый ответ, источник не вызывается, строк и событий не прибавилось", async () => {
    const k = build();
    const command = k.envelope();
    const first = await k.projects.bind(command, k.signed(command));
    k.source.answer = () => Promise.reject(new Error("недоступен"));
    const calls = k.source.requests.length;
    const before = k.state();
    expect(await k.projects.bind(command, k.signed(command))).toEqual(first);
    expect([k.source.requests.length, k.state()]).toEqual([calls, before]);
  });
});

describe("(26): ячейка снимается на всех выходах", () => {
  const after = (k: ReturnType<typeof build>, command: ReturnType<ReturnType<typeof build>["envelope"]>) =>
    k.direct.execute(command, k.signed(command)).error?.code;

  it("после отказа права до обработчика", async () => {
    const k = build();
    const command = k.envelope();
    const foreign = k.base.subjects.rpc(k.base.subjects.proof(k.envelope() as never));
    expect((await k.projects.bind(command, foreign)).error?.code).toBe("permission_denied");
    expect(after(k, command)).toBe("repo_facts_unavailable");
  });

  it("после отказа обработчика, не дошедшего до снимка", async () => {
    const k = build();
    const command = k.envelope({ expected_rev: 3 });
    expect((await k.projects.bind(command, k.signed(command))).error?.code).toBe("rev_conflict");
    const fixed = { ...command, expected_rev: 0 };
    expect(after(k, fixed)).toBe("repo_facts_unavailable");
  });

  it("после исключения из execute", async () => {
    const k = build();
    const command = k.envelope();
    k.fault.armed = true;
    await expect(k.projects.bind(command, k.signed(command))).rejects.toThrow("сбой execute");
    k.fault.armed = false;
    expect(after(k, command)).toBe("repo_facts_unavailable");
    expect(k.state().bindings).toBe(0);
  });

  it("после раннего повтора: снимок параллельного вызова не остаётся", async () => {
    const k = build();
    const release = held(k.source);
    const command = k.envelope();
    const first = k.projects.bind(command, k.signed(command));
    const second = k.projects.bind(command, k.signed(command));
    await vi.waitFor(() => expect(release).toHaveLength(2));
    release[0]!(facts());
    await first;
    release[1]!(facts({ roots: [OTHER_ROOT] }));
    await second;
    // Всё, что держало бы прямой вызов до снимка, убрано: остаётся только ячейка.
    for (const table of ["command_log", "approval", "project_binding", "project"]) k.base.st.port.run(`DELETE FROM ${table}`);
    expect(after(k, command)).toBe("repo_facts_unavailable");
  });
});

describe("(28): сквозной пример с подтверждённым владельцем", () => {
  it("привязка принята; чужое и отозванное подтверждение отклонены; повтор — сохранённый ответ", async () => {
    const k = build();
    const command = k.envelope();
    const foreign = k.base.subjects.rpc(k.base.subjects.proof(k.envelope() as never));
    expect((await k.projects.bind(command, foreign)).error?.code).toBe("permission_denied");
    expect(k.state().bindings).toBe(0);
    const accepted = await k.projects.bind(command, k.signed(command));
    expect(accepted.status).toBe("ok");
    k.base.st.port.run("UPDATE owner_credential SET revoked_at = 1");
    const next = k.envelope({ payload: { new_project_name: "two", node_id: NODE, bb_project_id: "bb-two" } });
    expect((await k.projects.bind(next, k.signed(next))).error?.code).toBe("permission_denied");
    expect(k.state().bindings).toBe(1);
    expect(await k.projects.bind(command, k.signed(command))).toEqual(accepted);
  });
});

describe("P3C-09 (23): происхождение источника", () => {
  it("рабочая композиция вызывает host двойника bb ровно с контрактом карточки", async () => {
    const seen: unknown[] = [];
    const k = build((bb) => ({
      ...bb,
      hosts: {
        experimental_client: ((args: { contract: unknown }) => {
          const client = bb.hosts.experimental_client(args as never) as unknown as { call: (...a: unknown[]) => Promise<unknown> };
          return { call: (...call: unknown[]) => (seen.push([args.contract, ...call]), client.call(...call)) };
        }) as never,
      },
    }));
    const command = k.envelope();
    expect((await k.projects.bind(command, k.signed(command))).status).toBe("ok");
    expect(seen).toEqual([[repoFactsContract, "collectRepoFacts", { path: "/srv/bb-web" }, { hostId: "host-own", timeoutMs: 30_000 }]]);
  });

  it("без host-части привязка — repo_facts_unavailable", async () => {
    const k = build((bb) => ({ ...bb, hosts: { experimental_client: (() => { throw new Error("host-часть не подключена"); }) as never } }));
    const command = k.envelope();
    expect((await k.projects.bind(command, k.signed(command))).error).toMatchObject({ code: "repo_facts_unavailable", params: { reason: "host_no_answer" } });
    expect(k.state().bindings).toBe(0);
  });
});

describe("P3C-09b: участок корня и composeProjects на одном реестре", () => {
  it("второе подключение project.bind отвергается — P3C-06 заменяет участок, а не ставит обёртку рядом", () => {
    const k = build();
    const { registerOperation } = createOperationRegistry();
    composeProjects({
      registerOperation, nodeId: NODE, uow: k.base.uow, application: k.direct, boundary: k.base.subjects.boundary, bb: bbOfSource(k.source, NODE),
    });
    // Участку от хранилища нужен только узел из `meta`.
    const storage = { uow: { read: () => ({ ok: true, value: { nodeId: NODE } }) } };
    const again = () => projectsSection.operations({ registerOperation, storage } as never);
    expect(again).toThrow("Операция «project.bind» уже зарегистрирована.");
  });
});

const SRC = new URL("../src/", import.meta.url);
const sources = (): [string, string][] => (readdirSync(SRC, { recursive: true }) as string[])
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .map((file) => [file, readFileSync(new URL(file, SRC), "utf8")]);

describe("(16), (21): поиск по исходникам", () => {
  it("в project и project_binding пишет только обработчик операций проекта", () => {
    const writes = /(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE(\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+["`]?project(_binding)?\b/i;
    expect(sources().filter(([, text]) => writes.test(text)).map(([file]) => file)).toEqual(["core/application/projects/project-ops.ts"]);
  });

  it("обвязка тестов рабочим кодом не импортируется", () => {
    expect(sources().filter(([, text]) => /from "[^"]*(tests\/support|projects-kit)/.test(text)).map(([file]) => file)).toEqual([]);
  });

  it("операции и чтения сравнения репозиториев нет", () => {
    const projects = sources().filter(([file]) => file.startsWith("core/application/projects/"));
    expect(projects.map(([file]) => file).sort()).toEqual([
      "core/application/projects/ideas.ts", "core/application/projects/project-ops.ts", "core/application/projects/project-read.ts",
      "core/application/projects/repo-facts.ts", "core/application/projects/repo-identity.ts",
      "core/application/projects/repo-refusals.ts",
    ]);
    expect(projects.filter(([, text]) => /compare|сравнить_репозитории|project\.compare/i.test(text)).map(([file]) => file)).toEqual([]);
  });
});
