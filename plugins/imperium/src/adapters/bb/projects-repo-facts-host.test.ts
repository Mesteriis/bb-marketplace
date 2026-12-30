// P3C-09: host-часть на настоящем git. Репозитории создаёт `tests/support/p3c-repo-facts.ts` во временном каталоге; сеть не
// нужна. Номера в названиях — проверки карточки.
import * as processSdk from "@get-bb/plugin-sdk/process";
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSandbox, type Sandbox } from "../../../tests/support/p3c-repo-facts.ts";
import {
  collectRepoFacts, commonArgs, createGitLaunch, createRepoFactsHandlers, createRepoGit, findGit, GIT_DIRECTORIES, gitEnv, repoFactsContract,
  type CollectDeps, type GitLaunch, type GitResult, type HostRepoAnswer, type LaunchOptions,
} from "./projects-repo-facts-host.ts";

let s: Sandbox;
beforeEach(() => void (s = createSandbox()));
afterEach(() => s.close());

/** Тот git, который выбрал бы сбор: для запусков мимо него. */
const GIT = await findGit(GIT_DIRECTORIES, "/nonexistent");
/** Запуск другой программой вместо git: пробы пределов и окружения. */
const other = (command: string): GitLaunch => (args, options) => createGitLaunch()(args, { ...options, command });

interface Launched {
  readonly args: readonly string[];
  readonly env: Record<string, string>;
  readonly cwd: string;
  readonly command: string;
}

/** Настоящий запуск с журналом: что и с каким окружением ушло git. `after` может подменить репозиторий между командами. */
function spying(after?: (args: readonly string[]) => void | Promise<void>): { launch: GitLaunch; launched: Launched[]; reading(): Launched[] } {
  const real = createGitLaunch();
  const launched: Launched[] = [];
  const launch: GitLaunch = async (args, options) => {
    launched.push({ args, env: options.env, cwd: options.cwd, command: options.command });
    const result = await real(args, options);
    await after?.(args);
    return result;
  };
  return { launch, launched, reading: () => launched.filter(({ args }) => args[0]?.startsWith("--git-dir=")) };
}

const collect = (path: string, anchorCommit?: string, deps: CollectDeps = {}) =>
  collectRepoFacts({ path, ...(anchorCommit === undefined ? {} : { anchorCommit }) }, { log: () => undefined, ...deps });

const facts = (answer: HostRepoAnswer) => {
  if (!answer.ok) throw new Error(`отказ: ${answer.reason}`);
  return answer;
};
const reason = (answer: HostRepoAnswer) => (answer.ok ? "ok" : answer.reason);

/** Репозиторий из одного коммита: все имена настроек — из перечня. */
async function plain(name = "repo", format?: "sha1" | "sha256") {
  const dir = await s.repo(name, format);
  const root = await s.commit(dir, "первый");
  return { dir, root };
}

/** Чужая история, полученная без слияния: коммит есть, но не предок. */
async function foreign(into: string) {
  const other = await plain("other");
  await s.git(into, "fetch", "-q", other.dir, "main");
  return other.root;
}

describe("(1)–(3), (8), (20), (22): что читается", () => {
  it("один корень: формат, текущий коммит, корни; без удалённого адреса source_ref null", async () => {
    const { dir, root } = await plain();
    expect(await collect(dir)).toEqual({ ok: true, objectFormat: "sha1", headCommit: root, roots: [root], incomplete: false, sourceRef: null });
  });

  it("два несвязанных корня после слияния — два; от коммита до слияния — один", async () => {
    const { dir, root } = await plain();
    await s.git(dir, "checkout", "-q", "--orphan", "side");
    const second = await s.commit(dir, "второй корень");
    await s.git(dir, "checkout", "-q", "main");
    await s.git(dir, "merge", "-q", "--allow-unrelated-histories", "-m", "слияние", "side");
    const read = facts(await collect(dir, root));
    expect([...read.roots].sort()).toEqual([root, second].sort());
    expect(read.anchor).toEqual({ commit: root, present: true, ancestor: true, roots: [root] });
  });

  it("клон даёт те же корни, несвязанный репозиторий — другие", async () => {
    const { dir, root } = await plain();
    await s.git(s.root, "clone", "-q", "--no-local", dir, "copy");
    const other = await plain("other");
    expect(facts(await collect(s.path("copy"))).roots).toEqual([root]);
    expect(facts(await collect(other.dir)).roots).toEqual([other.root]);
    expect(other.root).not.toBe(root);
  });

  it("пустой репозиторий: корней нет, история не неполна", async () => {
    const dir = await s.repo("empty");
    expect(facts(await collect(dir))).toMatchObject({ headCommit: null, roots: [], incomplete: false });
  });

  it("sha256: корень из 64 знаков", async () => {
    const { dir, root } = await plain("repo", "sha256");
    expect(root).toHaveLength(64);
    expect(await collect(dir)).toMatchObject({ ok: true, objectFormat: "sha256", headCommit: root, roots: [root] });
  });

  it("(20) идентификатор не той длины для формата в ответе git — commit_id_malformed", async () => {
    const { dir } = await plain("repo", "sha256");
    const real = createGitLaunch();
    const short: GitLaunch = async (args, options) =>
      args.includes("HEAD^{commit}") ? { code: 0, stdout: `${"1".repeat(40)}\n` } : real(args, options);
    expect(reason(await collect(dir, undefined, { launch: short }))).toBe("commit_id_malformed");
  });

  it("(9) адрес origin нормализуется на host: учётные данные до сервера не доходят", async () => {
    const { dir } = await plain();
    const secret = "s3cr" + "3t";
    s.configure(dir, 'remote "origin"', `url = https://user:${secret}@Example.COM/Org/Repo.git/?x=1#y`);
    const answer = await collect(dir);
    expect(facts(answer).sourceRef).toBe("https://example.com/Org/Repo");
    expect(JSON.stringify(answer)).not.toContain(secret);
  });
});

describe("(4)–(6): подмена истории отключена", () => {
  it("(4) объект-заместитель родителя корневого коммита корни не меняет; без отключения они другие", async () => {
    const { dir, root } = await plain();
    const fake = await foreign(dir);
    await s.git(dir, "replace", "--graft", root, fake);
    expect(facts(await collect(dir)).roots).toEqual([root]);
    expect((await s.git(dir, "rev-list", "--max-parents=0", "HEAD")).split("\n")).toEqual([fake]);
  });

  it("(5) прививка в .git/info/grafts корни не меняет; без отключения они другие", async () => {
    const { dir, root } = await plain();
    const fake = await foreign(dir);
    s.write(s.path("repo", ".git", "info", "grafts"), `${root} ${fake}\n`);
    expect(facts(await collect(dir)).roots).toEqual([root]);
    expect((await s.git(dir, "rev-list", "--max-parents=0", "HEAD")).split("\n")).toEqual([fake]);
  });

  it("(6) чужие GIT_DIR, GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES и GIT_GRAFT_FILE процесса не действуют", async () => {
    const { dir, root } = await plain();
    const other = await plain("other");
    const names = ["GIT_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_GRAFT_FILE"];
    const before = names.map((name) => process.env[name]);
    process.env.GIT_DIR = `${other.dir}/.git`;
    process.env.GIT_OBJECT_DIRECTORY = `${other.dir}/.git/objects`;
    process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = `${other.dir}/.git/objects`;
    process.env.GIT_GRAFT_FILE = `${other.dir}/grafts`;
    try {
      expect(facts(await collect(dir, other.root))).toMatchObject({ roots: [root], anchor: { present: false } });
    } finally {
      names.forEach((name, i) => (before[i] === undefined ? delete process.env[name] : (process.env[name] = before[i])));
    }
  });
});

describe("(7): неполная история", () => {
  it("клон с глубиной 1 и он же без файла неполной истории — признак, корней нет", async () => {
    const { dir } = await plain();
    await s.commit(dir, "второй");
    await s.git(s.root, "clone", "-q", "--depth", "1", `file://${dir}`, "shallow");
    // Адрес `file://` не из перечня форм (T1413-r1); здесь проверяется история, а не адрес.
    await s.git(s.path("shallow"), "remote", "set-url", "origin", dir);
    expect(facts(await collect(s.path("shallow")))).toMatchObject({ incomplete: true, roots: [] });
    // От опорного коммита корни тоже не отдаются: в таком клоне это были бы граничные коммиты.
    const cut = (await s.git(s.path("shallow"), "rev-parse", "HEAD")).trim();
    expect(facts(await collect(s.path("shallow"), cut)).anchor).toEqual({ commit: cut, present: true, ancestor: true, roots: [] });
    s.remove(s.path("shallow", ".git", "shallow"));
    expect(facts(await collect(s.path("shallow")))).toMatchObject({ incomplete: true, roots: [] });
  });
});

describe("(10), (29): опорный коммит", () => {
  it("родитель и сам текущий — предки; чужая история и потомок — нет; отсутствующий — нет", async () => {
    const { dir, root } = await plain();
    const head = await s.commit(dir, "второй");
    const anchor = async (commit: string) => facts(await collect(dir, commit)).anchor;
    expect(await anchor(root)).toEqual({ commit: root, present: true, ancestor: true, roots: [root] });
    expect(await anchor(head)).toEqual({ commit: head, present: true, ancestor: true, roots: [root] });
    const fake = await foreign(dir);
    expect(await anchor(fake)).toEqual({ commit: fake, present: true, ancestor: false, roots: [fake] });
    await s.git(dir, "checkout", "-q", root);
    expect(await anchor(head)).toEqual({ commit: head, present: true, ancestor: false, commonHistory: true, roots: [root] });
    const none = "0".repeat(40);
    expect(await anchor(none)).toEqual({ commit: none, present: false, ancestor: false, roots: [] });
  });

  it("(29) коммита нет: merge-base и rev-list от него не запускались", async () => {
    const { dir, root } = await plain();
    const none = "0".repeat(40);
    const spy = spying();
    await collect(dir, none, { launch: spy.launch });
    const commands = spy.reading().map(({ args }) => args.slice(commonArgs(dir).length));
    expect(commands.filter((args) => args.includes(none) || args.includes(`${none}^{commit}`))).toEqual([["cat-file", "-e", `${none}^{commit}`]]);
    expect(commands.filter((args) => args[0] === "rev-list")).toEqual([["rev-list", "--max-parents=0", root]]);
  });

  it.each([["не по форме", "HEAD"], ["не той длины для формата", "1".repeat(64)], ["с переводом строки", `${"1".repeat(40)}\n`]])(
    "аргумент-коммит %s — commit_id_malformed, команд с ним нет", async (_name, commit) => {
      const { dir } = await plain();
      const spy = spying();
      expect(reason(await collect(dir, commit, { launch: spy.launch }))).toBe("commit_id_malformed");
      expect(spy.launched.filter(({ args }) => args.some((a) => a === commit || a === `${commit}^{commit}`))).toEqual([]);
      // Не по форме ни для какого формата — не запускается вовсе ничего; чужая длина видна лишь после чтения формата.
      if (commit !== "1".repeat(64)) expect(spy.launched).toEqual([]);
    });
});

describe("(16): закрытый перечень команд и аргументы", () => {
  const COMMON = (real: string) => [
    `--git-dir=${real}/.git`, "-C", real, `--work-tree=${real}`, "--no-pager", "--no-replace-objects", "--no-optional-locks", "--no-lazy-fetch",
  ];

  it("аргументы сбора равны литералам, перечисление ключей — без общих аргументов", async () => {
    const { dir, root } = await plain();
    const spy = spying();
    await collect(dir, root, { launch: spy.launch });
    const listing = ["config", "--no-includes", "--file", `${dir}/.git/config`, "--list", "-z"];
    const reads = [
      ["rev-parse", "--show-object-format"], ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], ["rev-parse", "--is-shallow-repository"],
      ["rev-list", "--max-parents=0", root], ["cat-file", "-e", `${root}^{commit}`], ["merge-base", "--is-ancestor", root, root],
      ["rev-list", "--max-parents=0", root], ["config", "--get", "remote.origin.url"], ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    ];
    const [config, ...commands] = spy.launched.map(({ args }) => args);
    const prefix = commonArgs(dir);
    expect(config).toEqual(listing);
    expect(prefix.slice(0, 8)).toEqual(COMMON(dir));
    for (const command of commands) expect(command.slice(0, prefix.length)).toEqual(prefix);
    expect(commands.map((command) => command.slice(prefix.length))).toEqual(reads);
    expect(prefix).toEqual(expect.arrayContaining([
      "core.hooksPath=/dev/null", "core.fsmonitor=false", "protocol.allow=never", "core.quotePath=false",
      "core.commitGraph=false", "core.attributesFile=/dev/null", "core.excludesFile=/dev/null", "core.ignoreStat=false",
      "commit.gpgSign=false", "merge.default=text", "merge.conflictStyle=merge", "merge.renames=true",
      "merge.verifySignatures=false", "merge.renormalize=false", "log.showSignature=false", "rerere.enabled=false",
      "submodule.recurse=false", "maintenance.auto=false", "gc.auto=0", "advice.graftFileDeprecated=false",
      "diff.ignoreSubmodules=none", "diff.renames=true", "diff.algorithm=myers", "hook.reference-transaction.enabled=false",
    ]));
  });

  it.each([
    [["fetch"]], [["gc"]], [["config", "--add", "core.x", "1"]], [["rev-list", "--all"]], [["rev-list", "--max-parents=0", "HEAD"]],
    [["cat-file", "-p", "1".repeat(40)]], [["merge-base", "--is-ancestor", "HEAD", "1".repeat(40)]], [["config", "--get", "remote.origin.pushurl"]],
    [["rev-parse", "--verify", "--quiet", "HEAD^{commit}", "x"]], [["-c", "core.pager=x", "rev-parse", "--show-object-format"]], [[]],
  ])("%j — отказ до запуска", async (args) => {
    let runs = 0;
    const git = createRepoGit(async () => ((runs += 1), { code: 0, stdout: "" }), "/srv/x", GIT);
    await expect(git(args)).rejects.toThrow("git_failed");
    expect(runs).toBe(0);
  });
});

describe("(17): пределы", () => {
  const never: GitLaunch = (_args, options) => other(process.execPath)(["-e", "setTimeout(() => {}, 60000)"], options);

  it("команда не завершилась за предел — git_timeout", async () => {
    const { dir } = await plain();
    expect(reason(await collect(dir, undefined, { launch: never, limits: { commandMs: 200, totalMs: 5_000 } }))).toBe("git_timeout");
  });

  it("без своих пределов каждой команде даётся не больше 10 000 мс, первой — ровно столько", async () => {
    const { dir } = await plain();
    const given: number[] = [];
    const real = createGitLaunch();
    await collect(dir, undefined, { launch: (args, options) => (given.push(options.timeoutMs), real(args, options)) });
    expect(given[0]).toBe(10_000);
    expect(Math.max(...given)).toBe(10_000);
  });

  it("весь сбор дольше предела — git_timeout, следующих команд нет", async () => {
    const { dir } = await plain();
    let clock = 0;
    const spy = spying(() => void (clock += 11_000));
    expect(reason(await collect(dir, undefined, { launch: spy.launch, now: () => clock }))).toBe("git_timeout");
    expect(spy.launched).toHaveLength(3);
  });

  it("вывод больше 4 МиБ — git_output_too_large", async () => {
    const { dir } = await plain();
    const flood: GitLaunch = (_args, options) =>
      other(process.execPath)(["-e", "process.stdout.write('x'.repeat(5 * 1024 * 1024))"], options);
    expect(reason(await collect(dir, undefined, { launch: flood }))).toBe("git_output_too_large");
  });

  it("git не запускается — git_failed", async () => {
    const { dir } = await plain();
    expect(reason(await collect(dir, undefined, { launch: other(s.path("no-such-git")) }))).toBe("git_failed");
  });
});

describe("(18): окружение дочернего процесса", () => {
  const NAMES = [
    "GIT_ALLOW_PROTOCOL", "GIT_ASKPASS", "GIT_CEILING_DIRECTORIES", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_SYSTEM",
    "GIT_EDITOR", "GIT_GRAFT_FILE", "GIT_NO_LAZY_FETCH", "GIT_NO_REPLACE_OBJECTS", "GIT_OPTIONAL_LOCKS", "GIT_PAGER", "GIT_TERMINAL_PROMPT",
  ];

  it("из GIT_* — только перечень, значения по карточке", async () => {
    const planted = ["GIT_DIR", "GIT_OBJECT_DIRECTORY", "GIT_SSH_COMMAND", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"];
    const before = planted.map((name) => process.env[name]);
    for (const name of planted) process.env[name] = "1";
    try {
      const node = createGitLaunch();
      const script = "process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([n]) => n.startsWith('GIT_') || n === 'LC_ALL' || n === 'HOME' || n === 'XDG_CONFIG_HOME'))))";
      const out = JSON.parse((await node(["-e", script], { command: process.execPath, cwd: s.root, env: gitEnv("/srv/a/repo"), timeoutMs: 10_000 })).stdout) as Record<string, string>;
      expect(Object.keys(out).filter((name) => name.startsWith("GIT_")).sort()).toEqual(NAMES);
      expect(out).toMatchObject({
        GIT_ALLOW_PROTOCOL: "none", GIT_NO_LAZY_FETCH: "1", GIT_ASKPASS: "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null", GIT_GRAFT_FILE: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat", GIT_EDITOR: ":", GIT_CEILING_DIRECTORIES: "/srv/a", LC_ALL: "C",
      });
      expect([out.HOME, out.XDG_CONFIG_HOME]).toEqual([undefined, undefined]);
    } finally {
      planted.forEach((name, i) => (before[i] === undefined ? delete process.env[name] : (process.env[name] = before[i])));
    }
  });
});

describe("(19): единство снимка", () => {
  it("текущий коммит сменился за время чтения — repo_changed_during_read", async () => {
    const { dir } = await plain();
    const spy = spying(async (args) => {
      if (args.includes("remote.origin.url")) await s.commit(dir, "во время чтения");
    });
    expect(reason(await collect(dir, undefined, { launch: spy.launch }))).toBe("repo_changed_during_read");
  });

  it.each(["config", "config.worktree"])("файл %s изменён между первой и последней командой — тот же отказ", async (file) => {
    const { dir } = await plain();
    s.configure(dir, "extensions", "worktreeConfig = true");
    s.write(s.path("repo", ".git", "config.worktree"), "[core]\n\tbare = false\n");
    const spy = spying((args) => {
      if (args.includes("remote.origin.url")) s.write(s.path("repo", ".git", file), `${s.read(s.path("repo", ".git", file))}# правка\n`);
    });
    expect(reason(await collect(dir, undefined, { launch: spy.launch }))).toBe("repo_changed_during_read");
  });

  it("настройки изменились один раз — чтение повторено на месте и дало итог", async () => {
    const { dir } = await plain();
    let reads = 0;
    const spy = spying((args) => {
      if (args.includes("remote.origin.url") && ++reads === 1) s.configure(dir, 'branch "bb/thr_1"', "remote = .");
    });
    expect((await collect(dir, undefined, { launch: spy.launch })).ok).toBe(true);
    expect(reads).toBe(2);
  });

  it("настройки меняются при каждом чтении — отказ после трёх попыток", async () => {
    const { dir } = await plain();
    let reads = 0;
    const spy = spying((args) => {
      if (args.includes("remote.origin.url")) s.configure(dir, `branch "bb/thr_${++reads}"`, "remote = .");
    });
    expect(reason(await collect(dir, undefined, { launch: spy.launch }))).toBe("repo_changed_during_read");
    expect(reads).toBe(3);
  });

  it("отмена во время паузы сразу отдаёт отказ и освобождает очередь", async () => {
    const { dir } = await plain();
    const abort = new AbortController();
    let reads = 0;
    const spy = spying((args) => {
      if (!args.includes("remote.origin.url")) return;
      s.configure(dir, `branch "bb/thr_${++reads}"`, "remote = .");
      if (reads === 2) setTimeout(() => abort.abort(), 150);
    });
    let cancelledAt = 0;
    abort.signal.addEventListener("abort", () => void (cancelledAt = Date.now()));
    expect(reason(await collect(dir, undefined, { launch: spy.launch, signal: abort.signal }))).toBe("host_no_answer");
    expect(reads).toBe(2);
    expect(Date.now() - cancelledAt).toBeLessThan(200);
  });

  it("во время чтения появился commondir — отказ раскладки", async () => {
    const { dir } = await plain();
    const spy = spying((args) => {
      // Указывает на себя: команды git не замечают, отказывает повтор проверки раскладки.
      if (args.includes("remote.origin.url")) s.write(s.path("repo", ".git", "commondir"), ".\n");
    });
    expect(reason(await collect(dir, undefined, { launch: spy.launch }))).toBe("repo_layout_not_allowed");
  });
});

describe("(26), (27): раскладка репозитория", () => {
  const refused = async (path: string, expected = "repo_layout_not_allowed") => {
    const spy = spying();
    expect(reason(await collect(path, undefined, { launch: spy.launch }))).toBe(expected);
    expect(spy.reading()).toEqual([]);
  };

  it("ссылка на подкаталог чужого репозитория, голый репозиторий, файл и несуществующий путь — отказ", async () => {
    const other = await plain("other");
    s.write(s.path("other", "f0"), "x");
    await s.git(s.root, "init", "-q", `${other.dir}/inner`);
    s.remove(`${other.dir}/inner/.git`);
    s.link(`${other.dir}/inner`, s.path("into-other"));
    await refused(s.path("into-other"));
    await s.git(s.root, "init", "-q", "--bare", "bare.git");
    await refused(s.path("bare.git"));
    s.write(s.path("just-file"), "x");
    await refused(s.path("just-file"));
    await refused(s.path("nowhere"));
  });

  it("нет файла config — отказ раскладки, а не настроек", async () => {
    const { dir } = await plain();
    s.remove(`${dir}/.git/config`);
    await refused(dir);
  });

  it("относительный путь — source_path_invalid", async () => {
    expect(reason(await collect("repo"))).toBe("source_path_invalid");
  });

  it("ссылка на корень настоящего репозитория: читается настоящий путь", async () => {
    const { dir, root } = await plain();
    s.link(dir, s.path("alias"));
    const spy = spying();
    expect(facts(await collect(s.path("alias"), undefined, { launch: spy.launch })).roots).toEqual([root]);
    expect(spy.reading().every(({ args }) => args[0] === `--git-dir=${dir}/.git` && args[2] === dir)).toBe(true);
  });

  it.each([
    [".git — файл с адресом другого каталога", (dir: string, other: string) => {
      s.remove(`${dir}/.git`);
      s.write(`${dir}/.git`, `gitdir: ${other}/.git\n`);
    }],
    [".git — символическая ссылка", (dir: string, other: string) => {
      s.remove(`${dir}/.git`);
      s.link(`${other}/.git`, `${dir}/.git`);
    }],
    ["config — ссылка", (dir: string, other: string) => {
      s.remove(`${dir}/.git/config`);
      s.link(`${other}/.git/config`, `${dir}/.git/config`);
    }],
    ["HEAD — ссылка", (dir: string, other: string) => {
      s.remove(`${dir}/.git/HEAD`);
      s.link(`${other}/.git/HEAD`, `${dir}/.git/HEAD`);
    }],
    ["objects — ссылка", (dir: string, other: string) => {
      s.remove(`${dir}/.git/objects`);
      s.link(`${other}/.git/objects`, `${dir}/.git/objects`);
    }],
    ["objects/info/alternates", (dir: string, other: string) => s.write(`${dir}/.git/objects/info/alternates`, `${other}/.git/objects\n`)],
    ["objects/info/http-alternates", (dir: string) => s.write(`${dir}/.git/objects/info/http-alternates`, "http://example.invalid/o\n")],
    ["commondir", (dir: string, other: string) => s.write(`${dir}/.git/commondir`, `${other}/.git\n`)],
    ["alternates — оборванная ссылка", (dir: string) => s.link("/nowhere-at-all", `${dir}/.git/objects/info/alternates`)],
  ])("%s — отказ, читающих команд 0", async (_name, damage) => {
    const { dir } = await plain();
    const other = await plain("other");
    damage(dir, other.dir);
    await refused(dir);
  });

  it("config.worktree — ссылка при extensions.worktreeConfig — отказ", async () => {
    const { dir } = await plain();
    const other = await plain("other");
    s.configure(dir, "extensions", "worktreeConfig = true");
    s.link(`${other.dir}/.git/config`, `${dir}/.git/config.worktree`);
    await refused(dir);
  });
});

describe("(28): перечень настроек", () => {
  const attempt = async (section: string, lines: string[]) => {
    const { dir } = await plain();
    s.configure(dir, section, ...lines);
    const spy = spying();
    const log: string[] = [];
    const answer = await collect(dir, undefined, { launch: spy.launch, log: (line) => log.push(line) });
    return { answer, reading: spy.reading(), log };
  };
  const VALUE = "value-" + "marker";

  // Git 2.55: git-config(1), git-hook(1) и gitattributes(5). Здесь только имена и инертные значения.
  it.each([
    ["alias", "example", "alias.*"], ['alias "fixture"', "command", "alias.*"],
    ['browser "fixture"', "cmd", "browser.*.cmd"], ['browser "fixture"', "path", "browser.*.path"],
    ['difftool "fixture"', "cmd", "difftool.*.cmd"], ['difftool "fixture"', "path", "difftool.*.path"],
    ['filter "fixture"', "clean", "filter.*.clean"], ['filter "fixture"', "smudge", "filter.*.smudge"],
    ['filter "fixture"', "process", "filter.*.process"], ["gc", "recentObjectsHook", "gc.recentObjectsHook"],
    ['guitool "fixture"', "cmd", "guitool.*.cmd"],
    ['hook "fixture"', "command", "hook.*.command"], ['hook "fixture"', "event", "hook.*.event"],
    ["imap", "tunnel", "imap.tunnel"], ["include", "path", "include.path"],
    ['includeIf "gitdir:/fixture"', "path", "includeIf.*.path"], ["interactive", "diffFilter", "interactive.difffilter"],
    ['man "fixture"', "cmd", "man.*.cmd"], ['man "fixture"', "path", "man.*.path"],
    ['merge "fixture"', "driver", "merge.*.driver"],
    ['mergetool "fixture"', "cmd", "mergetool.*.cmd"], ['mergetool "fixture"', "path", "mergetool.*.path"],
    ["pager", "diff", "pager.diff"],
    ["sendemail", "smtpServer", "sendemail.smtpserver"], ["sendemail", "toCmd", "sendemail.tocmd"],
    ["sendemail", "ccCmd", "sendemail.cccmd"], ["sendemail", "headerCmd", "sendemail.headercmd"],
    ["sequence", "editor", "sequence.editor"], ['submodule "fixture"', "update", "submodule.*.update"],
    ['trailer "fixture"', "cmd", "trailer.*.cmd"], ['trailer "fixture"', "command", "trailer.*.command"],
    ["uploadpack", "packObjectsHook", "uploadpack.packobjectshook"], ['url "fixture"', "insteadOf", "url.*.insteadOf"],
  ])("[%s] %s: команды в репозитории и запись маркера исключены", async (section, key, setting) => {
    const marker = s.path("git-config-marker");
    const { answer, reading } = await attempt(section, [`${key} = ${marker}`]);
    expect(answer).toEqual({ ok: false, reason: "repo_config_not_allowed", setting, configFile: ".git/config" });
    expect(reading).toEqual([]);
    expect(s.exists(marker)).toBe(false);
  });

  it("неизвестный ключ раздела merge отклоняется до команд репозитория", async () => {
    const { answer, reading } = await attempt('merge "тест"', [`futureOption = ${VALUE}`]);
    expect(answer).toEqual({ ok: false, reason: "repo_config_not_allowed", setting: "merge.*.futureoption", configFile: ".git/config" });
    expect(reading).toEqual([]);
  });

  it("beads.role проходит: установленный Git не читает раздел сторонней программы", async () => {
    const { answer, log } = await attempt("beads", ["role = maintainer"]);
    expect(answer).toMatchObject({ ok: true });
    expect(log).toEqual([]);
  });

  const HELP_TEXT = "core.fileMode\nremote.<name>.url\n";

  function fakeHelp(readHelp: (options: LaunchOptions) => GitResult | Promise<GitResult>) {
    const directory = s.path("fake-git");
    mkdirSync(directory);
    s.write(join(directory, "git"), "", 0o755);
    const real = createGitLaunch();
    const help: Launched[] = [];
    const launch: GitLaunch = async (args, options) => {
      if (args.at(-2) !== "help" || args.at(-1) !== "--config") return real(args, { ...options, command: GIT });
      expect(readdirSync(options.cwd)).toEqual([]);
      help.push({ args, ...options });
      return readHelp(options);
    };
    return { deps: { launch, gitDirectories: [directory] }, help };
  }

  it("раздел из справки подставного Git отклоняется; справка читается один раз в изоляции", async () => {
    const { dir } = await plain();
    s.configure(dir, "future", "option = fixture");
    const { deps, help } = fakeHelp(() => ({ code: 0, stdout: `${HELP_TEXT}future.someOtherKey\n\n'git help config' for more information\n` }));
    const refusal = { ok: false, reason: "repo_config_not_allowed", setting: "future.option", configFile: ".git/config" };
    expect(await collect(dir, undefined, deps)).toEqual(refusal);
    expect(await collect(dir, undefined, deps)).toEqual(refusal);
    expect(help).toEqual([expect.objectContaining({
      args: expect.arrayContaining(["--no-pager", "protocol.allow=never", "core.hooksPath=/dev/null", "help", "--config"]),
      env: expect.objectContaining({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" }),
    })]);
  });

  it.each([[129, ""], [0, "core.fileMode\nошибка\n"]])("после сбоя справки (код %j) следующий сбор читает её снова", async (code, stdout) => {
    const { dir } = await plain();
    s.configure(dir, "beads", "role = maintainer");
    let attempts = 0;
    const { deps, help } = fakeHelp(() => attempts++ === 0 ? { code, stdout } : { code: 0, stdout: HELP_TEXT });
    expect(await collect(dir, undefined, deps)).toEqual({
      ok: false, reason: "repo_config_not_allowed", setting: "beads.role", configFile: ".git/config",
    });
    expect(await collect(dir, undefined, deps)).toMatchObject({ ok: true });
    expect(help).toHaveLength(2);
  });

  it("отмена первого сбора не останавливает общую справку для соседнего проекта", async () => {
    const { dir: first } = await plain("first");
    const { dir: second } = await plain("second");
    s.configure(first, "beads", "role = maintainer");
    s.configure(second, "beads", "role = maintainer");
    let release!: () => void;
    const ready = new Promise<GitResult>((resolve) => (release = () => resolve({ code: 0, stdout: HELP_TEXT })));
    const { deps, help } = fakeHelp(({ signal }) => Promise.race([
      ready,
      new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("отмена процесса")), { once: true })),
    ]));
    const controller = new AbortController();
    const cancelled = collect(first, undefined, { ...deps, signal: controller.signal });
    let otherRead = false;
    const otherLaunch: GitLaunch = async (args, options) => {
      const result = await deps.launch(args, options);
      if (args[0] === "config") otherRead = true;
      return result;
    };
    let neighbour: Promise<HostRepoAnswer> | undefined;
    try {
      await vi.waitFor(() => expect(help).toHaveLength(1));
      neighbour = collect(second, undefined, { ...deps, launch: otherLaunch });
      await vi.waitFor(() => expect(otherRead).toBe(true));
      controller.abort();
      let firstAnswer: HostRepoAnswer | undefined;
      void cancelled.then((answer) => (firstAnswer = answer));
      await vi.waitFor(() => expect(firstAnswer).toEqual({ ok: false, reason: "host_no_answer" }));
    } finally {
      release();
      await Promise.all([cancelled, neighbour]);
    }
    expect(await neighbour).toMatchObject({ ok: true });
    expect(await collect(first, undefined, deps)).toMatchObject({ ok: true });
    expect(help).toHaveLength(1);
  });

  it("hook всегда отклоняется, в том числе если его нет в справке Git", async () => {
    const { dir } = await plain();
    s.configure(dir, "beads", "role = maintainer");
    const { deps, help } = fakeHelp(() => ({ code: 0, stdout: HELP_TEXT }));
    expect(await collect(dir, undefined, deps)).toMatchObject({ ok: true });
    s.configure(dir, 'hook "fixture"', "command = inert");
    expect(await collect(dir, undefined, deps)).toEqual({
      ok: false, reason: "repo_config_not_allowed", setting: "hook.*.command", configFile: ".git/config",
    });
    expect(help).toHaveLength(1);
  });

  it("из повторов core.sparseCheckout действует последнее значение", async () => {
    expect((await attempt("core", ["sparseCheckout = true", "sparseCheckout = false"])).answer).toMatchObject({ ok: true });
  });

  it("неподдерживаемый адрес называет файл с последним значением", async () => {
    const { dir } = await plain();
    s.configure(dir, "extensions", "worktreeConfig = true");
    s.configure(dir, 'remote "origin"', "url = https://git.example/org/web.git");
    s.write(`${dir}/.git/config.worktree`, '[remote "origin"]\n\turl = relative/path\n');
    expect(await collect(dir)).toEqual({
      ok: false, reason: "repo_config_not_allowed", setting: "remote.origin.url", configFile: ".git/config.worktree",
    });
  });

  it.each([
    ['filter "x"', "clean", "filter.*.clean"], ['filter "x"', "smudge", "filter.*.smudge"],
    ['filter "x"', "process", "filter.*.process"], ['merge "x"', "driver", "merge.*.driver"], ["alias", "st", "alias.*"],
    ['url "x"', "insteadOf", "url.*.insteadOf"], ['remote "origin"', "promisor", "remote.*.promisor"],
    ["extensions", "partialClone", "extensions.partialClone"], ["include", "path", "include.path"],
    ['includeIf "gitdir:/"', "path", "includeIf.*.path"], ['branch "main"', "mergeOptions", "branch.*.mergeOptions"],
  ])("[%s] %s — отказ называет ключ и файл, читающих команд нет", async (section, key, setting) => {
    const { answer, reading, log } = await attempt(section, [`${key} = ${VALUE}`]);
    expect(answer).toEqual({ ok: false, reason: "repo_config_not_allowed", setting, configFile: ".git/config" });
    expect(reading).toEqual([]);
    expect(log).toHaveLength(1);
    expect(log.join()).not.toContain(VALUE);
  });

  it.each([["credential", "helper = store"], ['credential "https://u:pw@git.example"', "helper = store"], ["credential", "username = bob"]])(
    "[%s] %s — локальным операциям не мешает", async (section, line) => {
      const { answer, log } = await attempt(section, [line]);
      expect(answer).toMatchObject({ ok: true });
      expect(log).toEqual([]);
    },
  );

  it("локальный помощник остаётся в конфигурации, команды Империума сбрасывают список помощников", async () => {
    const { dir } = await plain();
    s.configure(dir, "credential", "helper = store");
    const spy = spying();
    expect(await collect(dir, undefined, { launch: spy.launch })).toMatchObject({ ok: true });
    expect(spy.reading().length).toBeGreaterThan(0);
    for (const { args } of spy.reading()) expect(args).toContain("credential.helper=");
    expect(await s.run(dir, [...commonArgs(dir), "config", "--get-all", "credential.helper"]))
      .toMatchObject({ code: 0, stdout: "store\n\n" });
    expect(await s.git(dir, "config", "--local", "--get-all", "credential.helper")).toBe("store");
  });

  it("обычный репозиторий с удалённым адресом и ключами BB и gh — снимок отдан", async () => {
    const { dir } = await plain();
    await s.git(dir, "remote", "add", "origin", "https://git.example/org/web.git");
    s.configure(dir, 'branch "feature/x"', "bbowned = true", "remote = origin", "merge = refs/heads/feature/x", "rebase = true");
    s.configure(dir, 'branch "main"', "bbowned = false");
    s.configure(dir, 'remote "origin"', "gh-resolved = base", "pushurl = https://git.example/org/web.git");
    s.configure(dir, "core", "autocrlf = input", "eol = lf", "symlinks = true", "precomposeunicode = true", "ignorecase = true");
    s.configure(dir, "user", "name = a", "email = a@example.invalid");
    s.configure(dir, "init", "defaultBranch = main");
    s.configure(dir, "pull", "rebase = true", "ff = only");
    s.configure(dir, "push", "default = simple");
    s.configure(dir, 'branch "feature/x"', "gh-merge-base = main");
    s.configure(dir, "gc", "auto = 0");
    s.configure(dir, "fetch", "prune = true");
    s.configure(dir, "commit", "gpgsign = true");
    s.configure(dir, "lfs", "fetchexclude = assets/**");
    s.configure(dir, "credential", "helper = store");
    s.configure(dir, 'url "ssh://git.example/"', "pushInsteadOf = https://git.example/");
    expect(await collect(dir)).toMatchObject({ ok: true, sourceRef: "https://git.example/org/web", incomplete: false });
  });

  it("core.hooksPath и core.sshCommand — переопределены нами либо не исполняются: отказа нет, в любом регистре", async () => {
    const { answer, log } = await attempt("CORE", ["HOOKSPATH = .husky", "SSHCOMMAND = ssh -i key"]);
    expect(answer).toMatchObject({ ok: true });
    expect(log).toEqual([]);
  });

  it("значение метки BB не управляет командами Империума", async () => {
    expect(reason((await attempt('branch "main"', ["bbowned = yes"])).answer)).toBe("ok");
  });

  it.each([
    ["без файла config.worktree", undefined, "ok"],
    ["с core.bare в config.worktree", "[core]\n\tbare = false\n", "ok"],
    ["с core.pager в config.worktree", "[core]\n\tpager = x\n", "ok"],
    ["с core.sshCommand и core.hooksPath в config.worktree", "[core]\n\tsshCommand = x\n\thooksPath = y\n", "ok"],
    ["с include.path в config.worktree", "[include]\n\tpath = /x\n", "repo_config_not_allowed"],
  ])("extensions.worktreeConfig %s", async (_name, content, expected) => {
    const { dir } = await plain();
    s.configure(dir, "extensions", "worktreeConfig = true");
    if (content !== undefined) s.write(`${dir}/.git/config.worktree`, content);
    const spy = spying();
    expect(reason(await collect(dir, undefined, { launch: spy.launch }))).toBe(expected);
    if (expected !== "ok") expect(spy.reading()).toEqual([]);
    if (content !== undefined && expected === "ok") {
      expect(spy.launched[1]!.args).toEqual(["config", "--no-includes", "--file", `${dir}/.git/config.worktree`, "--list", "-z"]);
    }
  });

  it("файл настроек ровно 1 МиБ принят, на один байт больше — отказ с именем файла до запуска Git", async () => {
    const { dir } = await plain();
    const size = s.read(`${dir}/.git/config`).length;
    s.write(`${dir}/.git/config`, `${s.read(`${dir}/.git/config`)}#${"x".repeat(1_048_576 - size - 1)}`);
    expect(reason(await collect(dir))).toBe("ok");
    s.write(`${dir}/.git/config`, `${s.read(`${dir}/.git/config`)}x`);
    const spy = spying();
    expect(await collect(dir, undefined, { launch: spy.launch })).toEqual({
      ok: false, reason: "repo_config_not_allowed", configFile: ".git/config", configIssue: "too_large",
    });
    expect(spy.launched).toEqual([]);
  });

  it("условное подключение в config.worktree называет ключ и файл, без пути из подраздела", async () => {
    const { dir } = await plain();
    await s.git(dir, "config", "extensions.worktreeConfig", "true");
    s.write(`${dir}/.git/config.worktree`, '[includeIf "gitdir:/private/fixture"]\n\tpath = /private/fixture/settings\n');
    expect(await collect(dir)).toEqual({
      ok: false, reason: "repo_config_not_allowed", setting: "includeIf.*.path", configFile: ".git/config.worktree",
    });
  });

  it("активное разреженное рабочее дерево получает точную причину отказа", async () => {
    const { dir } = await plain();
    await s.git(dir, "sparse-checkout", "set", "src");
    expect(await collect(dir)).toEqual({
      ok: false, reason: "repo_config_not_allowed", setting: "core.sparseCheckout", configFile: ".git/config.worktree",
    });
    await s.git(dir, "sparse-checkout", "disable");
    expect(await collect(dir)).toMatchObject({ ok: true, incomplete: false });
  });

  it("настройки, не разбираемые git, — repo_config_not_allowed", async () => {
    const { dir } = await plain();
    s.write(`${dir}/.git/config`, "[core\nbroken");
    expect(reason(await collect(dir))).toBe("repo_config_not_allowed");
  });

  it("(21) частичный клон — отказ на настройках, читающих команд 0", async () => {
    const { dir } = await plain();
    s.configure(dir, "extensions", "partialClone = origin");
    const spy = spying();
    expect(reason(await collect(dir, undefined, { launch: spy.launch }))).toBe("repo_config_not_allowed");
    expect(spy.reading()).toEqual([]);
  });
});

describe("(13) и враждебные репозитории: свидетель не запущен", () => {
  type Hostile = (dir: string, script: string) => void | Promise<void>;
  /** Настройка и обычная команда git, которая без защиты запустила бы свидетеля (контроль); `null` — контроля нет. */
  const HOSTILE: ReadonlyArray<readonly [string, Hostile, ((dir: string) => Promise<unknown>) | null]> = [
    ["include.path", (dir, script) => {
      s.write(s.path("included"), `[core]\n\tfsmonitor = ${script}\n`);
      s.configure(dir, "include", `path = ${s.path("included")}`);
    }, (dir) => s.run(dir, ["status"])],
    ["includeIf.path", (dir, script) => {
      s.write(s.path("included"), `[core]\n\tfsmonitor = ${script}\n`);
      s.configure(dir, `includeIf "gitdir:${dir}/.git"`, `path = ${s.path("included")}`);
    }, (dir) => s.run(dir, ["status"])],
    ["filter.x.clean", (dir, script) => {
      s.configure(dir, 'filter "x"', `clean = ${script}`);
      s.write(`${dir}/.gitattributes`, "*.txt filter=x\n");
    }, (dir) => s.commit(dir, "фильтр")],
    ["alias", (dir, script) => s.configure(dir, "alias", `st = !${script}`), (dir) => s.run(dir, ["st"])],
    ["url.insteadOf и protocol.ext", (dir, script) => {
      s.configure(dir, 'protocol "ext"', "allow = always");
      s.configure(dir, `url "ext::${script} "`, "insteadOf = safe:");
      s.configure(dir, 'remote "origin"', "url = safe:x");
    }, (dir) => s.run(dir, ["ls-remote", "origin"])],
    ["merge.x.driver", (dir, script) => s.configure(dir, 'merge "x"', `driver = ${script}`), null],
  ];

  /** Эти настройки снимку не мешают: git получает их от нас переопределёнными либо локально не исполняет. */
  const TOLERATED: ReadonlyArray<readonly [string, Hostile, ((dir: string) => Promise<unknown>) | null]> = [
    ["core.fsmonitor", (dir, script) => s.configure(dir, "core", `fsmonitor = ${script}`), (dir) => s.run(dir, ["status"])],
    ["core.gitProxy", (dir, script) => s.configure(dir, "core", `gitProxy = ${script}`), null],
    ["core.pager", (dir, script) => s.configure(dir, "core", `pager = ${script}`), null],
    ["core.editor", (dir, script) => s.configure(dir, "core", `editor = ${script}`), (dir) => s.run(dir, ["commit", "--allow-empty"])],
    ["diff.external", (dir, script) => {
      s.configure(dir, "diff", `external = ${script}`);
      s.write(`${dir}/f1.txt`, "правка после коммита, другой длины\n");
    }, (dir) => s.run(dir, ["diff"])],
    ["credential.helper", (dir, script) => s.configure(dir, "credential", `helper = !${script}`),
      (dir) => s.run(dir, ["credential", "fill"], {}, "protocol=https\nhost=example.invalid\n\n")],
    ["remote.uploadpack", (dir, script) => {
      s.configure(dir, 'remote "origin"', `url = ${dir}`, `uploadpack = ${script}`);
    }, (dir) => s.run(dir, ["ls-remote", "origin"])],
    ["core.askPass", (dir, script) => s.configure(dir, "core", `askPass = ${script}`),
      (dir) => s.run(dir, ["credential", "fill"], {}, "protocol=https\nhost=example.invalid\n\n")],
    ["core.alternateRefsCommand", (dir, script) => s.configure(dir, "core", `alternateRefsCommand = ${script}`), null],
    ["http.proxy и remote.vcs", (dir, script) => s.configure(dir, 'remote "origin"', `vcs = ${script}`), null],
    ["core.hooksPath", (dir, script) => {
      s.write(s.path("hooks-post-commit"), "");
      s.remove(s.path("hooks-post-commit"));
      s.link(s.root, s.path("hooks"));
      s.write(s.path("post-commit"), `#!/bin/sh\nexec ${script}\n`, 0o755);
      s.configure(dir, "core", `hooksPath = ${s.path("hooks")}`);
    }, (dir) => s.commit(dir, "хук")],
    ["core.sshCommand", (dir, script) => {
      s.configure(dir, "core", `sshCommand = ${script}`);
      s.configure(dir, 'remote "origin"', "url = ssh://example.invalid/x");
    }, (dir) => s.run(dir, ["ls-remote", "origin"])],
  ];

  it.each(TOLERATED)("%s: снимок отдан, свидетель не запущен", async (_name, poison, control) => {
    const { dir, root } = await plain();
    await s.commit(dir, "второй");
    const witness = s.witness("tolerated");
    await poison(dir, witness.script);
    expect(facts(await collect(dir, root)).roots).toEqual([root]);
    expect(witness.ran()).toBe(false);
    if (control !== null) {
      await control(dir);
      expect(witness.ran(), "контроль: обычный git свидетеля запускает").toBe(true);
    }
  });

  it.each(HOSTILE)("%s: отказ repo_config_not_allowed, свидетель не запущен", async (_name, poison, control) => {
    const { dir, root } = await plain();
    await s.commit(dir, "второй");
    const witness = s.witness("witness");
    await poison(dir, witness.script);
    expect(reason(await collect(dir, root))).toBe("repo_config_not_allowed");
    // Вторая линия: читающие команды с общими аргументами и окружением карточки, минуя перечень настроек.
    const git = createRepoGit(createGitLaunch(), dir, GIT);
    for (const args of [
      ["rev-parse", "--show-object-format"], ["rev-parse", "--is-shallow-repository"], ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
      ["rev-list", "--max-parents=0", root], ["cat-file", "-e", `${root}^{commit}`], ["merge-base", "--is-ancestor", root, root],
      ["config", "--get", "remote.origin.url"],
    ]) await git(args).catch(() => undefined);
    expect(witness.ran()).toBe(false);
    if (control === null) return;
    await control(dir);
    expect(witness.ran(), "контроль: без защиты свидетель запускается").toBe(true);
  });

  it("(13) перехватчики в .git/hooks при сборе не запускаются", async () => {
    const { dir, root } = await plain();
    const witness = s.witness("hook");
    for (const hook of ["post-index-change", "reference-transaction", "post-checkout", "fsmonitor-watchman"]) {
      s.write(`${dir}/.git/hooks/${hook}`, `#!/bin/sh\nexec ${witness.script}\n`, 0o755);
    }
    expect(facts(await collect(dir, root)).roots).toEqual([root]);
    expect(witness.ran()).toBe(false);
  });
});

describe("(24), (25): пробы находок ревью", () => {
  it("(24) внешний транспорт: отказ на настройках; прямой запуск с окружением карточки свидетеля не запускает, без него — запускает", async () => {
    const { dir } = await plain();
    const witness = s.witness("ext");
    s.configure(dir, "core", "repositoryformatversion = 1");
    s.configure(dir, "extensions", "partialClone = origin");
    s.configure(dir, 'remote "origin"', "promisor = true", `url = ext::${witness.script}`);
    s.configure(dir, 'protocol "ext"', "allow = always");
    const missing = "1".repeat(40);
    const spy = spying();
    expect(reason(await collect(dir, missing, { launch: spy.launch }))).toBe("repo_config_not_allowed");
    expect(spy.reading()).toEqual([]);
    const launch = createGitLaunch();
    for (const args of [["cat-file", "-e", `${missing}^{commit}`], ["merge-base", "--is-ancestor", missing, missing]]) {
      const result = await launch([...commonArgs(dir), ...args], { command: GIT, cwd: dir, env: gitEnv(dir), timeoutMs: 10_000 });
      expect(result.code).not.toBe(0);
    }
    expect(witness.ran()).toBe(false);
    const { GIT_ALLOW_PROTOCOL: _a, GIT_NO_LAZY_FETCH: _n, ...loose } = gitEnv(dir);
    const unprotected = commonArgs(dir).filter((arg) => arg !== "--no-lazy-fetch");
    unprotected.splice(unprotected.indexOf("protocol.allow=never") - 1, 2);
    await s.run(dir, [...unprotected, "cat-file", "-e", `${missing}^{commit}`], { ...loose, GIT_ALLOW_PROTOCOL: undefined, GIT_NO_LAZY_FETCH: undefined });
    expect(witness.ran(), "контроль: без запретов транспорт запускается").toBe(true);
  });

  it("(25) подменённый граф коммитов корни и предка не меняет; без отключения — меняет", async () => {
    const { dir, root } = await plain();
    const head = await s.commit(dir, "второй");
    const fake = await foreign(dir);
    await s.poisonGraph(dir, head, fake);
    const direct = await s.run(dir, ["-c", "core.commitGraph=true", "rev-list", "--max-parents=0", head]);
    expect(direct.stdout.trim().split("\n"), "контроль: граф подменяет корни").toEqual([fake]);
    expect((await s.run(dir, ["-c", "core.commitGraph=true", "merge-base", "--is-ancestor", fake, head])).code).toBe(0);
    expect(facts(await collect(dir, fake))).toMatchObject({ roots: [root], anchor: { present: true, ancestor: false, roots: [fake] } });
    s.configure(dir, "core", "commitGraph = true");
    expect(facts(await collect(dir)).roots).toEqual([root]);
  });
});

describe("помощник репозиториев теста", () => {
  it("команда, не читающая вход, не даёт необработанной ошибки записи", async () => {
    const { dir } = await plain();
    expect((await s.run(dir, ["--version"], {}, "x".repeat(4 * 1024 * 1024))).code).toBe(0);
  });
});

describe("обработчик host", () => {
  it("контракт принимает только путь и опорный коммит; ответ проходит схему выхода", async () => {
    const { dir, root } = await plain();
    const handlers = createRepoFactsHandlers({ log: () => undefined });
    const context = { signal: new AbortController().signal };
    const input = repoFactsContract.collectRepoFacts.input.parse({ path: dir });
    const answer = await handlers.collectRepoFacts(input, context);
    expect(repoFactsContract.collectRepoFacts.output.parse(answer)).toMatchObject({ ok: true, roots: [root] });
    expect(repoFactsContract.collectRepoFacts.input.safeParse({ path: dir, args: ["gc"] }).success).toBe(false);
    expect(repoFactsContract.collectRepoFacts.output.safeParse({ ok: false, reason: "fatal: x" }).success).toBe(false);
  });

  it("отменённый вызов — отказ без запуска git", async () => {
    const { dir } = await plain();
    const spy = spying();
    const controller = new AbortController();
    controller.abort();
    const answer = await createRepoFactsHandlers({ launch: spy.launch }).collectRepoFacts({ path: dir }, { signal: controller.signal });
    expect([answer, spy.launched]).toEqual([{ ok: false, reason: "host_no_answer" }, []]);
  });
});

describe("D760-к: config.worktree читаемого дерева — тем же перечнем, что config", () => {
  const prepared = async (content: string | null) => {
    const { dir, root } = await plain();
    s.configure(dir, "core", "repositoryformatversion = 1");
    s.configure(dir, "extensions", "worktreeConfig = true");
    if (content !== null) s.write(`${dir}/.git/config.worktree`, content);
    return { dir, root };
  };
  const refused = async (dir: string, expected: string) => {
    const spy = spying();
    expect(reason(await collect(dir, undefined, { launch: spy.launch }))).toBe(expected);
    expect(spy.reading()).toEqual([]);
  };

  it("fsmonitor в config.worktree перекрыт, свидетель не запущен; без защиты он запускается", async () => {
    const witness = s.witness("worktree");
    const { dir } = await prepared(`[core]\n\tfsmonitor = ${witness.script}\n`);
    expect(reason(await collect(dir))).toBe("ok");
    const git = createRepoGit(createGitLaunch(), dir, GIT);
    for (const args of [["rev-parse", "--show-object-format"], ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]]) await git(args).catch(() => undefined);
    expect(witness.ran()).toBe(false);
    await s.run(dir, ["status"]);
    expect(witness.ran()).toBe(true);
  });

  it("порча — отказ", async () => refused((await prepared("[core\nbroken")).dir, "repo_config_not_allowed"));

  it("нечитаемый файл — отказ", async () => {
    const { dir } = await prepared("[core]\n\tbare = false\n");
    s.write(`${dir}/.git/config.worktree`, "[core]\n\tbare = false\n", 0o000);
    await refused(dir, "repo_layout_not_allowed");
  });

  it("каталог вместо файла — отказ", async () => {
    const { dir } = await prepared(null);
    await s.git(s.root, "init", "-q", `${dir}/.git/config.worktree`);
    await refused(dir, "repo_layout_not_allowed");
  });
});

describe("D760-к: имя подраздела наружу не выходит; null — только «адреса нет»", () => {
  it("подраздел запрещённого ключа нет ни в ответе, ни в логе", async () => {
    const { dir } = await plain();
    const marker = "sub" + "marker";
    s.configure(dir, `url "https://${marker}@git.example/"`, "insteadOf = x:");
    const log: string[] = [];
    const answer = await collect(dir, undefined, { log: (line) => log.push(line) });
    expect(JSON.stringify([answer, log])).not.toContain(marker);
    expect(log).toEqual(["repo_config_not_allowed: url.*.insteadof"]);
  });

  it("адрес не прочитан (сбой команды) — отказ, а не null", async () => {
    const { dir } = await plain();
    const real = createGitLaunch();
    const broken: GitLaunch = async (args, options) => (args.includes("remote.origin.url") ? { code: 128, stdout: "" } : real(args, options));
    expect(reason(await collect(dir, undefined, { launch: broken }))).toBe("git_failed");
  });

  it.each(["ext::sh -c true", "transport::x", "http://git.example/o", "relative/path", "https:/u@git.example/o", "file:///srv/mirror.git"])("неразобранный адрес %j — отказ настроек, а не null", async (url) => {
    const { dir } = await plain();
    s.configure(dir, 'remote "origin"', `url = ${url}`);
    expect(reason(await collect(dir))).toBe("repo_config_not_allowed");
  });
});

const layoutRefused = async (path: string, expected = "repo_layout_not_allowed", anchor?: string) => {
  const spy = spying();
  expect(reason(await collect(path, anchor, { launch: spy.launch }))).toBe(expected);
  expect(spy.reading()).toEqual([]);
};

describe("T1419-r1 (1): git — по абсолютному пути из закрытого перечня, а не по PATH оболочки", () => {
  /** Подставной `git`: оставляет след и отказывает. */
  const plant = (...parts: string[]): string => {
    const file = s.path(...parts);
    mkdirSync(dirname(file), { recursive: true });
    s.write(file, `#!/bin/sh\n: > '${s.path("planted-ran")}'\nexit 1\n`, 0o755);
    return file;
  };
  const RELATIVE = [".", "node_modules/.bin", "sub", "../beside", ""];
  /** Как если бы в `PATH` оболочки владельца раньше всего стояли относительные записи. */
  const shellPath = ((command: string, args: string[], options: { env?: Record<string, string> }) =>
    processSdk.experimental_spawnHostProcess(command, args, {
      ...options, env: { ...options.env, PATH: `${RELATIVE.join(":")}:${options.env?.PATH ?? ""}` },
    })) as unknown as typeof processSdk.experimental_spawnHostProcess;

  it("свидетель-git в репозитории, в подкаталогах и рядом не запущен; по имени он запускается", async () => {
    const { dir, root } = await plain();
    for (const where of [["repo"], ["repo", "node_modules", ".bin"], ["repo", "sub"], ["beside"]]) plant(...where, "git");
    expect(facts(await collect(dir, root, { launch: createGitLaunch(shellPath) })).roots).toEqual([root]);
    expect(s.exists(s.path("planted-ran"))).toBe(false);
    const byName = shellPath("git", ["--version"], { cwd: dir, env: {}, stdio: "ignore" });
    await new Promise((resolve) => byName.on("close", resolve));
    expect(s.exists(s.path("planted-ran"))).toBe(true);
  });

  it("на весь сбор один абсолютный путь; каталог команд чтения нейтральный; PATH — каталог самого git, GIT_EXEC_PATH нет", async () => {
    const { dir, root } = await plain();
    const seen: { command: string; cwd: string; env: Record<string, string> }[] = [];
    const spawn = ((command: string, args: string[], options: { cwd: string; env: Record<string, string> }) => {
      seen.push({ command, cwd: options.cwd, env: options.env });
      return processSdk.experimental_spawnHostProcess(command, args, options);
    }) as unknown as typeof processSdk.experimental_spawnHostProcess;
    facts(await collect(dir, root, { launch: createGitLaunch(spawn) }));
    expect(new Set(seen.map(({ command }) => command))).toEqual(new Set([GIT]));
    expect(isAbsolute(GIT)).toBe(true);
    expect(seen.slice(1).map(({ cwd }) => cwd)).toEqual(seen.slice(1).map(() => "/"));
    expect(seen[0]!.cwd.startsWith(dir)).toBe(false);
    for (const { env } of seen) {
      expect(env.PATH).toBe(dirname(GIT));
      expect(env.GIT_EXEC_PATH).toBeUndefined();
    }
  });

  it("перечень каталогов — литерал", () => {
    expect(GIT_DIRECTORIES).toEqual(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]);
  });

  const unfit: [string, (dir: string) => string][] = [
    ["каталог внутри репозитория", () => dirname(plant("repo", "bin", "git"))],
    ["ссылка на программу внутри репозитория", () => {
      const target = plant("repo", "tool", "git");
      mkdirSync(s.path("outside"), { recursive: true });
      s.link(target, s.path("outside", "git"));
      return s.path("outside");
    }],
    ["каталог-ссылка внутрь репозитория с программой снаружи", (dir) => {
      const target = plant("elsewhere", "git");
      mkdirSync(join(dir, "linked"), { recursive: true });
      s.link(target, join(dir, "linked", "git"));
      s.link(join(dir, "linked"), s.path("to-repo"));
      return s.path("to-repo");
    }],
    ["относительная запись", () => relative(process.cwd(), dirname(plant("beside", "git")))],
    ["пустая запись", () => ""],
    ["файл без права на запуск", () => {
      s.write(plant("plain-file", "git"), "x", 0o644);
      chmodSync(s.path("plain-file", "git"), 0o644);
      return s.path("plain-file");
    }],
    ["каталог на месте программы", () => {
      mkdirSync(s.path("dir-git", "git"), { recursive: true });
      return s.path("dir-git");
    }],
  ];

  it.each(unfit)("%s — пропускается, берётся следующий", async (_name, make) => {
    const { dir, root } = await plain();
    const spy = spying();
    const gitDirectories = [make(dir), dirname(GIT)];
    expect(facts(await collect(dir, root, { launch: spy.launch, gitDirectories })).roots).toEqual([root]);
    expect(new Set(spy.launched.map(({ command }) => command))).toEqual(new Set([GIT]));
    expect(s.exists(s.path("planted-ran"))).toBe(false);
  });

  it("подходящего git нет — git_failed, запусков нет", async () => {
    const { dir } = await plain();
    const spy = spying();
    expect(reason(await collect(dir, undefined, { launch: spy.launch, gitDirectories: [s.path("none")] }))).toBe("git_failed");
    expect(spy.launched).toEqual([]);
  });
});

describe("T1419-r1 (2): внутри .git нет символических ссылок", () => {
  const donor = async () => {
    const { dir, root } = await plain("donor");
    await s.git(dir, "gc", "-q");
    return { dir, root };
  };
  const replace = (path: string, target: string) => {
    s.remove(path);
    s.link(target, path);
  };
  const packOf = (dir: string) => readdirSync(join(dir, ".git", "objects", "pack")).find((name) => name.endsWith(".pack"))!;

  it("objects/pack ссылкой на чужой каталог: чужой опорный коммит не назван существующим — отказ", async () => {
    const from = await donor();
    const { dir } = await plain();
    replace(join(dir, ".git", "objects", "pack"), join(from.dir, ".git", "objects", "pack"));
    await layoutRefused(dir, "repo_layout_not_allowed", from.root);
  });

  it.each([
    ["файл pack", "objects/pack/x.pack", "pack"], ["objects/info", "objects/info", "info"], ["refs/heads", "refs/heads", "refs"],
    ["packed-refs", "packed-refs", "file"], ["каталог внутри objects", "objects/ab", "info"], ["хук на файл рабочего дерева", "hooks/pre-commit", "hook"],
    ["висячая ссылка", "objects/pack/y.idx", "dangling"],
  ])("%s ссылкой — отказ раскладки, читающих команд 0", async (_name, at, kind) => {
    const from = await donor();
    const { dir } = await plain();
    const path = join(dir, ".git", at);
    const target = kind === "pack" ? join(from.dir, ".git", "objects", "pack", packOf(from.dir))
      : kind === "refs" ? join(from.dir, ".git", "refs", "heads")
      : kind === "info" ? join(from.dir, ".git", "objects", "info")
      : kind === "dangling" ? s.path("nowhere") : join(from.dir, ".git", "config");
    if (s.exists(path)) s.remove(path);
    s.link(target, path);
    await layoutRefused(dir);
  });

  it("ссылка появилась за время чтения — отказ", async () => {
    const { dir, root } = await plain();
    const spy = spying((args) => {
      if (args.includes("remote.origin.url")) s.link(s.path("nowhere"), join(dir, ".git", "objects", "late"));
    });
    expect(reason(await collect(dir, root, { launch: spy.launch }))).toBe("repo_layout_not_allowed");
  });

  it("нечитаемый каталог внутри .git — отказ раскладки; после предела обход не идёт — git_timeout", async () => {
    const { dir } = await plain();
    const closed = join(dir, ".git", "objects", "closed");
    mkdirSync(closed);
    chmodSync(closed, 0o000);
    try {
      await layoutRefused(dir);
      let calls = 0;
      expect(reason(await collect(dir, undefined, { now: () => (calls++ === 0 ? 0 : 31_000) }))).toBe("git_timeout");
    } finally {
      chmodSync(closed, 0o755);
    }
  });
});

describe("T1419-r1 (3): пустой репозиторий отличается от испорченного HEAD; снятие по пределу — SIGKILL", () => {
  const MISSING = "0123456789012345678901234567890123456789";
  it.each([
    ["у ветки нет её объекта", (dir: string) => s.write(join(dir, ".git", "refs", "heads", "main"), `${MISSING}\n`)],
    ["в ссылке ветки мусор", (dir: string) => s.write(join(dir, ".git", "refs", "heads", "main"), "junk\n")],
    ["ветка без объекта только в packed-refs", (dir: string) => {
      s.remove(join(dir, ".git", "refs", "heads", "main"));
      s.write(join(dir, ".git", "packed-refs"), `${MISSING} refs/heads/main\n`);
    }],
    ["HEAD отсоединён на отсутствующий объект", (dir: string) => s.write(join(dir, ".git", "HEAD"), `${MISSING}\n`)],
  ])("%s — git_failed", async (_name, spoil) => {
    const { dir } = await plain();
    spoil(dir);
    expect(reason(await collect(dir))).toBe("git_failed");
  });

  it("новая ветка без коммитов в непустом репозитории — пустой HEAD, а не порча", async () => {
    const { dir } = await plain();
    await s.git(dir, "checkout", "-q", "--orphan", "fresh");
    expect(facts(await collect(dir))).toMatchObject({ headCommit: null, roots: [], incomplete: false });
  });

  it("packed-refs подменён каталогом за время чтения — отказ раскладки", async () => {
    const dir = await s.repo("empty");
    const spy = spying((args) => {
      if (args.includes("HEAD^{commit}") && !s.exists(join(dir, ".git", "packed-refs"))) mkdirSync(join(dir, ".git", "packed-refs"));
    });
    expect(reason(await collect(dir, undefined, { launch: spy.launch }))).toBe("repo_layout_not_allowed");
  });

  it("команда, не принимающая SIGTERM, всё равно снимается по пределу", async () => {
    const { dir } = await plain();
    const stubborn: GitLaunch = (_args, options) =>
      other(process.execPath)(["-e", "process.on('SIGTERM', () => {}); setTimeout(() => {}, 8000)"], options);
    const started = Date.now();
    expect(reason(await collect(dir, undefined, { launch: stubborn, limits: { commandMs: 300, totalMs: 20_000 } }))).toBe("git_timeout");
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("T1419-r1 (4): сборов разом — один на проект и не больше четырёх", () => {
  /** Запуски стоят, пока тест их не отпустит; `started` — файлы настроек начатых сборов. */
  const held = () => {
    const real = createGitLaunch();
    const started: string[] = [];
    let release!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    const launch: GitLaunch = async (args, options) => {
      if (args[0] === "config" && args[1] === "--no-includes") started.push(args[3]!);
      await open;
      return real(args, options);
    };
    return { launch, started, release };
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 150));

  it("из семи проектов разом идут четыре, остальные ждут и все получают ответ", async () => {
    const dirs: string[] = [];
    for (let i = 0; i < 7; i += 1) dirs.push((await plain(`p${i}`)).dir);
    const gate = held();
    const all = dirs.map((dir) => collect(dir, undefined, { launch: gate.launch }));
    await vi.waitFor(() => expect(gate.started).toHaveLength(4));
    await pause();
    expect(gate.started).toHaveLength(4);
    gate.release();
    expect((await Promise.all(all)).every((answer) => answer.ok)).toBe(true);
    expect(new Set(gate.started).size).toBe(7);
  });

  it("второй сбор того же проекта ждёт первого", async () => {
    const { dir } = await plain();
    const gate = held();
    const both = [collect(dir, undefined, { launch: gate.launch }), collect(dir, undefined, { launch: gate.launch })];
    await vi.waitFor(() => expect(gate.started).toHaveLength(1));
    await pause();
    expect(gate.started).toHaveLength(1);
    gate.release();
    expect((await Promise.all(both)).every((answer) => answer.ok)).toBe(true);
    expect(gate.started).toHaveLength(2);
  });

  it("ожидание входит в предел сбора", async () => {
    const { dir } = await plain();
    const gate = held();
    const first = collect(dir, undefined, { launch: gate.launch });
    let clock = 0;
    const second = collect(dir, undefined, { now: () => clock });
    await pause();
    clock = 31_000;
    gate.release();
    expect((await first).ok).toBe(true);
    expect(reason(await second)).toBe("git_timeout");
  });

  it("сбор с отказом освобождает очередь", async () => {
    const { dir } = await plain();
    const broken: GitLaunch = async () => {
      throw new Error("сбой");
    };
    const answers = await Promise.all([collect(dir, undefined, { launch: broken }), collect(dir)]);
    expect(answers.map((answer) => answer.ok)).toEqual([false, true]);
  });
});

describe("T1419 QA: local_path — связанное рабочее дерево", () => {
  it("со своим враждебным config.worktree — отказ раскладки, свидетель не запущен", async () => {
    const witness = s.witness("linked");
    const { dir } = await plain();
    await s.git(dir, "worktree", "add", "-q", s.path("linked"), "-b", "side");
    s.configure(dir, "core", "repositoryformatversion = 1");
    s.configure(dir, "extensions", "worktreeConfig = true");
    s.write(join(dir, ".git", "worktrees", "linked", "config.worktree"), `[core]\n\tfsmonitor = ${witness.script}\n`);
    await layoutRefused(s.path("linked"));
    expect(witness.ran()).toBe(false);
    await s.run(s.path("linked"), ["status"]);
    expect(witness.ran()).toBe(true);
  });
});

describe("T1419-r1: не тот вид записи на месте файла или каталога — отказ до чтения", () => {
  it.each([
    ["HEAD — каталог", (git: string) => (s.remove(join(git, "HEAD")), mkdirSync(join(git, "HEAD")))],
    ["objects — обычный файл", (git: string) => (s.remove(join(git, "objects")), s.write(join(git, "objects"), "x"))],
    ["objects нет вовсе", (git: string) => s.remove(join(git, "objects"))],
  ])("%s", async (_name, spoil) => {
    const { dir } = await plain();
    spoil(join(dir, ".git"));
    await layoutRefused(dir);
  });

  it("FIFO вместо config.worktree — отказ сразу, чтение не виснет", async () => {
    const { dir } = await plain();
    s.configure(dir, "core", "repositoryformatversion = 1");
    s.configure(dir, "extensions", "worktreeConfig = true");
    const fifo = join(dir, ".git", "config.worktree");
    await processSdk.experimental_execHostFile("mkfifo", [fifo], { cwd: s.root, env: {}, encoding: "utf8" });
    // Запасной писатель: если чтение всё же открыло FIFO, тест не виснет, а краснеет по причине отказа.
    let unblocked = false;
    const writer = setTimeout(() => {
      unblocked = true;
      writeFileSync(fifo, "");
    }, 2_000);
    const answer = await collect(dir, undefined, { limits: { commandMs: 500, totalMs: 20_000 } });
    clearTimeout(writer);
    expect(reason(answer)).toBe("repo_layout_not_allowed");
    expect(unblocked).toBe(false);
  });
});
