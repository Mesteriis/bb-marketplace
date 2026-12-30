import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkComponent, type ComponentInput } from "../../core/upstreams/component.ts";
import { parseRegistry } from "../../core/upstreams/registry.ts";
import { createUpstreamsGit, gitArgv, type GitCommand, type GitInvocation, type GitRunner } from "./upstreams-git.ts";

const BASE = "1".repeat(40);
const C2 = "2".repeat(40);
const C3 = "3".repeat(40);
// sha256("abc") — известный вектор FIPS 180-2.
const ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

const component: ComponentInput = {
  id: "donor-a", sourceUrl: "https://example.test/a.git", subdir: ".", baselineCommit: BASE,
  license: { spdx: "MIT", fileHash: ABC }, importedPaths: ["lib"], variant: "mechanism", localPatchesRef: null,
};

const RAW = `:100644 100644 aaaa bbbb M\0lib/q.ts\0:000000 100644 0000 cccc A\0lib/n.ts\0:100644 100644 dddd eeee M\0docs/r.md\0`;
const PATCH = [
  "diff --git a/lib/q.ts b/lib/q.ts", "index aaaa..bbbb 100644", "--- a/lib/q.ts", "+++ b/lib/q.ts", "@@ -1 +1,2 @@",
  " export const a = 1;", "+export const b = 2;",
  "diff --git a/lib/n.ts b/lib/n.ts", "new file mode 100644", "--- /dev/null", "+++ b/lib/n.ts", "@@ -0,0 +1,2 @@",
  '+const x = "++ b/evil";', "+++ b/evil", "",
].join("\n");

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "p805-git-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const NUMSTAT = "1\t0\tlib/q.ts\x002\t0\tlib/n.ts\x000\t0\tdocs/r.md\x00";
const hunk = (path: string, lines: string[]) =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`), ""].join("\n");
const PATCHES: Record<string, string> = {
  "lib/q.ts": hunk("lib/q.ts", ["export const b = 2;"]),
  "lib/n.ts": hunk("lib/n.ts", ['const x = "++ b/evil";', "++ b/evil"]),
};

type Reply = { code?: number; stdout?: string | Uint8Array };
/** Подставной запускатель: литеральные ответы git по виду команды. */
function fakeGit(replies: Partial<Record<GitCommand["kind"], Reply | ((command: GitCommand) => Reply)>> = {}) {
  const calls: GitInvocation[] = [];
  // Патч одного файла — для разбора строк; нескольких — для наложения.
  const patchFor = (command: GitCommand): Reply => {
    const { paths } = command as { paths: readonly string[] };
    return { stdout: paths.length === 1 ? (PATCHES[paths[0] as string] ?? "") : PATCH };
  };
  const base: Partial<Record<GitCommand["kind"], Reply | ((command: GitCommand) => Reply)>> = {
    log: { stdout: `${C2}\0fix: a\0\n${C3}\0feat: b\0\n` }, show_file: { stdout: "abc" }, diff_raw: { stdout: RAW },
    diff_numstat: { stdout: NUMSTAT }, diff_patch: patchFor,
  };
  const git: GitRunner = async (invocation) => {
    calls.push(invocation);
    const set = replies[invocation.command.kind] ?? base[invocation.command.kind];
    const reply = typeof set === "function" ? set(invocation.command) : set;
    const out = reply?.stdout ?? "";
    return { code: reply?.code ?? 0, stdout: typeof out === "string" ? new TextEncoder().encode(out) : out };
  };
  return { calls, git, kinds: () => calls.map((c) => c.command.kind) };
}
const code = async (work: Promise<unknown>) => work.then(() => "ok", (error: { code?: string }) => error.code ?? String(error));

describe("P8-05 (1): создание адаптера git не трогает", () => {
  it("ни одного запуска до просьбы", () => {
    const fake = fakeGit();
    createUpstreamsGit({ root, git: fake.git });
    expect(fake.calls).toEqual([]);
  });
});

describe("P8-05: снимок источника", () => {
  it("зеркало, выборка, базовый коммит, журнал, лицензия — в каталоге под root", async () => {
    const fake = fakeGit();
    expect(await createUpstreamsGit({ root, git: fake.git }).snapshot(component)).toEqual({
      componentId: "donor-a", commits: [{ commitId: C2, summary: "fix: a" }, { commitId: C3, summary: "feat: b" }], licenseHash: ABC,
    });
    expect(fake.kinds()).toEqual(["init_mirror", "fetch_head", "commit_exists", "log", "show_file"]);
    expect(fake.calls.every((c) => c.cwd.startsWith(join(root, "mirrors") + "/"))).toBe(true);
    expect(fake.calls[1]?.command).toEqual({ kind: "fetch_head", url: "https://example.test/a.git" });
    expect(fake.calls[2]?.command).toEqual({ kind: "commit_exists", commit: BASE });
    expect(fake.calls[3]?.command).toEqual({ kind: "log", from: BASE, path: "." });
  });

  it("лицензии нет ни в подкаталоге, ни в корне — null", async () => {
    const fake = fakeGit({ show_file: { code: 128 } });
    const snapshot = await createUpstreamsGit({ root, git: fake.git }).snapshot({ ...component, subdir: "plugins/a" });
    expect(snapshot.licenseHash).toBeNull();
    expect(fake.calls.filter((c) => c.command.kind === "show_file").map((c) => (c.command as { path: string }).path)).toEqual([
      "plugins/a/LICENSE", "plugins/a/LICENSE.md", "plugins/a/LICENSE.txt", "plugins/a/COPYING",
      "LICENSE", "LICENSE.md", "LICENSE.txt", "COPYING",
    ]);
  });

  it.each([
    ["source_refused", { sourceUrl: "ext::sh -c id" }, {}, 0],
    ["invalid_argument", { baselineCommit: "HEAD" }, {}, 0],
    ["source_unreachable", {}, { fetch_head: { code: 128 } }, 2],
    ["baseline_missing", {}, { commit_exists: { code: 1 } }, 3],
    ["source_unreachable", {}, { log: { code: 128 } }, 4],
  ] as const)("%s: %j", async (expected, extra, replies, runs) => {
    const fake = fakeGit(replies);
    expect(await code(createUpstreamsGit({ root, git: fake.git }).snapshot({ ...component, ...extra }))).toBe(expected);
    expect(fake.calls).toHaveLength(runs);
  });
});

describe("P8-05: изменения коммита", () => {
  it("статусы и добавленные строки; строка «+++» внутри куска — содержимое", async () => {
    const fake = fakeGit();
    const update = await createUpstreamsGit({ root, git: fake.git }).update(component, C2, "synthetic");
    expect(update).toEqual({
      commitId: C2, kind: "synthetic", licenseHash: ABC,
      files: [
        { path: "lib/q.ts", status: "M", added: ["export const b = 2;"] },
        { path: "lib/n.ts", status: "A", added: ['const x = "++ b/evil";', "++ b/evil"] },
        { path: "docs/r.md", status: "M", added: [] },
      ],
    });
  });

  it.each([["120000"], ["160000"]])("запись вида %s (ссылка или подмодуль) — unsafe_entry", async (mode) => {
    const fake = fakeGit({ diff_raw: { stdout: `:000000 ${mode} 0000 cccc A\0lib/x\0` } });
    expect(await code(createUpstreamsGit({ root, git: fake.git }).update(component, C2, "real"))).toBe("unsafe_entry");
  });

  it("неизвестный коммит — commit_unknown", async () => {
    const fake = fakeGit({ commit_exists: (command) => ({ code: (command as { commit: string }).commit === C2 ? 1 : 0 }) });
    expect(await code(createUpstreamsGit({ root, git: fake.git }).update(component, C2, "real"))).toBe("commit_unknown");
  });
});

// ── T1302 (ревью T1302): что не разобрано — названо, а не принято за пустое. ──
describe("P8-05: разбор изменения по именам из -z и по числу строк", () => {
  const raw = (...paths: string[]) => paths.map((path) => `:000000 100644 0000 cccc A\0${path}\0`).join("");
  const stat = (...rows: [string, string][]) => rows.map(([counts, path]) => `${counts}\t${path}\0`).join("");
  const read = async (rawOut: string, numstat: string, patch = "") => {
    const fake = fakeGit({ diff_raw: { stdout: rawOut }, diff_numstat: { stdout: numstat }, diff_patch: { stdout: patch } });
    const update = await createUpstreamsGit({ root, git: fake.git }).update(component, C2, "synthetic");
    const asked = fake.calls.filter((c) => c.command.kind === "diff_patch").map((c) => (c.command as { paths: readonly string[] }).paths);
    return { files: update.files, asked };
  };

  it.each(['lib/ev"il.ts', "lib/a b.ts", "lib/т.ts"])("имя %j берётся как есть и разбирается по своему патчу", async (path) => {
    const { files, asked } = await read(raw(path), stat(["1\t0", path]), hunk('"quoted"', ["await fetch(u);"]));
    expect(files).toEqual([{ path, status: "A", added: ["await fetch(u);"] }]);
    expect(asked).toEqual([[path]]);
  });

  it("двоичный файл (в том числе с NUL) — binary, патч не запрашивается", async () => {
    const { files, asked } = await read(raw("lib/evil.ts"), stat(["-\t-", "lib/evil.ts"]));
    expect(files).toEqual([{ path: "lib/evil.ts", status: "A", added: [], unread: "binary" }]);
    expect(asked).toEqual([]);
  });

  it("перевод строки и табуляция в имени — unsafe_name, в команды имя не идёт", async () => {
    const { files, asked } = await read(raw("lib/a\nb.ts", "lib/c\td.ts"), stat(["1\t0", "lib/a\nb.ts"], ["1\t0", "lib/c\td.ts"]));
    expect(files.map((f) => [f.path, f.unread])).toEqual([["lib/a\nb.ts", "unsafe_name"], ["lib/c\td.ts", "unsafe_name"]]);
    expect(asked).toEqual([]);
  });

  it.each([
    ["строк меньше, чем назвал git", stat(["2\t0", "lib/x.ts"]), hunk("lib/x.ts", ["a"])],
    ["патч пуст", stat(["1\t0", "lib/x.ts"]), ""],
    ["файла нет в numstat", "", ""],
  ])("%s — unparsed", async (_name, numstat, patch) => {
    const { files } = await read(raw("lib/x.ts"), numstat, patch);
    expect(files).toEqual([{ path: "lib/x.ts", status: "A", added: [], unread: "unparsed" }]);
  });

  it("удаление и пустой файл разобраны без патча", async () => {
    const rawOut = ":100644 000000 aaaa 0000 D\0lib/old.ts\0" + raw("lib/empty.ts");
    const { files, asked } = await read(rawOut, stat(["0\t3", "lib/old.ts"], ["0\t0", "lib/empty.ts"]));
    expect(files).toEqual([{ path: "lib/old.ts", status: "D", added: [] }, { path: "lib/empty.ts", status: "A", added: [] }]);
    expect(asked).toEqual([]);
  });

  it("прежний вид «ссылка» тоже unsafe_entry", async () => {
    const fake = fakeGit({ diff_raw: { stdout: ":120000 100644 aaaa cccc T\0lib/x\0" } });
    expect(await code(createUpstreamsGit({ root, git: fake.git }).update(component, C2, "real"))).toBe("unsafe_entry");
  });

  // QA T1302: имя не в UTF-8 не заменяется «похожим» и не числится наложенным.
  it("имя не в UTF-8 — unsafe_name с байтами в отчёте, не накладывается", async () => {
    const bytes = (before: string, after: string) => {
      const encode = (part: string) => [...new TextEncoder().encode(part)];
      return new Uint8Array([...encode(before), 0xff, ...encode(after)]);
    };
    const fake = fakeGit({
      diff_raw: { stdout: bytes(":000000 100644 0000 cccc A\0lib/b", ".ts\0" + raw("lib/q.ts")) },
      diff_numstat: { stdout: bytes("1\t0\tlib/b", ".ts\0" + stat(["1\t0", "lib/q.ts"])) },
    });
    const dir = join(root, "trial", "copy");
    mkdirSync(dir, { recursive: true });
    const result = await createUpstreamsGit({ root, git: fake.git }).trialPort({ component, commitId: C2, kind: "synthetic", targetDir: dir });
    expect(result.update.files.map((f) => [f.path, f.unread])).toEqual([["lib/b\\xff.ts", "unsafe_name"], ["lib/q.ts", undefined]]);
    expect(result.applied).toEqual({ ok: true, files: ["lib/q.ts"] });
    const asked = fake.calls.filter((c) => c.command.kind === "diff_patch").map((c) => (c.command as { paths: readonly string[] }).paths);
    expect(asked).toEqual([["lib/q.ts"], ["lib/q.ts"]]);
  });

  it("метка порядка байтов в имени не теряется: это другой файл", async () => {
    const { files } = await read(raw("\uFEFFlib/q.ts"), stat(["0\t0", "\uFEFFlib/q.ts"]));
    expect(files.map((f) => f.path)).toEqual(["\uFEFFlib/q.ts"]);
  });

  it("имя с переводом строки не накладывается, остальное накладывается", async () => {
    const fake = fakeGit({ diff_raw: { stdout: raw("lib/a\nb.ts", "lib/q.ts") }, diff_numstat: { stdout: stat(["1\t0", "lib/a\nb.ts"], ["1\t0", "lib/q.ts"]) } });
    const dir = join(root, "trial", "copy");
    mkdirSync(dir, { recursive: true });
    const result = await createUpstreamsGit({ root, git: fake.git }).trialPort({ component, commitId: C2, kind: "synthetic", targetDir: dir });
    expect(result.applied).toEqual({ ok: true, files: ["lib/q.ts"] });
  });
});

const probe = mkdtempSync(join(tmpdir(), "p805-case-"));
mkdirSync(join(probe, "mirrors"));
const foldsCase = existsSync(join(probe, "MIRRORS"));
rmSync(probe, { recursive: true, force: true });

describe("P8-05 (3): пробный перенос только в изолированной копии", () => {
  const target = (name = "copy") => {
    const path = join(root, "trial", name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const port = (git: GitRunner, targetDir: string, extra: Partial<ComponentInput> = {}) =>
    createUpstreamsGit({ root, git }).trialPort({ component: { ...component, ...extra }, commitId: C2, kind: "synthetic", targetDir });

  it("проверяет и применяет патч импортированных путей в копии", async () => {
    const fake = fakeGit();
    const dir = target();
    const result = await port(fake.git, dir);
    expect(result.applied).toEqual({ ok: true, files: ["lib/q.ts", "lib/n.ts"] });
    expect(result.update.files).toHaveLength(3);
    const last = fake.calls.filter((c) => c.command.kind === "diff_patch").at(-1);
    expect(last?.command).toEqual({ kind: "diff_patch", from: BASE, to: C2, subdir: ".", paths: ["lib/q.ts", "lib/n.ts"] });
    const applying = fake.calls.filter((c) => c.command.kind === "apply_check" || c.command.kind === "apply");
    expect(applying.map((c) => [c.command.kind, c.cwd.endsWith("/trial/copy"), new TextDecoder().decode(c.input)])).toEqual([
      ["apply_check", true, PATCH], ["apply", true, PATCH],
    ]);
  });

  it("патч не ложится — applied.ok false, apply не зовут", async () => {
    const fake = fakeGit({ apply_check: { code: 1 } });
    expect((await port(fake.git, target())).applied).toEqual({ ok: false, files: [] });
    expect(fake.kinds()).not.toContain("apply");
  });

  it("apply упал — applied.ok false", async () => {
    const fake = fakeGit({ apply: { code: 1 } });
    expect((await port(fake.git, target())).applied).toEqual({ ok: false, files: [] });
  });

  it("переносить нечего — git apply не зовут", async () => {
    const fake = fakeGit();
    expect((await port(fake.git, target(), { importedPaths: ["src"] })).applied).toEqual({ ok: false, files: [] });
    expect(fake.kinds().filter((k) => k.startsWith("apply"))).toEqual([]);
  });

  it("копия вне root и ссылка наружу — отказ без единого запуска git", async () => {
    const outside = mkdtempSync(join(tmpdir(), "p805-out-"));
    try {
      mkdirSync(join(root, "trial"));
      symlinkSync(outside, join(root, "trial", "link"));
      for (const dir of [outside, join(root, "trial", "link"), root, join(root, "trial", "..", "..")]) {
        const fake = fakeGit();
        expect(await code(port(fake.git, dir))).toBe("target_outside_root");
        expect(fake.calls).toEqual([]);
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it.runIf(foldsCase)("зеркала под другим регистром имени — тоже не копия", async () => {
    mkdirSync(join(root, "mirrors", "x"), { recursive: true });
    const fake = fakeGit();
    expect(await code(port(fake.git, join(root, "MIRRORS", "x")))).toBe("target_outside_root");
    expect(fake.calls).toEqual([]);
  });

  it("зеркала — не копия для переноса", async () => {
    mkdirSync(join(root, "mirrors", "x"), { recursive: true });
    const fake = fakeGit();
    expect(await code(port(fake.git, join(root, "mirrors", "x")))).toBe("target_outside_root");
  });

  it("clean_room — отказ без единого запуска git", async () => {
    const fake = fakeGit();
    expect(await code(port(fake.git, target(), { variant: "clean_room", license: null, importedPaths: [] }))).toBe("clean_room_port");
    expect(fake.calls).toEqual([]);
  });
});

describe("P8-05: запускатель получает закрытый перечень команд", () => {
  const argv = (command: GitCommand, cwd = "/srv/trial/copy") => gitArgv({ cwd, command });

  it("окружение запрещает чужую конфигурацию, запросы пароля и лишние протоколы", () => {
    expect(argv({ kind: "init_mirror" }).env).toEqual({
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:file",
      GIT_LITERAL_PATHSPECS: "1", GIT_ATTR_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: "/srv/trial", LC_ALL: "C",
    });
  });

  const DIFF = ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"];
  it.each<[GitCommand, string[]]>([
    [{ kind: "init_mirror" }, ["init", "--bare", "--quiet"]],
    [{ kind: "fetch_head", url: "https://example.test/a.git" },
      ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--", "https://example.test/a.git", "+HEAD:refs/upstream/head"]],
    [{ kind: "commit_exists", commit: BASE }, ["cat-file", "-e", `${BASE}^{commit}`]],
    [{ kind: "log", from: BASE, path: "plugins/a" },
      ["log", "--reverse", "--max-count=500", "--format=%H%x00%s%x00", `${BASE}..refs/upstream/head`, "--", "plugins/a"]],
    [{ kind: "show_file", rev: "head", path: "LICENSE" }, ["cat-file", "blob", "refs/upstream/head:LICENSE"]],
    [{ kind: "show_file", rev: C2, path: "a/LICENSE" }, ["cat-file", "blob", `${C2}:a/LICENSE`]],
    [{ kind: "diff_raw", from: BASE, to: C2, subdir: "." }, [...DIFF, "--raw", "--no-abbrev", "-z", BASE, C2, "--", "."]],
    [{ kind: "diff_raw", from: BASE, to: C2, subdir: "p/a" }, [...DIFF, "--raw", "--no-abbrev", "-z", "--relative=p/a/", BASE, C2, "--", "p/a"]],
    [{ kind: "diff_patch", from: BASE, to: C2, subdir: "p/a", paths: ["lib/q.ts"] },
      [...DIFF, "--binary", "--src-prefix=a/", "--dst-prefix=b/", "--relative=p/a/", BASE, C2, "--", "p/a/lib/q.ts"]],
    [{ kind: "diff_numstat", from: BASE, to: C2, subdir: "p/a" }, [...DIFF, "--numstat", "-z", "--relative=p/a/", BASE, C2, "--", "p/a"]],
    [{ kind: "apply_check" }, ["apply", "--check", "--whitespace=nowarn", "-"]],
    [{ kind: "apply" }, ["apply", "--whitespace=nowarn", "-"]],
  ])("%j", (command, args) => {
    const actual = argv(command).args;
    expect(actual.slice(-args.length)).toEqual(args);
    expect(actual.slice(0, -args.length)).toEqual(expect.arrayContaining([
      "core.hooksPath=/dev/null", "core.fsmonitor=false", "core.quotePath=false", "protocol.ext.allow=never", "transfer.fsckObjects=true",
      "hook.reference-transaction.enabled=false", "diff.ignoreSubmodules=none", "diff.algorithm=myers",
    ]));
  });

  it.each<[GitCommand]>([
    [{ kind: "fetch_head", url: "--upload-pack=id" }],
    [{ kind: "fetch_head", url: "ssh://example.test/a.git" }],
    [{ kind: "commit_exists", commit: "HEAD" }],
    [{ kind: "log", from: "--all", path: "." }],
    [{ kind: "log", from: BASE, path: "../x" }],
    [{ kind: "show_file", rev: "main", path: "LICENSE" }],
    [{ kind: "show_file", rev: C2, path: "/etc/hosts" }],
    [{ kind: "diff_patch", from: BASE, to: C2, subdir: ".", paths: ["--output=x/../y"] }],
    [{ kind: "rm" } as never],
  ])("не из перечня или с негодным аргументом: %j", (command) => {
    expect(() => argv(command)).toThrow(expect.objectContaining({ code: expect.stringMatching(/^(invalid_argument|source_refused)$/) }));
  });
});

// Данные реестра читаются здесь: тестам `src/core` файлы вне `src` недоступны.
describe("P8-05: реестр репозитория docs/upstreams/registry.json", () => {
  it("разбирается; доноры без файла лицензии — clean_room, перенесённых путей пока нет", () => {
    const parsed = parseRegistry(JSON.parse(readFileSync(new URL("../../../docs/upstreams/registry.json", import.meta.url), "utf8")));
    if (!parsed.ok) throw new Error(parsed.error.code);
    const checked = parsed.value.map(({ internalDependencies: _d, patchsets: _p, ...component }) => checkComponent(component));
    expect(checked.map((c) => (c.ok ? `${c.value.id}:${c.value.variant}` : c.error.code))).toEqual([
      "ultragoal:mechanism", "team:mechanism", "firstmate-crew:clean_room", "visual-workflows:mechanism", "specs:mechanism",
      "handoff:mechanism", "skills:clean_room", "context-health:clean_room", "agent-plugins:clean_room",
      "skill-library:clean_room", "skills-sync:clean_room",
    ]);
    expect(parsed.value.flatMap((c) => c.importedPaths)).toEqual([]);
  });
});
