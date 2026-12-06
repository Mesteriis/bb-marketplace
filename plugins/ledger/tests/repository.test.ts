// Review 2 of K2a, 1: a symbolic link to a local path (node_modules of a worktree) was committed — `node_modules/` in
// .gitignore matches a directory, never a link. The plugin's tree holds no symbolic link, and a link named node_modules
// is ignored.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("..", import.meta.url));
const git = (...args: string[]) => execFileSync("git", args, { cwd: here, encoding: "utf8" });

test("проверка 2 K2a, 1: в дереве плагина нет символических ссылок; ссылка node_modules игнорируется", () => {
  const links = git("ls-files", "-s", "--", ".").split("\n").filter(line => line.startsWith("120000 "));
  assert.deepEqual(links, []);
  assert.equal(git("check-ignore", "--no-index", "node_modules").trim(), "node_modules");
});
