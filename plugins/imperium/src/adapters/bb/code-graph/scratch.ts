import { lstat, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { endPrevious, runRecord } from "../check-previous-run.ts";
import { killProcess, systemProcesses } from "../check-processes.ts";

const BOOT = Date.now() - process.uptime() * 1_000;
const prefix = /^(card-|\.install-)(?:(\d+)-)?[\w-]+$/;

export const graphScratch = (root: string, kind: "card" | ".install") => mkdtemp(join(root, `${kind}-${process.pid}-`));

function ownerLives(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

export async function cleanGraphScratch(root: string): Promise<void> {
  const real = await realpath(root);
  for (const entry of await readdir(real, { withFileTypes: true })) {
    const named = prefix.exec(entry.name);
    if (!entry.isDirectory() || named === null || (named[2] !== undefined && ownerLives(Number(named[2])))) continue;
    const directory = join(real, entry.name);
    const stat = await lstat(directory).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    if (!stat?.isDirectory() || stat.birthtimeMs >= BOOT) continue;
    if (named[1] === "card-") {
      // Совместимость с записью старого запуска, где ключом служил полный путь к tree.
      for (const key of ["card", join(directory, "tree")]) {
        const previous = await runRecord(directory, key).read();
        if (previous !== undefined && !await endPrevious(previous, systemProcesses, killProcess)) {
          throw new Error("Старая операция графа карточки ещё работает");
        }
      }
    }
    await rm(directory, { recursive: true, force: true });
  }
}
