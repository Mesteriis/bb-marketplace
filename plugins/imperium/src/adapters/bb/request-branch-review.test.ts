// К3 по ревью (T1577): имена, как их различает диск копии, вложенные репозитории, метки конфликта, запись файла и автор.
// Всё — на настоящих временных репозиториях через host-вход плагина.
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { chmodSync, mkdirSync, readdirSync, renameSync, statSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import entry from "../../../host.ts";
import { createSandbox, type Sandbox } from "../../../tests/support/p3c-repo-facts.ts";
import { createRequestBranch, type RequestBranchBb } from "./request-branch.ts";

const BRANCH = "imperium/run-1";
const ANNA = { name: "Анна Тестовая", email: "owner@example.invalid" };
const MARKERS = "<<<<<<< ours\nодно\n=======\nдругое\n>>>>>>> theirs\n";

let s: Sandbox;
let repo: string;
let base: string;

beforeEach(async () => {
  s = createSandbox();
  repo = await s.repo("project");
  s.write(join(repo, "README.txt"), "одна строка\n");
  base = await s.commit(repo, "начало");
  mkdirSync(s.path("data"));
  // Настройки git «владельца» — только свои: настоящие настройки машины тест не читает.
  mkdirSync(s.path("home"));
  vi.stubEnv("HOME", s.path("home"));
  vi.stubEnv("XDG_CONFIG_HOME", s.path("home", "config"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  s.close();
});

const call = (method: string, input: object) =>
  experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: s.path("data"), tempDir: s.path() } })
    .experimental_call(method as "requestBranchHead", { repository: repo, request: "run-1", ...input } as never) as Promise<Record<string, unknown>>;
const open = () => call("openRequestBranch", { base });
const finish = async (author: typeof ANNA | null = null) => {
  const permit = await call("reserveRequestMerge", { remainingMs: 120_000 });
  return call("mergeRequestResult", { into: "main", author, ticket: permit.ticket, remainingMs: 120_000 });
};
const commit = (path: string, author: typeof ANNA | null = null) => call("commitCardWork", { path, message: "Империум: работа карточки", author, keep: [] });
const putFile = (path: string, text: string, author: typeof ANNA | null = null) =>
  call("putRequestFile", { path, text, message: "Империум: итог заявки", author });
const readAuthor = () => call("requestBranchAuthor", {});
const head = (ref = BRANCH) => s.git(repo, "rev-parse", ref);

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  s.write(path, text);
}

/** Ещё один коммит владельца до заявки. */
async function more(act: () => void): Promise<void> {
  act();
  await s.git(repo, "add", "-A");
  await s.git(repo, "commit", "-q", "-m", "ещё");
  base = await head("main");
}

async function copy(name = "card-a"): Promise<string> {
  await open();
  const dir = s.path(name);
  await s.git(repo, "worktree", "add", "-q", "-b", name, dir, BRANCH);
  return dir;
}

/** Заявка с одной принятой карточкой, собранной действием над её копией. */
async function result(act: (dir: string) => unknown): Promise<void> {
  const dir = await copy();
  await act(dir);
  await s.git(dir, "add", "-A");
  await s.git(dir, "commit", "-q", "-m", "карточка");
  expect(await call("mergeIntoRequestBranch", { source: "card-a" })).toMatchObject({ outcome: "merged" });
}

/** Замок ветки по умолчанию: git пишет файлы, а ссылку переставить не может. */
const lock = () => write(join(repo, ".git", "refs", "heads", "main.lock"), "");
const unlock = () => s.remove(join(repo, ".git", "refs", "heads", "main.lock"));

/** Имена в копии владельца, как они записаны на диске. */
const names = () => (readdirSync(repo, { recursive: true }) as string[]).filter((path) => path !== ".git" && !path.startsWith(".git/")).sort();
const status = () => s.git(repo, "status", "--porcelain");

const silentDigest = {
  tool: null, unit: null, passed: null, failed: null, skipped: null, warnings: null,
  failures: [], more: [], hidden: 0, lines: 0,
};

it("общая проверка работает на итоговом коммите в чистой копии и удаляет её даже при провале", async () => {
  await result((dir) => write(join(dir, "joined.txt"), "общий результат\n"));
  write(join(repo, "local.txt"), "файл владельца\n");
  const before = await s.git(repo, "worktree", "list", "--porcelain");
  const checked = await head();
  const adapter = createRequestBranch({ hosts: { experimental_client: () => ({ call }) } } as unknown as RequestBranchBb);
  expect(await adapter.checkResult({ hostId: "host", repository: repo, request: "run-1" }, checked, [
    "test -f joined.txt && test ! -e local.txt && touch generated.txt",
    "test -f generated.txt && echo 'FAIL общий результат' && exit 7",
    "test -f joined.txt",
  ])).toEqual({ ok: true, value: { checks: [
    { exitCode: 0, timedOut: false, durationMs: expect.any(Number), digest: silentDigest },
    { exitCode: 7, timedOut: false, durationMs: expect.any(Number), digest: { ...silentDigest, lines: 1 } },
    { exitCode: 0, timedOut: false, durationMs: expect.any(Number), digest: silentDigest },
  ], tail: "FAIL общий результат\n", commandTails: ["", "FAIL общий результат\n", ""] } });
  expect(readdirSync(s.path()).filter((name) => name.startsWith("imperium-check-"))).toEqual([]);
  expect(await s.git(repo, "worktree", "list", "--porcelain")).toBe(before);
  expect(await status()).toBe("?? local.txt");
  expect(await head()).toBe(checked);
});

it("общая проверка восстанавливает отслеживаемое между командами и сохраняет установленные файлы", async () => {
  await result((dir) => write(join(dir, "joined.txt"), "общий результат\n"));
  const adapter = createRequestBranch({ hosts: { experimental_client: () => ({ call }) } } as unknown as RequestBranchBb);
  expect(await adapter.checkResult({ hostId: "host", repository: repo, request: "run-1" }, await head(), [
    "echo подмена > joined.txt && git add joined.txt && mkdir node_modules && touch node_modules/installed",
    "grep -q 'общий результат' joined.txt && git diff --cached --quiet && test -f node_modules/installed",
  ])).toEqual({ ok: true, value: { checks: [
    { exitCode: 0, timedOut: false, durationMs: expect.any(Number), digest: silentDigest },
    { exitCode: 0, timedOut: false, durationMs: expect.any(Number), digest: silentDigest },
  ], tail: "" } });
});

it("команда проекта сообщает изменённые файлы и может проверить предка для сравнения", async () => {
  await result(dir => write(join(dir, "joined.txt"), "общий результат\n"));
  const candidate = await head();
  const adapter = createRequestBranch({ hosts: { experimental_client: () => ({ call }) } } as unknown as RequestBranchBb);
  const target = { hostId: "host", repository: repo, request: "run-1" };
  expect(await adapter.checkResult(target, candidate, ["printf 'подмена' > joined.txt"], undefined, {})).toMatchObject({
    ok: true, value: { checks: [{ exitCode: 0, timedOut: false, changedPaths: ["joined.txt"] }] },
  });
  expect(await adapter.checkResult(target, base, ["test ! -e joined.txt"], undefined, { baselineOf: candidate })).toMatchObject({
    ok: true, value: { checks: [{ exitCode: 0, timedOut: false, changedPaths: [] }] },
  });
  expect(await adapter.checkResult(target, base, ["true"])).toMatchObject({ ok: false, error: { originalDetail: "branch_moved" } });
  expect(await head()).toBe(candidate);
  expect(await status()).toBe("");
});

it("совпавшая команда получает 30 минут и след файлов, соседняя команда остаётся обычной", async () => {
  await result(dir => write(join(dir, "joined.txt"), "общий результат\n"));
  const invoke = vi.fn((method: string, input: object, _options: { timeoutMs?: number }) => call(method, input));
  const adapter = createRequestBranch({ hosts: { experimental_client: () => ({ call: invoke }) } } as unknown as RequestBranchBb);
  const target = { hostId: "host", repository: repo, request: "run-1" };
  const shared = "printf подмена > joined.txt";
  expect(await adapter.checkResult(target, await head(), [shared, "grep -q общий joined.txt"], undefined, { projectCommand: shared })).toMatchObject({
    ok: true, value: { checks: [{ exitCode: 0, changedPaths: ["joined.txt"] }, { exitCode: 0 }] },
  });
  const launched = invoke.mock.calls.filter(([, input]) => ("phase" in input && input.phase === "run"));
  expect(launched.map(([, input, { timeoutMs }]) => ({ project: "projectCheck" in input, timeoutMs }))).toEqual([
    { project: true, timeoutMs: 1_920_000 }, { project: false, timeoutMs: 690_000 },
  ]);
});

it("совпавшие команды правил получают отдельные хвосты и увеличенный срок", async () => {
  await result(dir => write(join(dir, "joined.txt"), "общий результат\n"));
  const invoke = vi.fn((method: string, input: object, _options: { timeoutMs?: number }) => call(method, input));
  const adapter = createRequestBranch({ hosts: { experimental_client: () => ({ call: invoke }) } } as unknown as RequestBranchBb);
  const target = { hostId: "host", repository: repo, request: "run-1" };
  expect(await adapter.checkResult(target, await head(),
    ["printf Первый", "printf Второй", "true"], undefined, { projectCommands: ["printf Первый", "printf Второй"] },
  )).toMatchObject({ ok: true, value: {
    checks: [{ exitCode: 0 }, { exitCode: 0 }, { exitCode: 0 }],
    projectTails: [{ command: "printf Первый", tail: "Первый" }, { command: "printf Второй", tail: "Второй" }],
  } });
  const launched = invoke.mock.calls.filter(([, input]) => ("phase" in input && input.phase === "run"));
  expect(launched.map(([, input, { timeoutMs }]) => ({ project: "projectCheck" in input, timeoutMs }))).toEqual([
    { project: true, timeoutMs: 1_920_000 }, { project: true, timeoutMs: 1_920_000 }, { project: false, timeoutMs: 690_000 },
  ]);
});

it("общая проверка не засчитывает успех команды, сменившей HEAD", async () => {
  await result((dir) => write(join(dir, "joined.txt"), "общий результат\n"));
  const adapter = createRequestBranch({ hosts: { experimental_client: () => ({ call }) } } as unknown as RequestBranchBb);
  expect(await adapter.checkResult({ hostId: "host", repository: repo, request: "run-1" }, await head(), [
    "git checkout -q --detach HEAD^",
    "test ! -e joined.txt",
  ])).toMatchObject({ ok: false, error: { originalDetail: "copy_head_changed" } });
});

it("повтор записи итога опознаёт единственного потомка с одним файлом и отвергает прочие сдвиги", async () => {
  await open();
  const input = {
    path: "docs/imperium/run-1/RESULT.md", text: "Общий итог", message: "Итог заявки", author: null, resultBase: base,
  };
  const recorded = await call("putRequestFile", input);
  expect(recorded).toMatchObject({ ok: true });
  expect(await call("putRequestFile", input)).toEqual(recorded);
  await putFile("docs/imperium/run-1/OTHER.md", "Сдвиг");
  expect(await call("putRequestFile", input)).toEqual({ ok: false, reason: "branch_moved" });
});

/** Сбой слияния оставляет копию в точности прежней, а после снятия помехи заявка вливается. */
async function failsCleanly(files: Readonly<Record<string, string>>): Promise<void> {
  const before = names();
  lock();
  expect(await finish()).toEqual({ ok: false, reason: "merge_failed" });
  expect(names()).toEqual(before);
  for (const [path, text] of Object.entries(files)) expect(s.read(join(repo, path))).toBe(text);
  expect(await status()).toBe("");
  unlock();
  expect(await finish()).toMatchObject({ ok: true, outcome: "merged" });
  expect(await status()).toBe("");
}

describe("уборка после сбоя различает имена как диск копии", () => {
  it("заявка сменила только регистр имени — файл владельца цел и называется по-прежнему", async () => {
    await result((dir) => s.git(dir, "mv", "README.txt", "Readme.txt"));
    await failsCleanly({ "README.txt": "одна строка\n" });
  });

  it("сменила регистр и текст — прежний текст возвращён", async () => {
    await result(async (dir) => {
      await s.git(dir, "mv", "README.txt", "Readme.txt");
      s.write(join(dir, "Readme.txt"), "другое\n");
    });
    await failsCleanly({ "README.txt": "одна строка\n" });
  });

  it("сменила регистр каталога — каталог и файлы на месте", async () => {
    await more(() => {
      write(join(repo, "Src", "a.ts"), "a\n");
      write(join(repo, "Src", "b.ts"), "b\n");
    });
    await result(async (dir) => {
      await s.git(dir, "mv", "Src", "tmp");
      await s.git(dir, "mv", "tmp", "src");
    });
    await failsCleanly({ "Src/a.ts": "a\n", "Src/b.ts": "b\n" });
  });

  it("сливается изменение только формы Unicode имени без грязной копии", async () => {
    const [nfc, nfd] = ["\u00e9.txt", "e\u0301.txt"];
    await more(() => s.write(join(repo, nfc), "é\n"));
    const blob = await s.git(repo, "rev-parse", `${base}:${nfc}`);
    // Переименование только в индексе: на этом диске обычное `add` вернуло бы прежнюю форму имени.
    const dir = await copy();
    await s.git(dir, "-c", "core.precomposeunicode=false", "rm", "-q", "--cached", nfc);
    await s.git(dir, "-c", "core.precomposeunicode=false", "update-index", "--add", "--cacheinfo", `100644,${blob},${nfd}`);
    await s.git(dir, "commit", "-q", "-m", "карточка");
    expect(await call("mergeIntoRequestBranch", { source: "card-a" })).toMatchObject({ outcome: "merged" });
    const before = names();
    const shown = await head();
    expect(await finish()).toMatchObject({ ok: true, outcome: "merged" });
    expect(await s.git(repo, "log", "-1", "--format=%P", "main")).toBe(`${base} ${shown}`);
    expect(names()).toEqual(before);
    expect(s.read(join(repo, nfc))).toBe("é\n");
    expect(await status()).toBe("");
  });

  it("отказывает при двух записях, совпадающих после нормализации Unicode, и называет обе", async () => {
    const [nfc, nfd] = ["\u00e9.txt", "e\u0301.txt"];
    await more(() => s.write(join(repo, nfc), "исходный файл\n"));
    const dir = await copy();
    s.write(join(dir, "x"), "другой файл\n");
    const blob = await s.git(dir, "hash-object", "-w", "x");
    await s.git(dir, "-c", "core.precomposeunicode=false", "update-index", "--add", "--cacheinfo", `100644,${blob},${nfd}`);
    await s.git(dir, "commit", "-q", "-m", "два имени");
    expect(await call("mergeIntoRequestBranch", { source: "card-a" })).toMatchObject({ outcome: "merged" });
    expect(await finish()).toMatchObject({ ok: true, outcome: "conflict", files: ["e\u0301.txt", "\u00e9.txt"] });
    expect(s.read(join(repo, nfc))).toBe("исходный файл\n");
    expect(await status()).toBe("");
  });

  it.each([
    [true, "merged"],
    [false, "conflict"],
  ] as const)("согласует Unicode-каталоги по дереву Git (переименование: %s)", async (renamed, outcome) => {
    const [nfc, nfd] = ["\u00e9", "e\u0301"];
    await more(() => write(join(repo, nfc, "a.txt"), "исходный файл\n"));
    const dir = await copy();
    const old = await s.git(repo, "rev-parse", `${base}:${nfc}/a.txt`);
    s.write(join(dir, "new-file"), "новый файл\n");
    const added = await s.git(dir, "hash-object", "-w", "new-file");
    const git = (...args: string[]) => s.git(dir, "-c", "core.precomposeunicode=false", ...args);
    if (renamed) {
      await git("rm", "-q", "--cached", `${nfc}/a.txt`);
      await git("update-index", "--add", "--cacheinfo", `100644,${old},${nfd}/a.txt`);
    }
    await git("update-index", "--add", "--cacheinfo", `100644,${added},${nfd}/b.txt`);
    await git("commit", "-q", "-m", "новый файл в каталоге");
    expect(await call("mergeIntoRequestBranch", { source: "card-a" })).toMatchObject({ outcome: "merged" });
    const answer = await finish();
    expect(answer).toMatchObject({ ok: true, outcome });
    if (renamed) {
      expect(await s.git(repo, "-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "main")).toBe("README.txt\nf1.txt\n\u00e9/a.txt\n\u00e9/b.txt");
      expect(s.read(join(repo, nfc, "b.txt"))).toBe("новый файл\n");
    } else {
      expect(answer).toMatchObject({ files: ["e\u0301", "\u00e9"] });
      expect(s.read(join(repo, nfc, "a.txt"))).toBe("исходный файл\n");
    }
    expect(await status()).toBe("");
  }, 60_000);

  it("запись сорвалась посередине, а заявка меняла регистр — файл не удалён", async () => {
    await more(() => {
      write(join(repo, "Button.tsx"), "кнопка\n");
      write(join(repo, "locked", "z.txt"), "z\n");
    });
    await result(async (dir) => {
      await s.git(dir, "mv", "Button.tsx", "button.tsx");
      s.write(join(dir, "locked", "z.txt"), "новое\n");
    });
    chmodSync(join(repo, "locked"), 0o555);
    expect(await finish()).toEqual({ ok: false, reason: "merge_failed" });
    chmodSync(join(repo, "locked"), 0o755);
    expect(names()).toContain("Button.tsx");
    expect(s.read(join(repo, "Button.tsx"))).toBe("кнопка\n");
    expect(await status()).toBe("");
  });

  it("в ветке заявки два имени одного файла диска — dirty до записи, файл владельца не тронут", async () => {
    await open();
    const dir = s.path("card-a");
    await s.git(repo, "worktree", "add", "-q", "-b", "card-a", dir, BRANCH);
    s.write(join(dir, "x"), "другое\n");
    const blob = await s.git(dir, "hash-object", "-w", "x");
    await s.git(dir, "update-index", "--add", "--cacheinfo", `100644,${blob},readme.txt`);
    await s.git(dir, "commit", "-q", "-m", "два имени");
    await call("mergeIntoRequestBranch", { source: "card-a" });
    expect(await finish()).toEqual({ ok: true, outcome: "dirty", files: ["readme.txt"], head: base });
    expect(s.read(join(repo, "README.txt"))).toBe("одна строка\n");
  });
});

describe("файл и одноимённый каталог", () => {
  const toDirectory = async () => {
    await more(() => s.write(join(repo, "d"), "файл\n"));
    await result((dir) => {
      s.remove(join(dir, "d"));
      write(join(dir, "d", "x.txt"), "в каталоге\n");
    });
  };
  const toFile = async () => {
    await more(() => write(join(repo, "d", "x.txt"), "в каталоге\n"));
    await result((dir) => {
      s.remove(join(dir, "d"));
      s.write(join(dir, "d"), "файл\n");
    });
  };

  it("файл заменён каталогом — вливается", async () => {
    await toDirectory();
    expect(await finish()).toMatchObject({ ok: true, outcome: "merged" });
    expect(s.read(join(repo, "d", "x.txt"))).toBe("в каталоге\n");
    expect(await status()).toBe("");
  });

  it("файл заменён каталогом, слияние сорвалось — файл возвращён", async () => {
    await toDirectory();
    await failsCleanly({ d: "файл\n" });
  });

  it("ссылка заменена каталогом — вливается, а после сбоя ссылка на месте и файл за ней цел", async () => {
    await more(() => {
      write(join(repo, "other", "x.txt"), "за ссылкой\n");
      symlinkSync("other", join(repo, "d"));
    });
    await result((dir) => {
      s.remove(join(dir, "d"));
      write(join(dir, "d", "x.txt"), "в каталоге\n");
    });
    await failsCleanly({ "other/x.txt": "за ссылкой\n" });
    expect(s.read(join(repo, "d", "x.txt"))).toBe("в каталоге\n");
    expect(s.read(join(repo, "other", "x.txt"))).toBe("за ссылкой\n");
  });

  it("каталог заменён файлом, слияние сорвалось — каталог цел, не incomplete", async () => {
    await toFile();
    await failsCleanly({ "d/x.txt": "в каталоге\n" });
  });
});

describe("вложенный репозиторий в копии карточки", () => {
  async function nested(dir: string, withCommit = true): Promise<string> {
    const app = join(dir, "app");
    mkdirSync(app);
    await s.git(app, "init", "-q", "-b", "main");
    s.write(join(app, "main.ts"), "код\n");
    if (withCommit) await s.commit(app, "внутри");
    return app;
  }

  it.each([["с коммитом", true], ["без коммитов", false]])("%s — nested_repository с каталогом, коммита нет", async (_name, withCommit) => {
    const dir = await copy();
    await nested(dir, withCommit);
    s.write(join(dir, "new.txt"), "n\n");
    expect(await commit(dir)).toEqual({ ok: true, outcome: "nested_repository", files: ["app/"], head: base });
    expect(await head("card-a")).toBe(base);
  });

  it("агент уже добавил его в индекс — тот же исход, индекс возвращён", async () => {
    const dir = await copy();
    await nested(dir);
    await s.git(dir, "add", "-A");
    expect(await commit(dir)).toEqual({ ok: true, outcome: "nested_repository", files: ["app/"], head: base });
    expect(await s.git(dir, "diff", "--cached", "--name-only")).toBe("");
  });

  it("агент уже зафиксировал ссылку сам — не «фиксировать нечего», а тот же исход", async () => {
    const dir = await copy();
    await nested(dir);
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "агент");
    expect(await commit(dir)).toEqual({ ok: true, outcome: "nested_repository", files: ["app/"], head: await head("card-a") });
  });

  it("убрали служебный каталог — файлы фиксируются обычным образом", async () => {
    const dir = await copy();
    const app = await nested(dir);
    await commit(dir);
    s.remove(join(app, ".git"));
    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed" });
    expect(await s.git(dir, "show", "HEAD:app/main.ts")).toBe("код");
  });
});

describe("метки конфликта", () => {
  it("конфликт stash pop в pnpm-lock.yaml с атрибутом -diff виден и после git add", async () => {
    const lockfile = "pnpm-lock.yaml";
    await more(() => {
      s.write(join(repo, ".gitattributes"), "pnpm-lock.yaml -diff\n");
      s.write(join(repo, lockfile), "lockfileVersion: 1\n");
    });
    const dir = await copy();
    s.write(join(dir, lockfile), "lockfileVersion: 2\n");
    await s.git(dir, "stash", "push", "-q", "-m", "другая версия");
    s.write(join(dir, lockfile), "lockfileVersion: 3\n");
    await s.git(dir, "commit", "-q", "-am", "нынешняя версия");
    expect((await s.run(dir, ["stash", "pop"])).code).toBe(1);
    expect(s.read(join(dir, lockfile))).toBe("<<<<<<< Updated upstream\nlockfileVersion: 3\n=======\nlockfileVersion: 2\n>>>>>>> Stashed changes\n");
    await s.git(dir, "add", "--", lockfile);
    const before = await head("card-a");
    expect(await commit(dir)).toEqual({ ok: true, outcome: "conflict_markers", files: ["pnpm-lock.yaml"], head: before });
    expect(await head("card-a")).toBe(before);
  });

  it("двоичный файл с байтами меток в содержимом фиксируется", async () => {
    const dir = await copy();
    const bytes = `\u0000данные\n${MARKERS}`;
    s.write(join(dir, "data.bin"), bytes);
    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed" });
    expect(await s.git(dir, "show", "HEAD:data.bin")).toBe(bytes.trimEnd());
  });

  it("одиночная открывающая метка и неполные наборы в примерах фиксируются", async () => {
    const dir = await copy();
    s.write(join(dir, "doc.md"), "<<<<<<< пример\n");
    s.write(join(dir, "fixtures.txt"), "<<<<<<< начало\n>>>>>>> конец\n=======\n");
    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed" });
    expect(await s.git(dir, "show", "HEAD:doc.md")).toBe("<<<<<<< пример");
  });

  it("добавленная строка не образует конфликт со старыми метками", async () => {
    await more(() => s.write(join(repo, "doc.md"), "Заголовок\n=======\n>>>>>>> пример\n"));
    const dir = await copy();
    s.write(join(dir, "doc.md"), "<<<<<<< пример\nЗаголовок\n=======\n>>>>>>> пример\n");
    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed" });
  });

  it("конфликт merge-file найден, когда разделитель совпал со старым подчёркиванием", async () => {
    const original = "Заголовок\n=======\n";
    await more(() => s.write(join(repo, "doc.md"), original));
    const dir = await copy();
    s.write(join(dir, "doc.md"), "Первый заголовок\n");
    s.write(s.path("original.md"), original);
    s.write(s.path("theirs.md"), "Второй заголовок\n");
    const merged = await s.run(dir, ["merge-file", "-L", "ours", "-L", "base", "-L", "theirs", "doc.md", s.path("original.md"), s.path("theirs.md")]);
    expect(merged.code).toBe(1);
    expect(s.read(join(dir, "doc.md"))).toBe("<<<<<<< ours\nПервый заголовок\n=======\nВторой заголовок\n>>>>>>> theirs\n");
    const diff = await s.git(dir, "diff", "--unified=0", base, "--", "doc.md");
    expect(diff.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")))
      .toEqual(["+<<<<<<< ours", "+Первый заголовок", "+Второй заголовок", "+>>>>>>> theirs"]);
    expect(await commit(dir)).toEqual({ ok: true, outcome: "conflict_markers", files: ["doc.md"], head: base });
  });

  it("добавленная метка в файле больше предела чтения даёт conflict_markers", async () => {
    const dir = await copy();
    s.write(join(dir, "large.md"), `${"x".repeat(4 * 1024 * 1024)}\n<<<<<<< пример\n`);
    expect(await commit(dir)).toEqual({ ok: true, outcome: "conflict_markers", files: ["large.md"], head: base });
  });

  it.each([
    ["diff3", "<<<<<<< ours\nодна общая и одна своя строка\n||||||| base\nбыло\n=======\nодна общая и одна чужая строка\n>>>>>>> theirs\n"],
    ["zdiff3", "общая строка\n<<<<<<< ours\nсвоя\n||||||| base\nбыло\n=======\nчужая\n>>>>>>> theirs\n"],
  ])("полный блок %s в добавленных строках возвращает карточку", async (_style, content) => {
    const dir = await copy();
    s.write(join(dir, "c.ts"), content!);
    expect(await commit(dir)).toEqual({ ok: true, outcome: "conflict_markers", files: ["c.ts"], head: base });
  });

  it("неслитые после stash pop (без MERGE_HEAD) — conflict_markers, коммита нет", async () => {
    const dir = await copy();
    s.write(join(dir, "README.txt"), "своё\n");
    await s.git(dir, "stash", "push", "-q", "-m", "review");
    s.write(join(dir, "README.txt"), "другое\n");
    await s.git(dir, "commit", "-q", "-am", "другое");
    await s.run(dir, ["stash", "apply"]);
    const before = await head("card-a");
    expect(await commit(dir)).toEqual({ ok: true, outcome: "conflict_markers", files: ["README.txt"], head: before });
    expect(await head("card-a")).toBe(before);
  });

  it("метки в новом файле — conflict_markers, индекс возвращён; без них фиксируется", async () => {
    const dir = await copy();
    s.write(join(dir, "c.ts"), MARKERS);
    expect(await commit(dir)).toEqual({ ok: true, outcome: "conflict_markers", files: ["c.ts"], head: base });
    expect(await s.git(dir, "diff", "--cached", "--name-only")).toBe("");
    s.write(join(dir, "c.ts"), "одно\n");
    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed" });
  });

  it("агент зафиксировал метки сам — conflict_markers", async () => {
    const dir = await copy();
    s.write(join(dir, "c.ts"), MARKERS);
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "агент");
    expect(await commit(dir)).toEqual({ ok: true, outcome: "conflict_markers", files: ["c.ts"], head: await head("card-a") });
  });

  it("подчёркивание заголовка из семи знаков равенства — не метка", async () => {
    const dir = await copy();
    s.write(join(dir, "doc.md"), "Заголовок\n=======\n");
    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed" });
  });
});

describe("запись файла", () => {
  it("RESULT.md не переписывает result.md проекта: path_invalid, ветка прежняя", async () => {
    await more(() => s.write(join(repo, "result.md"), "проекта\n"));
    await open();
    expect(await putFile("RESULT.md", "итог\n")).toEqual({ ok: false, reason: "path_invalid" });
    expect(await head()).toBe(base);
  });

  it("то же для другой формы Unicode и для каталога на месте файла другого регистра", async () => {
    await more(() => {
      s.write(join(repo, "\u00e9.md"), "проекта\n");
      s.write(join(repo, "Notes"), "файл\n");
    });
    await open();
    expect(await putFile("e\u0301.md", "x")).toEqual({ ok: false, reason: "path_invalid" });
    expect(await putFile("notes/RESULT.md", "x")).toEqual({ ok: false, reason: "path_invalid" });
  });

  it("каталог проекта другого регистра записи не мешает", async () => {
    await more(() => write(join(repo, "Docs", "a.md"), "a\n"));
    await open();
    expect(await putFile("docs/RESULT.md", "итог\n")).toMatchObject({ ok: true });
  });

  it("исполняемый бит существующего файла остаётся", async () => {
    await more(() => s.write(join(repo, "run.sh"), "#!/bin/sh\n", 0o755));
    await open();
    await putFile("run.sh", "#!/bin/sh\nexit 0\n");
    expect(await s.git(repo, "ls-tree", BRANCH, "run.sh")).toMatch(/^100755 /);
    await finish();
    expect(statSync(join(repo, "run.sh")).mode & 0o111).not.toBe(0);
  });
});

describe("автор из git владельца", () => {
  const AGENT = "[user]\n\tname = Агент\n\temail = agent@example.invalid\n";
  const signature = (ref: string) => s.git(repo, "log", "-1", "--format=%an <%ae> / %cn <%ce>", ref);

  it("читается обычным порядком git: настройки репозитория сильнее общих; не задан — null", async () => {
    expect(await readAuthor()).toEqual({ ok: true, author: null });
    s.write(s.path("home", ".gitconfig"), "[user]\n\tname = Анна Тестовая\n");
    expect(await readAuthor()).toEqual({ ok: true, author: null });
    s.configure(repo, "user", "email = owner@example.invalid");
    expect(await readAuthor()).toEqual({ ok: true, author: ANNA });
  });

  it("фиксация, запись файла и итоговое слияние берут переданного автора, а не настройки репозитория", async () => {
    s.configure(repo, "user", "name = Агент", "email = agent@example.invalid");
    s.write(s.path("home", ".gitconfig"), AGENT);
    const dir = await copy();
    s.write(join(dir, "a.txt"), "A\n");
    await commit(dir, ANNA);
    const expected = "Анна Тестовая <owner@example.invalid> / Анна Тестовая <owner@example.invalid>";
    expect(await signature("card-a")).toBe(expected);
    await call("mergeIntoRequestBranch", { source: "card-a" });
    await putFile("RESULT.md", "итог\n", ANNA);
    expect(await signature(BRANCH)).toBe(expected);
    expect(await finish(ANNA)).toMatchObject({ outcome: "merged", author: "Анна Тестовая" });
    expect(await signature("main")).toBe(expected);
  });

  it("автора не передали — «Империум», хотя в настройках он есть", async () => {
    s.configure(repo, "user", "name = Агент", "email = agent@example.invalid");
    const dir = await copy();
    s.write(join(dir, "a.txt"), "A\n");
    await commit(dir);
    expect(await signature("card-a")).toBe("Империум <imperium@plugin.invalid> / Империум <imperium@plugin.invalid>");
  });
});

it("доказательство открывает конкретный коммит после переименования ветки и нового коммита", async () => {
  s.write(join(repo,"filter.ts"),"one");
  const sha=await s.commit(repo,"Сохранить фильтр");
  await s.git(repo,"branch","-m","renamed");
  s.write(join(repo,"other.ts"),"two");
  await s.commit(repo,"Другая правка");
  expect(await call("readProofCommit",{sha})).toEqual({
    ok:true, sha, parent:base, subject:"Сохранить фильтр", files:["f2.txt","filter.ts"], truncated:false,
  });
  expect(await call("readProofCommit",{sha:base})).toMatchObject({ok:true,parent:null,files:["README.txt","f1.txt"]});
  expect(await call("readProofCommit",{sha:"a".repeat(40)})).toMatchObject({ok:false});
});
