import { execFile } from "node:child_process";
import { BackupVaultError } from "./errors.ts";

const GIT_TIMEOUT_MS = 30_000;
const SNAPSHOT_FILE = "snapshot.enc";
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function commandError(command: string): BackupVaultError {
  return new BackupVaultError("git", `Local backup Git command failed: ${command}`);
}

export function localGit(gitDir: string, signal?: AbortSignal) {
  function run(args: string[], input?: string | Buffer, maxBuffer = 4096): Promise<Buffer> {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const child = execFile("git", [
        "--git-dir", gitDir, "-c", "core.hooksPath=/dev/null",
        "-c", "core.fsync=loose-object,reference", ...args,
      ], {
        encoding: "buffer",
        maxBuffer,
        signal,
        timeout: GIT_TIMEOUT_MS,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "",
          GIT_AUTHOR_NAME: "Ledger Backup",
          GIT_AUTHOR_EMAIL: "backup@localhost",
          GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
          GIT_COMMITTER_NAME: "Ledger Backup",
          GIT_COMMITTER_EMAIL: "backup@localhost",
          GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
        },
      }, (error, stdout) => {
        if (signal?.aborted) reject(signal.reason);
        else if (error) reject(commandError(args[0]));
        else resolve(stdout);
      });
      // Git can exit before it reads stdin. The command callback reports its result.
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    });
  }

  async function oid(args: string[], input?: string | Buffer): Promise<string> {
    const value = (await run(args, input)).toString("ascii").trim();
    if (!OID.test(value)) throw commandError(args[0]);
    return value;
  }

  return {
    async checkBare() {
      if ((await run(["rev-parse", "--is-bare-repository"])).toString().trim() !== "true") {
        throw new BackupVaultError("configuration", "Backup requires a local bare Git repository");
      }
    },
    async readRef(ref: string) {
      const [name, commit] = (await run([
        "for-each-ref", "--count=1", "--format=%(refname) %(objectname)", ref,
      ])).toString("ascii").trim().split(" ");
      if (name !== ref) return null;
      if (!OID.test(commit)) throw commandError("for-each-ref");
      return commit;
    },
    async readContainer(commit: string, maxBytes: number) {
      if ((await run(["cat-file", "-t", commit])).toString().trim() !== "commit") {
        throw new BackupVaultError("format", "Backup reference must point to a commit");
      }
      const blob = await oid(["rev-parse", "--verify", `${commit}:${SNAPSHOT_FILE}`]);
      const sizeText = (await run(["cat-file", "-s", blob])).toString("ascii").trim();
      const size = Number(sizeText);
      if (!/^\d+$/.test(sizeText) || !Number.isSafeInteger(size) || size > maxBytes) {
        throw new BackupVaultError("size", "Encrypted backup exceeds the configured size limit");
      }
      return run(["cat-file", "blob", blob], undefined, maxBytes);
    },
    async createCommit(container: Buffer) {
      const blob = await oid(["hash-object", "-w", "--stdin"], container);
      const tree = await oid(["mktree"], `100644 blob ${blob}\t${SNAPSHOT_FILE}\n`);
      return oid(["commit-tree", "--no-gpg-sign", tree, "-m", "Encrypted backup"]);
    },
    async publish(ref: string, commit: string) {
      // The zero old OID permits only creation. Readers see the complete commit or no ref.
      await run(["update-ref", "--no-deref", ref, commit, "0".repeat(commit.length)]);
    },
  };
}
