// P3C-09: серверная часть — выбор источника проекта BB, вызов host и разбор ответа. Двойник SDK; git не запускается.
import { describe, expect, it, vi } from "vitest";
import { createProjectsRepoFactsSource, type RepoFactsBb } from "./projects-repo-facts.ts";
import { repoFactsContract } from "./projects-repo-facts-host.ts";

const NODE = "node-own";
const ROOT = "1".repeat(40);
const HEAD = "c".repeat(40);
const source = (over: Record<string, unknown> = {}) => ({ id: "src-1", type: "local_path", hostId: "host-1", path: "/srv/web", ...over });
const answer = (over: Record<string, unknown> = {}) =>
  ({ ok: true, objectFormat: "sha1", headCommit: HEAD, roots: [ROOT], incomplete: false, sourceRef: "https://git.example/org/web", ...over });

interface Options {
  /** Ответы `projects.get` по очереди; последний повторяется. */
  readonly projects?: ReadonlyArray<unknown>;
  readonly list?: unknown;
  readonly hosts?: unknown;
  readonly host?: (input: unknown, method: string) => unknown;
}

function double(options: Options = {}) {
  const calls: { name: string; input: unknown; hostId: string; timeoutMs: number | undefined }[] = [];
  const gets: string[] = [];
  const queue = [...(options.projects ?? [{ id: "p-web", name: "web", sources: [source()] }])];
  const value = <T>(v: T) => (v instanceof Error ? Promise.reject(v) : Promise.resolve(v));
  let contract: unknown;
  const bb = {
    sdk: {
      projects: {
        get: ({ projectId }: { projectId: string }) => (gets.push(projectId), value(queue.length > 1 ? queue.shift() : queue[0])),
        list: () => value(options.list ?? []),
      },
      hosts: { list: () => value(options.hosts ?? [{ id: "host-1" }]) },
    },
    hosts: {
      experimental_client: (args: { contract: unknown }) => {
        contract = args.contract;
        return {
          call: async (name: string, input: unknown, at: { hostId: string; timeoutMs?: number }) => {
            calls.push({ name, input, hostId: at.hostId, timeoutMs: at.timeoutMs });
            return value((options.host ?? (() => answer()))(input, name));
          },
        };
      },
    },
  } as unknown as RepoFactsBb;
  return { bb, calls, gets, contract: () => contract };
}

const collect = (options: Options = {}, request: { anchorCommit?: string } = {}) => {
  const d = double(options);
  const port = createProjectsRepoFactsSource(d.bb, { nodeId: NODE });
  return { d, answer: port.collect({ nodeId: NODE, bbProjectId: "p-web", ...request }) };
};

describe("снимок из ответа host", () => {
  it("узел свой, проект BB из запроса, путь только из источника; вызов по контракту с пределом 30 с", async () => {
    const { d, answer: got } = collect({}, { anchorCommit: ROOT });
    expect(await got).toEqual({
      nodeId: NODE, bbProjectId: "p-web", sourceRef: "https://git.example/org/web", objectFormat: "sha1", headCommit: HEAD, roots: [ROOT], incomplete: false,
    });
    expect(d.calls).toEqual([{ name: "collectRepoFacts", input: { path: "/srv/web", anchorCommit: ROOT }, hostId: "host-1", timeoutMs: 30_000 }]);
    expect(d.contract()).toBe(repoFactsContract);
    expect(d.gets).toEqual(["p-web", "p-web"]);
  });

  it("узел из запроса не берётся: снимок всегда от своего", async () => {
    const d = double();
    const got = await createProjectsRepoFactsSource(d.bb, { nodeId: NODE }).collect({ nodeId: "node-other", bbProjectId: "p-web" });
    expect(got).toMatchObject({ nodeId: NODE });
  });

  it("пустой репозиторий, отсутствующий адрес и сведения об опорном коммите", async () => {
    const anchor = { commit: ROOT, present: true, ancestor: false, roots: [ROOT] };
    const { answer: got } = collect({ host: () => answer({ headCommit: null, roots: [], sourceRef: null, anchor }) });
    expect(await got).toMatchObject({ headCommit: undefined, roots: [], sourceRef: null, anchor });
  });

  it.each([
    ["https://user:s3cr" + "3t@Example.COM/Org/Repo.git/?x=1#y", "https://example.com/Org/Repo"],
    ["ssh://git@Git.Example:2222/Org/Repo.git", "ssh://git.example:2222/Org/Repo"],
    ["git@Example.COM:Org/Repo.git", "example.com:Org/Repo"],
    ["/srv/mirror/Repo.git/", "/srv/mirror/Repo"],
    ["HTTPS://Example.COM", "https://example.com"],
  ])("(9) адрес %j нормализуется и здесь", async (raw, expected) => {
    expect(await collect({ host: () => answer({ sourceRef: raw }) }).answer).toMatchObject({ sourceRef: expected });
  });

  it.each(["http://u:pw@x.example/o", "https:/u:pw@x.example/o", "h.example/o?token=pw"])("неразобранный адрес %j из ответа host — отказ, а не запись", async (sourceRef) => {
    expect(await collect({ host: () => answer({ sourceRef }) }).answer).toEqual({ refused: "repo_config_not_allowed" });
  });

  it("отказ host проходит причиной и настройкой из закрытых перечней", async () => {
    const host = () => ({ ok: false, reason: "repo_config_not_allowed", setting: "include.path" });
    expect(await collect({ host }).answer).toEqual({ refused: "repo_config_not_allowed", setting: "include.path" });
    expect(await collect({ host: () => ({ ok: false, reason: "git_timeout" }) }).answer).toEqual({ refused: "git_timeout" });
  });

  it.each([
    ["host не ответил", () => new Error("fatal: https://u:pw@x")],
    ["ответ не по форме", () => ({ ok: true, roots: "x" })],
    ["причина вне перечня", () => ({ ok: false, reason: "fatal: boom" })],
    ["лишнее поле в ответе", () => answer({ raw: "x" })],
    ["идентификатор не по форме", () => answer({ roots: ["HEAD"] })],
  ])("(17) %s — отказ без снимка", async (_name, host) => {
    const got = await collect({ host }).answer;
    expect(got).toEqual({ refused: "host_no_answer" });
  });
});

describe("(12), (15): выбор источника проекта", () => {
  const sources = (list: unknown[]) => ({ projects: [{ id: "p-web", name: "web", sources: list }] });
  const gone = Object.assign(new Error("not found"), { status: 404 });

  it.each([
    ["проекта нет", { projects: [gone] }, "project_unreadable"],
    ["чтение проекта отказало", { projects: [new Error("boom")] }, "project_unreadable"],
    ["ответ не по форме", { projects: [{ id: "p-web" }] }, "project_unreadable"],
    ["вернулся другой проект", { projects: [{ id: "p-other", name: "x", sources: [source()] }] }, "project_unreadable"],
    ["источников нет", sources([]), "source_missing"],
    ["только нелокальные", sources([source({ type: "github_repo" })]), "source_missing"],
    ["два с isDefault", sources([source({ isDefault: true }), source({ id: "src-2", isDefault: true })]), "source_ambiguous"],
    ["два без признака", sources([source(), source({ id: "src-2" })]), "source_ambiguous"],
    ["два с isDefault = false", sources([source({ isDefault: false }), source({ id: "src-2", isDefault: false })]), "source_ambiguous"],
    ["host не своего сервера", { hosts: [{ id: "host-2" }] }, "source_foreign_host"],
    ["перечень host не прочитан", { hosts: new Error("boom") }, "host_no_answer"],
    ["относительный путь", sources([source({ path: "repo" })]), "source_path_invalid"],
    ["перевод строки в пути", sources([source({ path: "/srv/web\n/x" })]), "source_path_invalid"],
    ["NUL в пути", sources([source({ path: "/srv/web\0" })]), "source_path_invalid"],
  ] as const)("%s — %s без вызова host", async (_name, options, refused) => {
    const { d, answer: got } = collect(options as Options);
    expect(await got).toEqual({ refused });
    expect(d.calls).toEqual([]);
  });

  it.each([
    ["один с isDefault среди трёх", [source({ id: "a", path: "/a" }), source({ id: "b", path: "/b", isDefault: true }), source({ id: "c", path: "/c" })], "/b"],
    ["один без признака", [source({ path: "/only" })], "/only"],
    ["локальный среди нелокальных", [source({ id: "g", type: "github_repo" }), source({ path: "/local" })], "/local"],
  ])("%s — выбран он", async (_name, list, path) => {
    const { d, answer: got } = collect(sources(list));
    expect(await got).toMatchObject({ roots: [ROOT] });
    expect(d.calls.map((c) => c.input)).toEqual([{ path }]);
  });

  it("(11) имя проекта с .. и переводом строки в путь не подставляется", async () => {
    const { d, answer: got } = collect({ projects: [{ id: "p-web", name: "../../etc\n", sources: [source()] }] });
    await got;
    expect(d.calls.map((c) => c.input)).toEqual([{ path: "/srv/web" }]);
  });

  it.each([
    ["path", source({ path: "/srv/other" })], ["hostId", source({ hostId: "host-9" })], ["id", source({ id: "src-9" })],
  ])("(19) за время чтения сменился %s источника — source_changed", async (_name, changed) => {
    const project = (s: unknown) => ({ id: "p-web", name: "web", sources: [s] });
    expect(await collect({ projects: [project(source()), project(changed)] }).answer).toEqual({ refused: "source_changed" });
  });

  it("(19) повторное чтение проекта отказало — project_unreadable", async () => {
    const project = { id: "p-web", name: "web", sources: [source()] };
    expect(await collect({ projects: [project, new Error("boom")] }).answer).toEqual({ refused: "project_unreadable" });
  });

  it("чтение проекта без ответа за предел — project_unreadable", async () => {
    const d = double();
    (d.bb.sdk.projects as { get: unknown }).get = () => new Promise(() => undefined);
    const port = createProjectsRepoFactsSource(d.bb, { nodeId: NODE, readTimeoutMs: 20 });
    expect(await port.collect({ nodeId: NODE, bbProjectId: "p-web" })).toEqual({ refused: "project_unreadable" });
  });
});

describe("(14): перечень проектов BB своего узла", () => {
  const list = [
    { id: "p-web", name: "web", sources: [source()] },
    { id: "p-remote", name: "remote", sources: [source({ hostId: "host-9" })] },
    { id: "p-none", name: "none", sources: [] },
    { id: "p-api", name: "api", sources: [source({ hostId: "host-9" }), source({ id: "src-2" })] },
  ];

  it("идентификатор и название проектов с локальным источником на своём host", async () => {
    const port = createProjectsRepoFactsSource(double({ list }).bb, { nodeId: NODE });
    expect(await port.projects()).toEqual([{ id: "p-web", name: "web" }, { id: "p-api", name: "api" }]);
  });

  it.each([["перечень проектов", { list: new Error("x") }], ["перечень host", { list, hosts: new Error("x") }], ["ответ не по форме", { list: {} }]])(
    "%s не прочитан — отказ, а не пустой перечень", async (_name, options) => {
      await expect(createProjectsRepoFactsSource(double(options as Options).bb, { nodeId: NODE }).projects()).rejects.toThrow("project_unreadable");
    });
});


it("отмена знакомства во время чтения проекта не запускает чтение списка хостов", async () => {
  const d = double();
  const controller = new AbortController();
  const hosts = vi.fn(d.bb.sdk.hosts.list);
  let release!: () => void;
  (d.bb.sdk.hosts as { list: unknown }).list = hosts;
  (d.bb.sdk.projects as { get: unknown }).get = () => new Promise((resolve) => {
    release = () => resolve({ id: "p-web", name: "web", sources: [source()] });
  });
  const result = createProjectsRepoFactsSource(d.bb, { nodeId: NODE })
    .observeIntroduction({ nodeId: NODE, bbProjectId: "p-web" }, true, () => controller.signal.aborted, controller.signal);
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  controller.abort();
  release();
  expect(await result).toEqual({ ok: false, code: "git_unavailable" });
  expect(hosts).not.toHaveBeenCalled();
  expect(d.calls).toEqual([]);
});

it("предварительная оценка читает дерево main, даже когда рабочая папка на feature", async () => {
  const d = double({ host: (input, method) => {
    if (method === "collectRepoFacts") return answer();
    const main = (input as { commit?: string }).commit === HEAD;
    return { ok: true, value: { commit: HEAD, dirty: false,
      files: [{ path: "main.ts", kind: "text", lines: 5, bytes: 42 },
        ...(main ? [] : [{ path: "feature.ts", kind: "text", lines: 17, bytes: 99 }])] } };
  } });
  d.bb.sdk.projects.branches = async () => ({ defaultBranch: "main" }) as never;
  const source = createProjectsRepoFactsSource(d.bb, { nodeId: NODE });
  expect(await source.previewIntroduction("p-web", { map: true, review: false })).toMatchObject({ ok: true, files: 1, lines: 5, dirty: false });
  expect(d.calls.map(({ name, input }) => [name, input])).toEqual([
    ["collectRepoFacts", { path: "/srv/web", branch: "main" }],
    ["readProjectInventory", { path: "/srv/web", commit: "cccccccccccccccccccccccccccccccccccccccc" }],
  ]);
});
