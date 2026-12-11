import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { githubBackupContract, githubBackupHistory, githubBackupRecord, githubBackupSchedule } from "./contract.ts";
import { pruneGithubReleases, publishGithubRelease } from "./publish.ts";
import { BackupFailure, reasonText } from "./failure.ts";

type Record = z.infer<typeof githubBackupRecord>;
type Options = { enabled: boolean; workDir: string; publish?: typeof publishGithubRelease; prune?: typeof pruneGithubReleases };
const key = "github-backup-history";

type HostDatabase = ReturnType<BbPluginApi["storage"]["database"]>;

/**
 * Copies the plugin's live database through the host's own connection (better-sqlite3's online backup). The live
 * file is never opened by a second SQLite library in this process: closing such a handle drops every POSIX lock the
 * process holds on the file, the host's too, and the next connection to close may then delete the live WAL.
 * The copy is another file, so node:sqlite may open it.
 */
async function capture(source: Pick<HostDatabase, "backup">, target: string, signal: AbortSignal) {
  await source.backup(target, { progress: () => { signal.throwIfAborted(); return 100; } });
  signal.throwIfAborted();
  const copy = new DatabaseSync(target);
  try {
    copy.exec("PRAGMA journal_mode=DELETE");
    if (copy.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") {
      throw new Error("Не удалось проверить снимок SQLite.");
    }
  } finally { copy.close(); }
}

export function registerGithubBackups(bb: BbPluginApi, owner: BbPluginApi, {
  enabled, workDir, publish = publishGithubRelease, prune = pruneGithubReleases,
}: Options) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let active: { id: string; result: Promise<Record> } | undefined;
  bb.onDispose(() => lifetime.abort());

  async function rows() {
    return githubBackupHistory.parse(await bb.storage.kv.get(key) ?? []);
  }

  async function store(record: Record) {
    await bb.storage.kv.set(key, [record, ...(await rows()).filter(row => row.id !== record.id)].slice(0, 50));
    return record;
  }

  async function perform(record: Record) {
    await store(record);
    let temporary: string | undefined;
    let result: Record;
    let failure: Record["status"] = "snapshot_failed";
    try {
      await mkdir(workDir, { recursive: true, mode: 0o700 });
      // Folders of runs interrupted before they cleaned up (a second open copy of the data): only one run is active here.
      for (const name of await readdir(workDir)) if (name.startsWith("run-")) await rm(join(workDir, name), { recursive: true, force: true });
      temporary = await mkdtemp(join(workDir, "run-"));
      const target = join(temporary, "data.sqlite");
      await capture(bb.storage.database(), target, signal);
      failure = "upload_failed";
      const copy = await publish(target, record.startedAt, record.id, signal);
      result = { ...record, status: "uploaded", release: { tag: copy.tag, sizeBytes: copy.sizeBytes, ...copy.hashChecked ? {} : { hash: "unchecked" as const } } };
      // Only after the copy is uploaded and fully checked (size and hash); a failure here is the clean-up's, not the run's.
      if (!copy.hashChecked) result.cleanup = { code: "hash_unchecked", deleted: 0, failed: 0 };
      else try {
        const pruned = await prune(new Date().toISOString(), copy.tag, signal);
        result.cleanup = { code: pruned.failed ? "delete_failed" : "done", ...pruned };
      } catch {
        if (signal.aborted) throw signal.reason;
        result.cleanup = { code: "list_failed", deleted: 0, failed: 0 };
      }
    } catch (error) {
      // Only the safe code is kept: the text of an error may carry a token or a path.
      const reason = signal.aborted ? { code: "interrupted" as const } : error instanceof BackupFailure ? error.reason
        : { code: failure === "snapshot_failed" ? "snapshot" as const : "unknown" as const };
      result = { ...record, status: signal.aborted ? "interrupted" : failure, reason };
    } finally {
      if (temporary) await rm(temporary, { recursive: true, force: true });
    }
    return store(result);
  }

  function run() {
    signal.throwIfAborted();
    if (!active) {
      const id = randomUUID();
      const record = { id, startedAt: new Date().toISOString(), status: "running" } as const;
      active = { id, result: perform(record).finally(() => { active = undefined; }) };
    }
    return active.result;
  }

  owner.rpc.register(defineRpcContract(githubBackupContract), {
    async "backup.githubHistory"() {
      const records = (await rows()).map(row => row.status === "running" && row.id !== active?.id
        ? { ...row, status: "interrupted" as const } : row);
      return { enabled, records };
    },
    "backup.githubRun"() {
      if (!enabled) throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Резервирование в GitHub отключено." });
      return run();
    },
  }, { experimental_discoverable: false });

  if (enabled) bb.background.schedule("github-backup", githubBackupSchedule, async () => {
    // Not uploaded is a failure of the run (a part sent is not a copy); the next scheduled run tries again from the start.
    const result = await run();
    if (result.status !== "uploaded") {
      throw new Error(`Не удалось отправить резервную копию Ledger: ${result.reason ? reasonText(result.reason) : "причина не распознана"}.`);
    }
  });
}
