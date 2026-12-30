import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";

/** lockf блокирует унаследованный дескриптор. Ядро снимает блокировку при выходе владельца. */
export async function acquireGraphLock(path: string, signal: AbortSignal): Promise<() => Promise<void>> {
  signal.throwIfAborted();
  const file = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Путь блокировки графа не является файлом");
    signal.throwIfAborted();
    const child = spawn("/usr/bin/lockf", ["-s", "3"], {
      cwd: "/", stdio: ["ignore", "ignore", "ignore", file.fd], env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
    });
    const cancel = () => { child.kill("SIGKILL"); };
    const locked = await new Promise<boolean>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", code => resolve(code === 0));
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    }).finally(() => signal.removeEventListener("abort", cancel));
    signal.throwIfAborted();
    if (!locked) throw new Error("Не удалось получить блокировку графа");
    return () => file.close();
  } catch (error) {
    await file.close();
    throw error;
  }
}
