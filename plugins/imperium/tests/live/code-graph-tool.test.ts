import { execFileSync } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { codeGraphHandlers, machineGraphBuilders, type CodeGraphMachineQuery } from "../../src/adapters/bb/code-graph/index.ts";
import { releases } from "../../src/adapters/bb/code-graph/install.ts";
import { projectSourceKey } from "../../src/adapters/bb/pipeline-files.ts";
import { createRequestBranchHandlers } from "../../src/adapters/bb/request-branch-host.ts";
import { beginGraphJob, finishGraphJob, nextGraphJob, queueGraph, settleGraphBuilder } from "../../src/core/storage/code-graph.ts";
import { createUnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import { meta, owned, seedExecutor, sql, unloadAll } from "../support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { bbOfSource, createSandbox } from "../support/p3c-repo-facts.ts";
import { fakeSource } from "../support/projects-kit.ts";

const { IMPERIUM_GRAPH_OKO: sourceRepository, IMPERIUM_GRAPH_TOOLS: programs } = process.env;
const enabled = process.platform === "darwin" && process.arch === "arm64" && !!sourceRepository && !!programs;

it.skipIf(!enabled)("инструмент читает граф oko и незакоммиченный импорт рабочей копии", async () => {
  const sandbox = createSandbox();
  const cardPath = join(sandbox.root, "card");
  try {
    const repository = await sandbox.repo("oko");
    const archive = join(sandbox.root, "oko.tar");
    await sandbox.git(sourceRepository!, "archive", "--format=tar", `--output=${archive}`, "7a03eb9");
    execFileSync("/usr/bin/tar", ["-xf", archive, "-C", repository]);
    await sandbox.git(repository, "add", "--all");
    await sandbox.git(repository, "commit", "-qm", "Снимок oko 7a03eb9");
    const dataDir = join(sandbox.root, "data");
    const bin = join(dataDir, "code-graph", "bin");
    await mkdir(bin, { recursive: true });
    for (const release of Object.values(releases)) {
      await copyFile(join(programs!, release.id, release.member), join(bin, release.id));
    }
    const handlers = codeGraphHandlers();
    const branch = createRequestBranchHandlers();
    const copyReads: string[] = [];
    const copyQueries: CodeGraphMachineQuery[] = [];
    const repo = bbOfSource(fakeSource(), "fixture-node");
    const project = repo.sdk.projects.get;
    repo.sdk.projects.get = async args => {
      const found = await project(args);
      return { ...found, sources: found.sources.map(source => ({ ...source, path: repository })) };
    };
    const transport = repo.hosts.experimental_client;
    repo.hosts.experimental_client = ((options: Parameters<typeof transport>[0]) => {
      const base = transport(options);
      return { ...base, call(method: string, input: unknown, opts?: { signal?: AbortSignal }) {
        const host = { experimental_paths: { dataDir }, signal: opts?.signal ?? AbortSignal.timeout(125_000) };
        if (method === "codeGraphState") return handlers.codeGraphState({}, host);
        if (method === "codeGraphBuild") return handlers.codeGraphBuild(input as Parameters<typeof handlers.codeGraphBuild>[0], host);
        if (method === "codeGraphQuery") {
          const query = input as CodeGraphMachineQuery;
          if ("cardPath" in query) copyQueries.push(query);
          return handlers.codeGraphQuery(query, host);
        }
        if (method === "readCopyChangedPaths") {
          copyReads.push(method);
          return branch.readCopyChangedPaths(input as Parameters<typeof branch.readCopyChangedPaths>[0], host);
        }
        if (method === "copyChanges") copyReads.push(method);
        return Reflect.apply(base.call, base, [method, input, opts]);
      } };
    }) as typeof transport;
    let cardThread = "";
    const t = await owned({}, { repo, getThread: async read => {
      const row = await read();
      return "id" in row && row.id === cardThread ? { ...row, environmentId: "oko-card" } : row;
    }, areas: { environments: { get: async () => ({ id: "oko-card", projectId: "p1", hostId: "host-own", path: cardPath,
      heldBy: null, status: "ready", managed: true, isWorktree: true, workspaceProvisionType: "managed-worktree" }) } } });
    const db = sql(t.h);
    const uow = createUnitOfWork(db, () => null);
    const commit = await sandbox.git(repository, "rev-parse", "HEAD");
    const source = { type: "local_path" as const, hostId: "host-own", path: repository };
    const sourceKey = projectSourceKey(source);
    db.run(`INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by)
      VALUES ('oko-binding','p1',?,'p1','active',1,1,'seed')`, [meta(t.h, "node_id")]);
    const lease = uow.run(tx => {
      queueGraph(tx, "p1", commit, 10);
      return beginGraphJob(tx, nextGraphJob(tx)!, { token: "oko-build", bindingId: "oko-binding", sourceKey, commit });
    });
    if (!lease.ok || !lease.value) throw new Error("Не удалось закрепить снимок oko");
    const input = { projectId: "p1", source, commit };
    for (const builder of machineGraphBuilders({ hosts: repo.hosts }, async () => [])) {
      const answer = await builder.build(input, AbortSignal.timeout(125_000));
      if (!answer.ok) throw new Error(JSON.stringify({ builder: builder.id, ...answer }));
      expect(uow.run(tx => settleGraphBuilder(tx, lease.value!, builder.id, answer, 11))).toMatchObject({ ok: true, value: true });
    }
    expect(uow.run(tx => finishGraphJob(tx, lease.value!)).ok).toBe(true);
    const map = { overview: "oko", parts: [{ key: "findings", title: "Находки", purpose: "Показывает находки",
      paths: ["internal/api/findings.go"], mainFiles: ["internal/api/findings.go"], dependsOn: [], tests: ["internal/api/findings_test.go"] }],
      howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [] };
    db.run(`INSERT INTO project_map(project_id,source_run_id,binding_id,source_key,commit_sha,created_at,map_json)
      VALUES ('p1','c1','oko-binding',?,?,1,?)`, [sourceKey, commit, JSON.stringify(map)]);
    expect(await t.h.callRpc("projects.code_graph", { projectId: "p1" })).toMatchObject({ ok: true });
    const thread = t.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    const ask = async (input: object, threadId = thread) => {
      const reply = await t.h.callTool("imperium_code_graph", input, { threadId, projectId: "p1" });
      expect(reply.isError, reply.content[0]?.text).toBe(false);
      return JSON.parse(reply.content[0].text);
    };
    const used = await ask({ ask: "used_by", target: "internal/devices/store.go" });
    expect(used).toMatchObject({ scope: "package", note: "Связи Go показаны по пакету." });
    expect(used.results).toContain("internal/discovery/discovery.go");
    console.log(`used_by internal/devices/store.go — ${used.results.length}, по пакету, internal/discovery/discovery.go`);

    const callers = await ask({ ask: "callers", target: "ByMAC" });
    expect(callers.results).toContainEqual(expect.objectContaining({ symbol: ".listFindings()", file: "internal/api/findings.go" }));
    console.log(`callers ByMAC — ${callers.results.length}, listFindings в internal/api/findings.go`);

    const impact = await ask({ ask: "impact", target: "ByMAC" });
    expect(impact.results).toEqual(expect.arrayContaining([{ kind: "part", value: "findings" },
      { kind: "file", value: "internal/api/findings.go" }, { kind: "test", value: "internal/api/findings_test.go" }]));
    await sandbox.git(repository, "worktree", "add", "--detach", cardPath, commit);
    cardThread = seedExecutor(t);
    db.run("UPDATE execution_attempt SET host_id='host-own' WHERE id='a1'");
    await writeFile(join(cardPath, "web/src/logic/imperiumGraphProbe.ts"), "import { LOCALES } from './index';\nexport const copyProbe = LOCALES;\n");
    const copied = await ask({ ask: "used_by", target: "web/src/logic/locale.ts", depth: 2 }, cardThread);
    expect(copied.results).toContain("web/src/logic/imperiumGraphProbe.ts");
    expect(copied.results).toContain("web/src/logic/index.ts");
    expect(copyReads).toEqual(["readCopyChangedPaths"]);
    expect(copyQueries).toEqual([{ builder: "ast-bro", cardPath,
      ask: { kind: "files", changedPaths: ["web/src/logic/imperiumGraphProbe.ts"] } }]);
    console.log(`impact ByMAC — ${impact.results.length}, findings и его тест; глубина 2: imperiumGraphProbe.ts → index.ts → locale.ts`);
  } finally {
    await unloadAll();
    disposeStorageHosts();
    sandbox.close();
  }
}, 160_000);
