import { execFile } from "node:child_process";
import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BackupTarget } from "../backup-host/index.ts";
import { localGit } from "../backup-vault/local-git.ts";
import type { ImportDatabase } from "../import.ts";
import { initializeBackupProfile } from "./snapshot.ts";

export function backupHost(bb: BbPluginApi, db: ImportDatabase) {
  const root = join(bb.server.experimental_dataDir, "plugins", "makosh-ledger");
  const gitDir = process.env.LEDGER_BACKUP_GIT_DIR ?? join(root, "backups.git");
  const destinationPath = process.env.LEDGER_BACKUP_PRIVATE_GIT_DIR;
  const primaryId = "00000000-0000-4000-8000-000000000001";
  const targetId = process.env.LEDGER_RESTORE_PROFILE;
  const selected = targetId !== primaryId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(targetId ?? "") ? targetId : undefined;
  let database: DatabaseSync | undefined;
  let target: BackupTarget | undefined;
  bb.onDispose(() => database?.close());

  async function selectedTarget() {
    if (!selected) return null;
    if (target) return target;
    const directory = join(root, "restored");
    mkdirSync(directory, { mode: 0o700, recursive: true });
    const folder = lstatSync(directory);
    if (!folder.isDirectory() || (folder.mode & 0o077) !== 0) throw new Error("Каталог профилей Ledger недоступен.");
    const path = join(directory, `${selected}.db`);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1)) throw new Error("Отдельный профиль Ledger недоступен.");
    const connection = new DatabaseSync(path, { timeout: 5000 });
    try {
      const occupied = initializeBackupProfile(db, connection);
      target = { id: selected, label: "Отдельный профиль Ledger", db: connection, occupied };
      database = connection;
      return target;
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  return {
    db, gitDir, primaryId,
    readKey() {
      const key = process.env.LEDGER_BACKUP_KEY;
      return key && /^[0-9a-f]{64}$/.test(key) ? Buffer.from(key, "hex") : null;
    },
    targets: {
      selected: selectedTarget,
      find: (id: string) => id === selected ? selectedTarget() : Promise.resolve(null),
    },
    async privateDestination() {
      if (!destinationPath || !isAbsolute(destinationPath)) return null;
      let destination: string;
      try {
        destination = realpathSync(destinationPath);
        const info = statSync(destination);
        if (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()
            || destination === realpathSync(gitDir)) return null;
        await localGit(destination).checkBare();
      } catch {
        return null;
      }
      return {
        async send(snapshotId: string, commit: string, signal: AbortSignal) {
          const ref = `refs/ledger-backups/${snapshotId}`;
          await promisify(execFile)("git", [
            "--git-dir", gitDir, "-c", "core.hooksPath=/dev/null", "push", "--no-verify",
            "--", destination, `${commit}:${ref}`,
          ], {
            signal, timeout: 30_000, maxBuffer: 4096,
            env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
              GIT_ALLOW_PROTOCOL: "file", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
          });
        },
      };
    },
  };
}
