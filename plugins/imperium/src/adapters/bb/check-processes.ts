// К4 (T1575): процессы машины вокруг команды проверки — перечень, снятие и потомки, которых команда оставила.
import * as processSdk from "@get-bb/plugin-sdk/process";

export type Child = ReturnType<typeof processSdk.experimental_spawnHostProcess>;

export interface Listed {
  readonly pid: number;
  readonly parent: number;
  readonly group: number;
  /** Начало процесса, как его печатает `ps`: по нему отличают занятый заново номер. */
  readonly started: string;
  /** Командная строка с окружением (у программ из поставки macOS окружение не видно). */
  readonly command: string;
}

/** `null` — перечень получить нельзя. */
export type Processes = () => Promise<Listed[] | null | "forbidden">;
/** Отрицательный номер — вся группа. */
export type Kill = (pid: number) => void;

/** Метка в окружении команды: по ней узнаётся потомок, чей родитель уже вышел. */
export const RUN_MARK = "IMPERIUM_CHECK_RUN";
const PS_MS = 30_000;
const PS_FORMAT = "pid=,ppid=,pgid=,lstart=,command=";
const PS_ARGS = process.platform === "darwin" ? ["-A", "-E", "-ww", "-o", PS_FORMAT] : ["axeww", "-o", PS_FORMAT];
const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s(.*)$/;

/** Нет ли уже группы процессов: без `ps` (песочница его не пускает) это всё, что можно узнать. Отказ в правах — группа есть. */
export type GroupGone = (group: number) => boolean;
export const groupGone: GroupGone = (group) => {
  try {
    process.kill(-group, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
};

export const killProcess: Kill = (pid) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // процесса или группы уже нет
  }
};

/** Всё, что напечатала программа на стандартный вывод; поток ошибок не читается. */
export function collect(child: Child, timeoutMs: number, onData: (chunk: Buffer) => void): Promise<number | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.pid !== undefined && killProcess(-child.pid), timeoutMs);
    const done = (code: number | null) => {
      clearTimeout(timer);
      resolve(code);
    };
    child.stdout?.on("data", onData);
    child.on("error", () => done(null));
    child.on("close", done);
  });
}

const FORBIDDEN = ["EPERM", "EACCES"];
const isForbidden = (error: unknown): boolean => FORBIDDEN.includes((error as NodeJS.ErrnoException | undefined)?.code ?? "");

/** `null` — перечень не получен в этот раз; `forbidden` — запускать `ps` здесь нельзя вовсе (песочница), повтор не поможет. */
export const systemProcesses: Processes = async () => {
  try {
    return await listed();
  } catch (error) {
    if (isForbidden(error)) return "forbidden";
    throw error;
  }
};

async function listed(): Promise<Listed[] | null> {
  const chunks: Buffer[] = [];
  const ps = processSdk.experimental_spawnHostProcess("/bin/ps", PS_ARGS, { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, stdio: ["ignore", "pipe", "ignore"] });
  let refused: unknown;
  ps.on("error", (error) => (refused = error));
  const code = await collect(ps, PS_MS, (chunk) => chunks.push(chunk));
  if (isForbidden(refused)) throw refused;
  if (code !== 0) return null;
  return Buffer.concat(chunks).toString("utf8").split("\n").flatMap((line) => {
    const found = PS_LINE.exec(line);
    return found === null ? []
      : [{ pid: Number(found[1]), parent: Number(found[2]), group: Number(found[3]), started: found[4]!, command: found[5]! }];
  });
}

/**
 * Дополняет `found` всеми, кто свой по `ours`, и их потомками. Родство считается только от родителя с тем же началом, что
 * записано: номер умершего потомка мог достаться чужому, и всё запущенное им своим не становится.
 */
export function grow(found: Map<number, string>, list: readonly Listed[], ours: (one: Listed) => boolean): void {
  const starts = new Map(list.map((one) => [one.pid, one.started]));
  const child = (one: Listed): boolean => found.has(one.parent) && starts.get(one.parent) === found.get(one.parent);
  for (let grown = true; grown;) {
    grown = false;
    for (const one of list) {
      if (found.has(one.pid) || !(child(one) || ours(one))) continue;
      found.set(one.pid, one.started);
      grown = true;
    }
  }
}

/**
 * Всё, что породила команда: по родству, пока оно есть (перечень снимается и во время работы), и по метке окружения, когда
 * родитель уже вышел. Начало процесса сверяется перед снятием: номер мог достаться чужому.
 */
export function offspringOf(root: number, mark: string, processes: Processes, kill: Kill, onRoot: (started: string) => void) {
  const found = new Map<number, string>();
  let rootStarted: string | undefined;
  let over = false;
  const look = async (): Promise<Listed[]> => {
    const seen = await processes().catch(() => null);
    const list = seen === null || seen === "forbidden" ? [] : seen;
    const own = list.find((one) => one.pid === root);
    // Начало самой команды узнаётся, только пока она идёт: после конца её номер может занять чужой.
    if (!over && own !== undefined && rootStarted === undefined) {
      rootStarted = own.started;
      onRoot(rootStarted);
    }
    const rooted = own !== undefined && own.started === rootStarted;
    grow(found, list, (one) => one.pid !== root && ((rooted && one.parent === root) || one.command.includes(mark)));
    return list;
  };
  const sweep = async (): Promise<void> => {
    for (const { pid, started } of await look()) {
      if (found.get(pid) !== started) continue;
      kill(-pid);
      kill(pid);
    }
  };
  const hasRemaining = async (): Promise<boolean> =>
    (await look()).some(({ pid, group, started }) => pid !== root && (group === root || found.get(pid) === started));
  const ended = (): void => {
    over = true;
  };
  return { look, sweep, ended, hasRemaining };
}
