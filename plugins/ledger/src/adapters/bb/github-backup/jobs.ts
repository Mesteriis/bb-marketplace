import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { githubBackupContract, githubBackupHistory, githubBackupRecord, githubBackupSchedule } from "./contract.ts";
import { publishGithubSnapshot } from "./publish.ts";

type Record = z.infer<typeof githubBackupRecord>;
type Options = { enabled: boolean; dbPath: string; workDir: string; publish?: typeof publishGithubSnapshot };
const key = "github-backup-history";

async function capture(source: string, target: string, signal: AbortSignal) {
  const db = new DatabaseSync(source, { readOnly: true, timeout: 5000 });
  try {
    await backup(db, target, { progress: () => signal.throwIfAborted() });
  } finally { db.close(); }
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
  enabled, dbPath, workDir, publish = publishGithubSnapshot,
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
      temporary = await mkdtemp(join(workDir, "run-"));
      const target = join(temporary, "data.sqlite");
      await capture(dbPath, target, signal);
      failure = "upload_failed";
      const stamp = record.startedAt.replace(/[^0-9TZ]/g, "");
      const commit = await publish(target, `ledger-${stamp}-${record.id}.sqlite`, signal);
      result = { ...record, status: "uploaded", commit };
    } catch {
      result = { ...record, status: signal.aborted ? "interrupted" : failure };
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
    if ((await run()).status !== "uploaded") throw new Error("Не удалось отправить резервную копию Ledger.");
  });
}
