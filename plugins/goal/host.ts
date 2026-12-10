import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { teamHost } from "./src/adapters/bb/team-host";
import { commitSha } from "./src/core/team-handoff";

const run = promisify(execFile);
async function git(cwd: string, ...args: string[]) {
  const { stdout } = await run("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], { cwd, timeout: 15_000 });
  return stdout.trim();
}

class CheckoutError extends Error {}

async function inspect(input: {
  checkoutPath: string; sourcePath?: string; pinnedBase?: string; expected?: string; includes?: string[];
}) {
  const cwd = input.checkoutPath;
  if (input.sourcePath) {
    // The host provisions managed worktrees from its project source. A thread
    // can meanwhile have moved to another repository in that same project.
    const common = async (path: string) => realpath(await git(path, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    const [source, checkout] = await Promise.all([common(input.sourcePath), common(cwd)]);
    if (source !== checkout) throw new CheckoutError("Рабочий каталог и источник проекта относятся к разным репозиториям.");
  }
  if (await realpath(cwd) !== await realpath(await git(cwd, "rev-parse", "--show-toplevel")))
    throw new CheckoutError("Для команды нужен корневой каталог Git-репозитория.");
  if (input.pinnedBase) {
    const commit = commitSha.parse(input.pinnedBase);
    if (await git(cwd, "rev-parse", "--verify", commit + "^{commit}") !== commit)
      throw new CheckoutError("Сохранённый коммит запуска недоступен.");
    return { commit };
  }
  if (await git(cwd, "rev-parse", "--abbrev-ref", "HEAD") === "HEAD")
    throw new CheckoutError("Для выполнения нужна ветка Git с коммитом.");
  const commit = commitSha.parse(await git(cwd, "rev-parse", "--verify", "HEAD^{commit}"));
  if (input.expected && commit !== input.expected)
    throw new CheckoutError("HEAD отличается от ожидаемого коммита. Проверьте текущую редакцию.");
  if (await git(cwd, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"))
    throw new CheckoutError("В рабочем каталоге есть незакоммиченные изменения. Сохраните изменения перед проверкой.");
  for (const sha of new Set(input.includes)) {
    try {
      await git(cwd, "merge-base", "--is-ancestor", commitSha.parse(sha), commit);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === 1)
        throw new CheckoutError("Итоговый коммит не включает проверенный коммит " + sha);
      throw error;
    }
  }
  return { commit };
}

export async function inspectTeamCheckout(input: Parameters<typeof inspect>[0]) {
  try {
    return await inspect(input);
  } catch (error) {
    if (error instanceof CheckoutError) throw error;
    // Git and fs errors may include unrelated paths or stderr from hooks.
    throw new Error("Не удалось проверить рабочий каталог и коммиты Git на машине треда.");
  }
}

export default experimental_defineHostEntry({
  contract: teamHost,
  handlers: { inspectTeamCheckout },
});
