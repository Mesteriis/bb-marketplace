// The nightly copy as a GitHub release of the private backup repository (owner's decision 05.12.2026): one release per copy
// with one SQLite file, so a copy and its tag leave together and the limit of 1000 files per release is never reached.
// The release is created as a draft (no tag yet), the file uploaded, its size and SHA-256 checked against the local file,
// and only then published. The retention deletes only automatic copies (`ledger-auto-…` release, name and file) after a
// successful copy; copies in the git history (`snapshots/automatic/`), manual copies and other releases are never touched.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

import { autoCopyTag, parseAutoCopyTag, retainCopies } from "../../../core/backup/retention.ts";
import { BackupFailure, ghFailure } from "./failure.ts";

export { BackupFailure } from "./failure.ts";
const execute = promisify(execFile);
const account = "Mesteriis";
const repository = `${account}/ledger-backups`;
const target = z.object({ full_name: z.literal(repository), private: z.literal(true), visibility: z.literal("private") });
/**
 * «Each file included in a release must be under 2 GiB» —
 * https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases (checked 2026-12-06).
 */
export const releaseFileLimit = 2 * 1024 ** 3 - 1;

/** A gh call; `timeout` — its own limit in ms (the upload's), else 120 s. */
type Run = (args: string[], token?: string, timeout?: number) => Promise<string>;
/** The upload's limit: 120 s and a second per MiB (a slow line of 1 MiB/s still uploads the largest file allowed). */
export const uploadTimeoutMs = (sizeBytes: number) => 120_000 + Math.ceil(sizeBytes / 1024 / 1024) * 1000;
const defaultRun = (signal: AbortSignal): Run => async (args, token, timeout) => (await execute(process.env.LEDGER_BACKUP_GH ?? "gh", args, {
  signal, timeout: timeout ?? 120_000, maxBuffer: 1024 * 1024,
  env: {
    HOME: homedir(), PATH: process.env.PATH, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1",
    ...(token ? { GH_TOKEN: token } : {}),
  },
})).stdout;
const api = ["api", "--hostname", "github.com"];
const created = z.object({ id: z.int().positive(), tag_name: z.string(), draft: z.literal(true) });
const uploaded = z.object({ name: z.string(), state: z.literal("uploaded"), size: z.int().nonnegative(), digest: z.string().nullable() });
const published = z.object({ id: z.int().positive(), tag_name: z.string(), draft: z.literal(false) });

/** Signs in as the backup account (the machine's active gh account changes with other work) and checks the repository. */
async function signIn(run: Run, step: Step) {
  const token = await step("gh_account", async () => (await run(["auth", "token", "--hostname", "github.com", "--user", account])).trim() || undefined);
  await step("gh_account", async () => z.object({ login: z.literal(account) }).parse(JSON.parse(await run([...api, "user"], token))));
  await step("gh_repository", async () => target.parse(JSON.parse(await run([...api, `repos/${repository}`], token))));
  return token;
}

type Step = <T>(code: Parameters<typeof ghFailure>[1], work: () => Promise<T>) => Promise<T>;
const stepper = (signal: AbortSignal): Step => async (code, work) => {
  try {
    return await work();
  } catch (error) {
    if (signal.aborted) throw error;
    throw ghFailure(error, code);
  }
};

async function sha256(path: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Uploads the copy made at `at` by run `id`; every step fails with its own safe code, never gh's text. */
export async function publishGithubRelease(path: string, at: string, id: string, signal: AbortSignal, run: Run = defaultRun(signal)) {
  const step = stepper(signal);
  const tag = autoCopyTag(at, id);
  if (!parseAutoCopyTag(tag)) throw new Error("Недопустимое имя копии.");
  const filename = `${tag}.sqlite`;
  const sizeBytes = await step("file", async () => (await stat(path)).size);
  if (sizeBytes > releaseFileLimit) throw new BackupFailure("too_large", { sizeBytes, limitBytes: releaseFileLimit });
  const token = await signIn(run, step);
  const local = await step("file", () => sha256(path, signal));
  // The file goes under its release name (gh sends the path given); the request body of the release beside it.
  const file = join(dirname(path), filename);
  const request = join(dirname(path), "release.json");
  await step("file", async () => {
    await copyFile(path, file);
    await writeFile(request, JSON.stringify({ tag_name: tag, target_commitish: "main", name: tag, draft: true, prerelease: false, make_latest: "false",
      body: "Автоматическая ночная копия Ledger: один файл SQLite. Удаляется по правилу хранения Ledger (30 дней, конец месяца — бессрочно)." }),
    { mode: 0o600, flag: "wx", signal });
  });
  signal.throwIfAborted();
  // Drafts an earlier run could not remove (its check failed and the deletion too): this mechanism's own, before uploading.
  try {
    for (const row of await listReleases(run, token)) {
      if (row.draft && own(row)) await run([...api, "--method", "DELETE", `repos/${repository}/releases/${row.id}`], token);
    }
  } catch {
    if (signal.aborted) throw signal.reason;
  }
  const draft = await step("upload", async () => created.parse(JSON.parse(await run([...api, "--method", "POST", `repos/${repository}/releases`, "--input", request], token))));
  try {
    if (draft.tag_name !== tag) throw new BackupFailure("bad_response");
    const asset = await step("upload", async () => uploaded.parse(JSON.parse(await run([...api, "--method", "POST",
      "-H", "Content-Type: application/octet-stream", `https://uploads.github.com/repos/${repository}/releases/${draft.id}/assets?name=${filename}`,
      "--input", file], token, uploadTimeoutMs(sizeBytes)))));
    // The size always; the hash when GitHub gives one as SHA-256 (the format is not documented): another — not a copy.
    const hashed = asset.digest !== null && /^sha256:[0-9a-f]{64}$/u.test(asset.digest);
    if (asset.name !== filename || asset.size !== sizeBytes || (hashed && asset.digest !== `sha256:${local}`)) throw new BackupFailure("verify");
    signal.throwIfAborted();
    const done = await step("upload", async () => published.parse(JSON.parse(await run([...api, "--method", "PATCH", `repos/${repository}/releases/${draft.id}`,
      "-F", "draft=false"], token))));
    if (done.tag_name !== tag) throw new BackupFailure("bad_response");
    return { tag, releaseId: draft.id, sizeBytes, sha256: local, hashChecked: hashed };
  } catch (error) {
    // This run's own draft does not stay behind a failure; if it cannot be removed now, the next run removes it first.
    await run([...api, "--method", "DELETE", `repos/${repository}/releases/${draft.id}`], token).catch(() => undefined);
    throw error;
  }
}

/** Every release of the repository, as the clean-up reads them. */
async function listReleases(run: Run, token: string | undefined) {
  return (await run([...api, "--paginate", "--jq", ".[] | {id, tag_name, name, draft, assets: [.assets[] | {name, state}]}",
    `repos/${repository}/releases?per_page=100`], token)).split("\n").filter(Boolean).map(line => listed.parse(JSON.parse(line)));
}
/** A release this mechanism made: its tag by the pattern, its name the tag, its files only `<tag>.sqlite`. */
const own = (row: z.output<typeof listed>) => Boolean(parseAutoCopyTag(row.tag_name)) && row.name === row.tag_name
  && row.assets.every(asset => asset.name === `${row.tag_name}.sqlite`);

const listed = z.object({ id: z.int().positive(), tag_name: z.string(), name: z.string().nullable(), draft: z.boolean(),
  assets: z.array(z.object({ name: z.string(), state: z.string() })) });

/**
 * Deletes the automatic copies the retention drops (each release, then its tag) and the tags of copies whose release an
 * earlier clean-up already deleted. Never `keep` (the copy just uploaded). A failed deletion is counted, not thrown: the
 * next run tries again. Throws (a safe code) only when the list cannot be read.
 */
export async function pruneGithubReleases(now: string, keep: string, signal: AbortSignal, run: Run = defaultRun(signal)) {
  const step = stepper(signal);
  const token = await signIn(run, step);
  const lines = (text: string) => text.split("\n").filter(Boolean);
  const releases = await step("bad_response", () => listReleases(run, token));
  const mine = releases.filter(own);
  const copies = mine.map(row => ({ tag: row.tag_name, at: parseAutoCopyTag(row.tag_name)!.at,
    complete: !row.draft && row.assets.length === 1 && row.assets[0].state === "uploaded" }));
  const drop = new Set(retainCopies(copies, now).drop.filter(tag => tag !== keep));
  const refs = await step("bad_response", async () => lines(await run([...api, "--paginate", "--jq", ".[].ref",
    `repos/${repository}/git/matching-refs/tags/ledger-auto-`], token)));
  const withRelease = new Set(releases.map(row => row.tag_name));
  const orphans = refs.map(ref => ref.replace(/^refs\/tags\//u, "")).filter(tag => parseAutoCopyTag(tag) && !withRelease.has(tag) && tag !== keep);
  let deleted = 0;
  let failed = 0;
  const deleteTag = (tag: string) => run([...api, "--method", "DELETE", `repos/${repository}/git/refs/tags/${tag}`], token);
  for (const row of mine.filter(release => drop.has(release.tag_name))) {
    signal.throwIfAborted();
    try {
      await run([...api, "--method", "DELETE", `repos/${repository}/releases/${row.id}`], token);
      // A draft has no tag yet; a published copy's tag goes with it.
      if (!row.draft && refs.includes(`refs/tags/${row.tag_name}`)) await deleteTag(row.tag_name);
      deleted++;
    } catch {
      if (signal.aborted) throw signal.reason;
      failed++;
    }
  }
  for (const tag of orphans) {
    signal.throwIfAborted();
    try {
      await deleteTag(tag);
      deleted++;
    } catch {
      if (signal.aborted) throw signal.reason;
      failed++;
    }
  }
  return { deleted, failed };
}
