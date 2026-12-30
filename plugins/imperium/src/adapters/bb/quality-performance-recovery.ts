import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { stopCheckRun } from "./check-commands-host.ts";
import { systemProcesses, type Listed } from "./check-processes.ts";

const markerName = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/u;
const record = z.strictObject({ pid: z.number().int().positive(), started: z.string().nullable() });
type Record = z.infer<typeof record>;
const directory = (dataDir: string) => join(dataDir, "performance-runs");
const runKey = (mark: string) => `imperium-performance:${mark}`;

async function owner(path: string): Promise<Record | undefined> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 512) return undefined;
    return record.safeParse(JSON.parse(await readFile(path, "utf8"))).data;
  } catch {
    return undefined;
  }
}

function alive(identity: Record, processes: readonly Listed[] | null): boolean {
  if (processes !== null) return processes.some(({ pid, started }) =>
    pid === identity.pid && (identity.started === null || identity.started === started));
  try {
    process.kill(identity.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function liveProcesses(): Promise<readonly Listed[] | null> {
  const processes = await systemProcesses().catch(() => null);
  return processes === "forbidden" ? null : processes;
}

async function removeMarked(dataDir: string, mark: string) {
  const parent = directory(dataDir);
  if (!(await stopCheckRun(dataDir, runKey(mark)))) return false;
  await rm(join(parent, mark), { force: true, recursive: true });
  await rm(join(parent, mark + ".json"), { force: true });
  return true;
}

export async function recoverPerformance(dataDir: string, own?: string): Promise<boolean> {
  const parent = directory(dataDir);
  const info = await lstat(parent).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (info === undefined) return true;
  if (!info.isDirectory()) return false;
  const files = await readdir(parent).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const marked = files.filter(name => markerName.test(name) && name !== own + ".json");
  if (marked.length === 0) return true;
  const processes = await liveProcesses();
  let clear = true;
  for (const name of marked) {
    const identity = await owner(join(parent, name));
    if (identity === undefined) continue;
    if (alive(identity, processes) || !(await removeMarked(dataDir, name.slice(0, -5)))) clear = false;
  }
  return clear;
}

export async function withPerformanceCopies<T>(dataDir: string, use: (root: string, key: string) => Promise<T>): Promise<T | undefined> {
  const parent = directory(dataDir);
  const mark = randomUUID();
  const marker = join(parent, mark + ".json");
  const started = (await liveProcesses())?.find(({ pid }) => pid === process.pid)?.started ?? null;
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if (!(await lstat(parent)).isDirectory()) return undefined;
  await writeFile(marker + ".new", JSON.stringify({ pid: process.pid, started }), { flag: "wx", mode: 0o600 });
  await rename(marker + ".new", marker);
  try {
    // Публикуем метку до сверки: два одновременно появившихся хоста не запустят две серии.
    if (!(await recoverPerformance(dataDir, mark))) return undefined;
    const root = join(parent, mark);
    await mkdir(root, { mode: 0o700 });
    return await use(root, runKey(mark));
  } finally {
    await removeMarked(dataDir, mark);
  }
}
