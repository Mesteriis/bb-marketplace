import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { localGit } from "../backup-vault/local-git.ts";
import { snapshotId } from "./contract.ts";

const runGit = promisify(execFile);

export async function listSnapshotIds(gitDir: string, signal: AbortSignal) {
  await localGit(gitDir, signal).checkBare();
  const { stdout } = await runGit("git", [
    "--git-dir", gitDir, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/ledger-backups/",
  ], {
    signal, timeout: 30_000, maxBuffer: 1024 * 1024,
    env: {
      PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "",
    },
  });
  return stdout.split("\n").filter(value => snapshotId.safeParse(value).success);
}
