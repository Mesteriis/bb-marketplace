// К4 (T1575): что запущено в рабочей копии — записано на диске host. Процесс host мог погибнуть, а команда продолжает писать в
// копию: до нового запуска она находится и завершается, а если убедиться в этом нельзя — новый запуск не начинается.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { grow, groupGone, RUN_MARK, type GroupGone, type Kill, type Listed, type Processes } from "./check-processes.ts";

const Record = z.object({ mark: z.string(), pid: z.number().int().positive().optional(), started: z.string().optional() });
export type RunRecord = z.infer<typeof Record>;

/** Сколько раз и с какой паузой ждут, что снятые процессы исчезнут. */
const LOOKS = 20;
const PAUSE_MS = 100;

/** Запись о запуске в копии `cwd`; записи идут по очереди. */
export function runRecord(dataDir: string, cwd: string) {
  const directory = join(dataDir, "check-runs");
  const file = join(directory, `${createHash("sha256").update(cwd).digest("hex").slice(0, 32)}.json`);
  let last: Promise<unknown> = Promise.resolve();
  const after = <T>(task: () => Promise<T>): Promise<T> => {
    const next = last.then(task, task);
    last = next.catch(() => undefined);
    return next;
  };
  const current = async (): Promise<RunRecord | undefined> => {
    try {
      return Record.parse(JSON.parse(await readFile(file, "utf8")));
    } catch {
      return undefined;
    }
  };
  return {
    read: (): Promise<RunRecord | undefined> => after(current),
    write: (record: RunRecord): Promise<void> => after(async () => {
      await mkdir(directory, { recursive: true });
      await writeFile(`${file}.new`, JSON.stringify(record));
      await rename(`${file}.new`, file);
    }),
    /** Только свою: после перезагрузки модуля host на этом месте может лежать запись нового запуска. */
    remove: (mark: string): Promise<void> => after(async () => {
      if ((await current())?.mark === mark) await rm(file, { force: true });
    }),
  };
}

/** Процессы прежней группы. Номер занятой группы система заново не выдаёт: лидер с другим началом — группы уже нет. */
function groupOf(list: readonly Listed[], root: number | undefined, started: string | undefined): Listed[] {
  const leader = list.find((one) => one.pid === root);
  const replaced = leader !== undefined && started !== undefined && leader.started !== started;
  return replaced ? [] : list.filter((one) => one.group === root);
}

/** Что на машине осталось от прежнего запуска; `undefined` — группу с его номером не отличить от чужой. */
function remains({ mark, pid: root, started }: RunRecord, list: readonly Listed[]) {
  const token = `${RUN_MARK}=${mark}`;
  const group = groupOf(list, root, started);
  const ours = group.some((one) => one.command.includes(token) || (one.pid === root && one.started === started));
  if (group.length > 0 && !ours) return undefined;
  const found = new Map<number, string>();
  grow(found, list, (one) => one.command.includes(token) || (ours && one.group === root));
  return { token, found, group: ours ? root : undefined };
}

/** Дожидается, что снятых и несущих метку в перечне больше нет. */
async function gone(token: string, found: ReadonlyMap<number, string>, processes: Processes): Promise<boolean> {
  for (let look = 0; look < LOOKS; look += 1) {
    const now = await processes().catch(() => null);
    if (now === null || now === "forbidden") return false;
    if (!now.some((one) => one.command.includes(token) || found.get(one.pid) === one.started)) return true;
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
  return false;
}

/**
 * Завершает то, что осталось от прежнего запуска. Где `ps` запрещён вовсе, хватает того, что группы команды больше
 * нет; разовый сбой перечня — отказ, как и прежде.
 * `false` — убедиться, что ничего не осталось, нельзя: группа ещё есть или номер её не записан, группу с тем же номером не отличить от чужой либо процесс не умирает. Чужое не снимается.
 */
export async function endPrevious(record: RunRecord, processes: Processes, kill: Kill, absent: GroupGone = groupGone): Promise<boolean> {
  const list = await processes().catch(() => null);
  if (list === "forbidden") return record.pid !== undefined && absent(record.pid);
  const left = list === null ? undefined : remains(record, list);
  if (left === undefined) return false;
  if (left.found.size === 0) return true;
  if (left.group !== undefined) kill(-left.group);
  for (const pid of left.found.keys()) {
    kill(-pid);
    kill(pid);
  }
  return gone(left.token, left.found, processes);
}
