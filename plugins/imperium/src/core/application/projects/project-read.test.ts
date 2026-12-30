// P3B-09 (11), проверка (19): чтения проектов — чистые функции над `SqlReader` без записи в журнал.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectLinearGrowth, HANG_MS } from "../../../../tests/support/p7-growth.ts";
import { createProjectsKit, NODE, type ProjectsKit } from "../../../../tests/support/projects-kit.ts";
import { listBbProjects, listProjects } from "./project-read.ts";

let k: ProjectsKit;
beforeEach(() => void (k = createProjectsKit()));
afterEach(() => k.close());

const BB = [{ id: "bb-web", name: "web" }, { id: "bb-two", name: "two" }, { id: "bb-free", name: "free" }];

describe("(19): список проектов и список проектов BB своего узла", () => {
  it("rev проекта и каждой привязки равны значениям в базе после второй пары и снятия первой", async () => {
    const first = await k.bindNew("web");
    const second = await k.bindMore(first.project, "bb-two", { sourceRef: "https://mirror.example/web" });
    k.unbind(first.project, first.binding);
    const seen = [k.count("event"), k.count("command_log")];
    expect(listProjects(k.base.st.port)).toEqual([{
      id: first.project, name: "web", rev: 2,
      bindings: [
        { id: first.binding, rev: 2, state: "unbound", refState: "ok", nodeId: NODE, bbProjectId: "bb-web", admission: null, sourceRef: "https://git.example/org/web" },
        { id: second.binding, rev: 1, state: "active", refState: "ok", nodeId: NODE, bbProjectId: "bb-two", admission: null, sourceRef: "https://mirror.example/web" },
      ],
    }]);
    expect(listBbProjects(k.base.st.port, NODE, BB)).toEqual([
      { id: "bb-web", name: "web", previous: { bindingId: first.binding, projectId: first.project, rev: 2 } },
      { id: "bb-free", name: "free" },
    ]);
    expect([k.count("event"), k.count("command_log")]).toEqual(seen);
  });

  it("проект без изменений привязок и допуск своего узла", async () => {
    k.base.st.port.run(
      "INSERT INTO cluster_node (node_id, cluster_id, role, key_fingerprint, admission, created_at, updated_at, created_by) VALUES (?, 'cluster-1', 'controller', 'fp', 'admitted', 1, 1, 'seed')",
      [NODE],
    );
    const { project, binding } = await k.bindNew("web");
    k.base.st.port.run("UPDATE project_binding SET ref_state = 'unavailable' WHERE id = ?", [binding]);
    const [listed] = listProjects(k.base.st.port);
    expect(listed).toMatchObject({ id: project, bindings: [{ admission: "admitted", refState: "unavailable", state: "active" }] });
  });

  it("пустая база — пустые списки; пара другого узла своему не мешает", () => {
    expect(listProjects(k.base.st.port)).toEqual([]);
    k.base.st.port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p', 'p', 1, 1, 'seed')");
    k.base.st.port.run(
      "INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b', 'p', 'node-2', 'bb-web', 'active', 1, 1, 'seed')",
    );
    expect(listBbProjects(k.base.st.port, NODE, BB)).toEqual(BB);
    expect(listProjects(k.base.st.port)).toMatchObject([{ id: "p", bindings: [{ id: "b", nodeId: "node-2" }] }]);
  });
});

describe("рост чтений линеен", () => {
  const seed = (size: number) => {
    const kit = createProjectsKit();
    const { port } = kit.base.st;
    port.run("BEGIN");
    port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p', 'p', 1, 1, 'seed')");
    for (let i = 0; i < size; i++) {
      port.run(
        "INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES (?, 'p', ?, ?, 'unbound', 1, 1, 'seed')",
        [`b${i}`, NODE, `bb${i}`],
      );
    }
    port.run("COMMIT");
    built.push(kit);
    return kit;
  };
  const built: ProjectsKit[] = [];
  afterEach(() => {
    for (const kit of built.splice(0)) kit.close();
  });

  it.each([
    ["список проектов: привязки одного проекта", (kit: ProjectsKit) => () => void listProjects(kit.base.st.port)],
    ["список проектов BB: пары и проекты BB", (kit: ProjectsKit, size: number) => {
      const projects = Array.from({ length: size }, (_v, i) => ({ id: `bb${i}`, name: "n" }));
      return () => void listBbProjects(kit.base.st.port, NODE, projects);
    }],
  ] as const)("%s", { timeout: HANG_MS }, (_name, run) => {
    expectLinearGrowth((size) => run(seed(size), size), { sizes: [1024, 2048, 4096, 8192] });
  });
});
