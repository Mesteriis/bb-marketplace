import { execFile } from "node:child_process";
import { readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

import { BackupFailure, ghFailure } from "./failure.ts";

export { BackupFailure } from "./failure.ts";
const execute = promisify(execFile);
const account = "Mesteriis";
const repository = `${account}/ledger-backups`;
const target = z.object({ full_name: z.literal(repository), private: z.literal(true), visibility: z.literal("private") });
const response = z.object({ commit: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }) });
const limit = 64 * 1024 * 1024;

export async function publishGithubSnapshot(
  path: string, filename: string, signal: AbortSignal,
  run = async (args: string[], token?: string) => (await execute(process.env.LEDGER_BACKUP_GH ?? "gh", args, {
    signal, timeout: 120_000, maxBuffer: 1024 * 1024,
    env: {
      HOME: homedir(), PATH: process.env.PATH, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1",
      ...(token ? { GH_TOKEN: token } : {}),
    },
  })).stdout,
) {
  if (!/^ledger-[a-zA-Z0-9-]+\.sqlite$/.test(filename)) throw new Error("Недопустимое имя снимка.");
  // Every step fails with its own safe code (BackupFailure): the reason reaches the history, never gh's text.
  const size = await step("file", async () => (await stat(path)).size);
  if (size > limit) throw new BackupFailure("too_large", { sizeBytes: size });
  const api = ["api", "--hostname", "github.com"];
  // The machine's active gh account changes with other work; ask gh for the backup account's own token.
  const token = await step("gh_account", async () => (await run(["auth", "token", "--hostname", "github.com", "--user", account])).trim() || undefined);
  await step("gh_account", async () => z.object({ login: z.literal(account) }).parse(JSON.parse(await run([...api, "user"], token))));
  await step("gh_repository", async () => target.parse(JSON.parse(await run([...api, `repos/${repository}`], token))));
  const input = join(dirname(path), "upload.json");
  await step("file", async () => {
    const content = (await readFile(path, { signal })).toString("base64");
    await writeFile(input, JSON.stringify({ message: "Back up Ledger", branch: "main", content }), { mode: 0o600, flag: "wx", signal });
  });
  signal.throwIfAborted();
  const result = await step("upload", () => run([...api, "--method", "PUT",
    `repos/${repository}/contents/snapshots/automatic/${filename}`, "--input", input], token));
  return step("bad_response", async () => response.parse(JSON.parse(result)).commit.sha);

  async function step<T>(code: Parameters<typeof ghFailure>[1], work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (signal.aborted) throw error;
      throw ghFailure(error, code);
    }
  }
}
