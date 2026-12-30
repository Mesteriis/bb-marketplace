import { describe, expect, it } from "vitest";
import { createProjectsAdapter, type ProjectsSdk } from "./projects.ts";

class Http extends Error {
  constructor(readonly status: number, readonly code: string) { super(`${status} ${code}`); }
}

function fakeSdk(opts: { list?: () => unknown; get?: (args: { projectId: string }) => unknown } = {}) {
  const calls: Array<{ name: string; args: unknown }> = [];
  const touched: string[] = [];
  const target = {
    list: async (args?: unknown) => { calls.push({ name: "list", args }); return opts.list ? opts.list() : [{ id: "p1", name: "Проект 1" }, { id: "p2", name: "Проект 2" }]; },
    get: async (args: { projectId: string }) => { calls.push({ name: "get", args }); return opts.get ? opts.get(args) : { id: args.projectId, name: "Проект 1" }; },
    delete: async () => { throw new Error("запись недопустима"); },
    update: async () => { throw new Error("запись недопустима"); },
    create: async () => { throw new Error("запись недопустима"); },
  };
  const projects = new Proxy(target, { get: (t, k, r) => { touched.push(String(k)); return Reflect.get(t, k, r); } }) as unknown as ProjectsSdk["projects"];
  return { sdk: { projects } satisfies ProjectsSdk, calls, touched };
}

describe("ProjectsPort (P3C-05b)", () => {
  it("listProjects: id и name; лишние поля хоста (источники, ремоут) наружу не идут", async () => {
    const { sdk } = fakeSdk({ list: () => [{ id: "p1", name: "Проект 1", gitRemoteUrl: "https://example.invalid/x.git", sources: [{ hostId: "h" }] }] });
    expect(await createProjectsAdapter(sdk).listProjects()).toEqual({ ok: true, value: [{ id: "p1", name: "Проект 1" }] });
  });
  it("listProjects: пустой список — успех; запись без id или не массив → AdapterUnavailable", async () => {
    expect(await createProjectsAdapter(fakeSdk({ list: () => [] }).sdk).listProjects()).toEqual({ ok: true, value: [] });
    for (const bad of [[{ id: "", name: "x" }], [{ name: "x" }], [{ id: "p", name: 1 }], {}, null]) {
      expect(await createProjectsAdapter(fakeSdk({ list: () => bad }).sdk).listProjects(), JSON.stringify(bad)).toMatchObject({
        ok: false, error: { code: "AdapterUnavailable", message: "host response does not match the projects list" },
      });
    }
  });
  it("getProject: проект найден → {id, name}; в хост уходит projectId", async () => {
    const { sdk, calls } = fakeSdk();
    expect(await createProjectsAdapter(sdk).getProject("p1")).toEqual({ ok: true, value: { id: "p1", name: "Проект 1" } });
    expect((calls[0]?.args as { projectId: string }).projectId).toBe("p1");
  });
  it("getProject: 404 not_found → null (проекта нет), не отказ", async () => {
    const { sdk } = fakeSdk({ get: () => { throw new Http(404, "not_found"); } });
    expect(await createProjectsAdapter(sdk).getProject("gone")).toEqual({ ok: true, value: null });
  });
  it("getProject: 404 route_not_found — метода у хоста нет, это AdapterUnsupported, а не «проекта нет»", async () => {
    const { sdk } = fakeSdk({ get: () => { throw new Http(404, "route_not_found"); } });
    expect(await createProjectsAdapter(sdk).getProject("p1")).toMatchObject({ ok: false, error: { code: "AdapterUnsupported" } });
  });
  it("getProject: другие отказы не превращаются в null (403 → Rejected, сеть → Unavailable, таймаут → Timeout)", async () => {
    expect(await createProjectsAdapter(fakeSdk({ get: () => { throw new Http(403, "forbidden"); } }).sdk).getProject("p1")).toMatchObject({ ok: false, error: { code: "AdapterRejected" } });
    expect(await createProjectsAdapter(fakeSdk({ get: () => { throw new Error("reset"); } }).sdk).getProject("p1")).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    expect(await createProjectsAdapter(fakeSdk({ get: () => new Promise(() => undefined) }).sdk).getProject("p1", { timeoutMs: 20 })).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
  });
  it("getProject: ответ без id/name → AdapterUnavailable; пустой projectId отвергается до хоста", async () => {
    expect(await createProjectsAdapter(fakeSdk({ get: () => ({ id: "p1" }) }).sdk).getProject("p1")).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    const { sdk, calls } = fakeSdk();
    expect(await createProjectsAdapter(sdk).getProject("")).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request", beforeCreation: true } });
    expect(calls).toEqual([]);
  });
  it("getProject: ответ с чужим id (хост вернул другой проект) отвергается, а не выдаётся за запрошенный", async () => {
    expect(await createProjectsAdapter(fakeSdk({ get: () => ({ id: "other", name: "Чужой" }) }).sdk).getProject("p1")).toMatchObject({
      ok: false, error: { code: "AdapterUnavailable" },
    });
  });
  it("только list и get: записывающие члены хоста не тронуты", async () => {
    const { sdk, touched } = fakeSdk();
    const port = createProjectsAdapter(sdk);
    await port.listProjects();
    await port.getProject("p1");
    expect([...new Set(touched)].sort()).toEqual(["get", "list"]);
  });
});
