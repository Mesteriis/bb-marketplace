import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { inspectTeamCheckout } from "../host";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

it("checks the assigned checkout's clean HEAD and the ancestry of every reviewed commit", async () => {
  const temp = mkdtempSync(join(tmpdir(), "goal-teams-"));
  const root = join(temp, "project"), worker = join(temp, "worker"), other = join(temp, "other");
  try {
    git(temp, "init", "-b", "main", root);
    git(temp, "init", "-b", "main", other);
    git(root, "commit", "--allow-empty", "-m", "base");
    const base = git(root, "rev-parse", "HEAD");
    git(root, "worktree", "add", "-b", "worker", worker, base);
    expect(await inspectTeamCheckout({ checkoutPath: worker, sourcePath: root, expected: base })).toEqual({ commit: base });
    await expect(inspectTeamCheckout({ checkoutPath: worker, sourcePath: other })).rejects.toThrow(/разным/);

    writeFileSync(join(worker, "completed.txt"), "new\n");
    await expect(inspectTeamCheckout({ checkoutPath: worker, expected: base })).rejects.toThrow(/незакоммиченные/);
    git(worker, "add", "completed.txt");
    git(worker, "commit", "-m", "stage");
    const result = git(worker, "rev-parse", "HEAD");
    await expect(inspectTeamCheckout({ checkoutPath: worker, expected: base })).rejects.toThrow(/HEAD/);
    await expect(inspectTeamCheckout({ checkoutPath: root, expected: base, includes: [base, result] })).rejects.toThrow(/не включает/);
    git(root, "merge", "--ff-only", "worker");
    expect(await inspectTeamCheckout({ checkoutPath: root, expected: result, includes: [base, result] })).toEqual({ commit: result });
    writeFileSync(join(root, "editing.txt"), "owner edit");
    expect(await inspectTeamCheckout({ checkoutPath: root, sourcePath: root, pinnedBase: base })).toEqual({ commit: base });
    await expect(inspectTeamCheckout({ checkoutPath: root, sourcePath: root, pinnedBase: "f".repeat(40) }))
      .rejects.toThrow("Не удалось проверить рабочий каталог и коммиты Git на машине треда.");
    git(worker, "checkout", "--detach", result);
    await expect(inspectTeamCheckout({ checkoutPath: worker })).rejects.toThrow(/ветка/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
