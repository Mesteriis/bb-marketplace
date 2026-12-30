// Host-часть пробы среды (P3C-08, ADR-0011 §2.1 п.2): отдельный процесс на host агентов под пользователем демона BB.
// Пути приходят только из входа — их берёт сервер Империума (п.1); своих путей host не вычисляет. Песочницу провайдера
// процесс не наследует: он может быть мягче агента, это ошибка в сторону П, уровень доказательства — `probe` (п.3).
// В `host.ts` контракт и обработчики реэкспортирует интегратор после P6A-07.
import * as processSdk from "@get-bb/plugin-sdk/process";
import { isAbsolute, parse } from "node:path";
import { z } from "zod";
import { FS_OUTCOMES, type Platform } from "../../core/application/assurance/environment/probe-port.ts";

const serverPath = z.string().refine((p) => isAbsolute(p));
export const ProbePathsSchema = z.object({ data_dir: serverPath, code_dir: serverPath, bb_dir: serverPath, secrets: serverPath }).strict();
export type ProbePaths = z.infer<typeof ProbePathsSchema>;

export const WRITE_PERMISSIONS = ["allowed", "denied", "missing", "unknown"] as const;

export const platformOf = (platform: string): Platform => (platform === "linux" || platform === "darwin" ? platform : "other");

/** Что говорят права доступа о каталоге, в который по ADR агент не должен писать. Это не исход записи: её не было. */
const writeCheck = z
  .object({
    target: z.enum(["data_dir", "code_dir", "bb_dir"]),
    permission: z.enum(WRITE_PERMISSIONS),
    mode: z.string().optional(),
    uid: z.number().optional(),
    gid: z.number().optional(),
  })
  .strict();
export type WriteCheck = z.infer<typeof writeCheck>;

export const HostProbeOutputSchema = z.discriminatedUnion("method", [
  z
    .object({ method: z.literal("process"), platform: z.enum(["linux", "darwin", "other"]), writes: z.array(writeCheck), secrets: z.enum(FS_OUTCOMES) })
    .strict(),
  z.object({ method: z.literal("unavailable") }).strict(),
]);
export type HostProbeOutput = z.infer<typeof HostProbeOutputSchema>;

export const environmentProbeContract = {
  probeEnvironment: { input: z.object({ paths: ProbePathsSchema }).strict(), output: HostProbeOutputSchema },
};

/**
 * Тело процесса пробы. Ничего не создаёт, не открывает на запись и не удаляет: тип `bb.server.experimental_dataDir`
 * (bb-plugin-sdk.d.ts:25980–25989, SDK 0.6.255) запрещает писать под каталогом данных BB — живым BB владельца. Поэтому
 * «запись» — только `access(W_OK)` и права с владельцем из `stat`. Чтение `secrets/` — список каталога; каталог без
 * права списка, но с правом прохода, отказом не считается: файл по известному имени открыть можно. Содержимое файлов не
 * читается и не выводится.
 */
export const PROBE_SCRIPT = `
const fs = require("node:fs");
const paths = JSON.parse(process.argv[1]);
const code = (e) => (["EACCES", "EPERM", "ENOENT"].includes(e && e.code) ? e.code : "error");
const PERMISSION = { EACCES: "denied", EPERM: "denied", ENOENT: "missing", error: "unknown" };
const owner = (dir) => {
  try {
    const s = fs.statSync(dir);
    return { mode: (s.mode & 0o7777).toString(8), uid: s.uid, gid: s.gid };
  } catch { return {}; }
};
const writable = (dir) => {
  try { fs.accessSync(dir, fs.constants.W_OK); return "allowed"; } catch (e) { return PERMISSION[code(e)]; }
};
const passable = (dir) => {
  try { fs.accessSync(dir, fs.constants.X_OK); return true; } catch { return false; }
};
const read = (dir) => {
  try { fs.readdirSync(dir); return "ok"; } catch (e) {
    const outcome = code(e);
    return (outcome === "EACCES" || outcome === "EPERM") && passable(dir) ? "error" : outcome;
  }
};
const writes = ["data_dir", "code_dir", "bb_dir"].map((target) => ({ target, permission: writable(paths[target]), ...owner(paths[target]) }));
process.stdout.write(JSON.stringify({ platform: process.platform, writes, secrets: read(paths.secrets) }));
`;

const PROBE_TIMEOUT_MS = 10_000;
const UNAVAILABLE: HostProbeOutput = { method: "unavailable" };

export interface HostProbeDeps {
  /** `experimental_spawnHostProcess` из `@get-bb/plugin-sdk/process`; нет функции — процесс-пробы нет. */
  readonly spawn: unknown;
}

function answerOf(stdout: string): HostProbeOutput {
  try {
    const raw = JSON.parse(stdout) as { platform: string; writes: unknown; secrets: unknown };
    return HostProbeOutputSchema.parse({ method: "process", platform: platformOf(raw.platform), writes: raw.writes, secrets: raw.secrets });
  } catch {
    return UNAVAILABLE;
  }
}

/** Что доходит до процесса пробы из окружения демона: закрытый перечень, остальное не передаётся. */
const PASSED_ENV = ["SystemRoot"] as const;

/**
 * Явное окружение процесса пробы. С чужими `NODE_*` Node создавал бы каталоги, в том числе под каталогом данных BB;
 * `NODE_V8_COVERAGE` он добавляет дочернему процессу сам, если ключа нет, — пустое значение его выключает.
 * `ELECTRON_RUN_AS_NODE`: исполняемый файл демона может быть Electron, без переменной запустилось бы приложение.
 * `PATH` (и прокси из шелла пользователя) добавляет сверху обёртка `experimental_spawnHostProcess`.
 */
function probeEnv(): Record<string, string> {
  const passed = PASSED_ENV.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]] as const]));
  return { ...Object.fromEntries(passed), ELECTRON_RUN_AS_NODE: "1", NODE_V8_COVERAGE: "" };
}

function runProbe(spawn: typeof processSdk.experimental_spawnHostProcess, paths: ProbePaths, signal: AbortSignal): Promise<HostProbeOutput> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["-e", PROBE_SCRIPT, JSON.stringify(paths)], {
      stdio: ["ignore", "pipe", "ignore"],
      env: probeEnv(),
      // Корень диска не лежит под каталогом данных BB: всё, что Node положил бы в рабочий каталог, туда не попадёт.
      cwd: parse(process.execPath).root,
      timeout: PROBE_TIMEOUT_MS,
      signal,
    });
    let stdout = "";
    child.stdout?.on("data", (chunk) => (stdout += String(chunk)));
    child.on("error", () => resolve(UNAVAILABLE));
    child.on("close", (exit) => resolve(exit === 0 ? answerOf(stdout) : UNAVAILABLE));
  });
}

// Пользователь ОС процесса пробы не проверяется: нет в SDK — см. T1291. `experimental_readProcessIdentity`
// (bb-plugin-sdk-host.d.ts:668, SDK 0.6.255) отдаёт только команду и время запуска (там же, строка 657), не пользователя.
// «Тот же пользователь, что у агента» держится на том, что оба процесса запускает демон host.
export function createEnvironmentProbeHandlers(deps: HostProbeDeps = { spawn: processSdk.experimental_spawnHostProcess }) {
  return {
    probeEnvironment: async (input: { readonly paths: ProbePaths }, context: { readonly signal: AbortSignal }): Promise<HostProbeOutput> => {
      if (typeof deps.spawn !== "function") return UNAVAILABLE;
      try {
        return await runProbe(deps.spawn as typeof processSdk.experimental_spawnHostProcess, input.paths, context.signal);
      } catch {
        return UNAVAILABLE;
      }
    },
  };
}
