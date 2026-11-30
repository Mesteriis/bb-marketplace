import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const unusualName = "space юникод\nline.txt";

export async function createRepository(repository: string): Promise<string> {
  const git = (...args: string[]) => execFileSync("git", [
    "-C", repository, "-c", "core.hooksPath=/dev/null", ...args,
  ], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_AUTHOR_DATE: "2024-01-02T03:04:05Z",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_DATE: "2024-01-02T03:04:05Z",
    },
  }).trim();

  await mkdir(join(repository, "dir"), { recursive: true });
  git("init", "--quiet", "--template=", "--initial-branch=fixture", "--object-format=sha1");
  await writeFile(join(repository, "plain.txt"), "abcdef");
  await writeFile(join(repository, unusualName), "0123456789");
  await writeFile(join(repository, "dir", "child.txt"), "nested");
  git("add", "--", ".");
  git("commit", "--quiet", "--no-gpg-sign", "-m", "Git provider fixture");
  const commit = git("rev-parse", "HEAD");
  await writeFile(join(repository, "plain.txt"), "working copy");
  return commit;
}
