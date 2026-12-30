// Двойник хоста для P7-14: тред, окружение, диск рабочей копии и версии; считает все чтения.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import { createCheckPrepare, type CheckPrepareOptions } from "../../src/adapters/bb/check-prepare.ts";
import { checkStore } from "../../src/composition/checks.ts";
import { acceptTarget } from "../../src/core/application/ops/task.ts";
import type { CommandActor } from "../../src/core/application/envelope.ts";
import { checkRunGoal } from "../../src/core/application/ops/checks.ts";
import type { Result } from "../../src/core/application/result.ts";
import type { CommandRun } from "../../src/core/ports/file-check.ts";
import type { Sanitizer } from "../../src/core/storage/sanitizer.ts";
import { OWNER } from "./ops-kit.ts";
import { checksWorld, type Register, type Send } from "./checks-kit.ts";

export interface HostState {
  /** Абсолютный путь → текст файла; нет ключа — `ENOENT`. */
  files: Record<string, string>;
  environmentId: string | null;
  environment: { hostId: string; path: string };
  bbVersion: string | null;
  osVersion: string | null;
  /** Подмена чтения файла: отказ, зависание, иной ответ. */
  read?: ((path: string) => Promise<unknown>) | undefined;
  /** Есть ли рабочая копия на host; `"unknown"` — host не отвечает, `"unanswered"` — пути нет в ответе. */
  rootExists: boolean | "unknown" | "unanswered";
  /** К4: исход команды проверки по её тексту; строка — host не ответил. Нет ключа — код 0. */
  commands: Record<string, Pick<CommandRun, "exitCode"> & Partial<CommandRun> | string>;
  /** Пока не разрешён — команда «идёт». */
  gate?: Promise<void> | undefined;
  /** К4: отпечаток рабочей копии; `null` — не читается. */
  state: string | null;
  /** Своя рабочая копия треда: тред → путь; без записи все треды смотрят в `environment`. */
  copies?: Record<string, string>;
  /** Треды, которых у хоста больше нет. */
  gone?: readonly string[];
}

/** Host-вход плагина: два метода проверки командами. */
function commandHosts(host: HostState, seen: (method: string, args: Record<string, unknown>) => void): BbPluginApi["hosts"] {
  return {
    experimental_client: () => ({
      call: async (method: string, input: { command?: string }, { hostId }: { hostId: string }) => {
        const { timeoutMs, ...rest } = input as Record<string, unknown>;
        seen(method, { hostId, ...rest, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
        if (method === "workspaceState") return { state: host.state };
        await host.gate;
        const answer = host.commands[input.command!] ?? { exitCode: 0 };
        if (typeof answer === "string") throw new Error(answer);
        return { timedOut: false, tail: "", durationMs: 7, missing: false, ...answer };
      },
    }),
  } as unknown as BbPluginApi["hosts"];
}

type Options = Partial<Pick<CheckPrepareOptions, "simulated" | "timeoutMs" | "sdkVersion" | "acceptGoal">> & {
  register?: Register;
  sanitizer?: Sanitizer;
  /** Настоящий host-вход вместо двойника команд. */
  hosts?: BbPluginApi["hosts"];
};

/** Тред → окружение → рабочая копия; у треда со своей копией своё окружение. */
function workspaces(host: HostState, seen: (method: string, args: Record<string, unknown>) => void) {
  const own = (threadId: unknown): string | undefined => host.copies?.[String(threadId)];
  return {
    threads: {
      get: async (args: Record<string, unknown>) => {
        seen("threads.get", args);
        if (host.gone?.includes(String(args["threadId"]))) throw Object.assign(new Error("404 not_found"), { status: 404, code: "not_found" });
        return { id: args["threadId"], environmentId: own(args["threadId"]) === undefined ? host.environmentId : `copy:${String(args["threadId"])}` };
      },
    },
    environments: {
      get: async (args: Record<string, unknown>) => (seen("environments.get", args), {
        ...host.environment, path: own(String(args["environmentId"]).replace(/^copy:/, "")) ?? host.environment.path,
      }),
    },
  };
}

export function checkWorld(options: Options = {}) {
  const host: HostState = {
    files: { "/w/t1/REPORT.md": "Готово: отчёт" }, environmentId: "env1", environment: { hostId: "h1", path: "/w/t1" },
    bbVersion: "0.52.0", osVersion: "15.0", rootExists: true, commands: {}, state: `git:${"a".repeat(40)}:${"0".repeat(64)}`,
  };
  const calls: { method: string; args: Record<string, unknown> }[] = [];
  const seen = (method: string, args: Record<string, unknown>): void => {
    const { signal: _signal, ...rest } = args;
    calls.push({ method, args: rest });
  };
  const { register, sanitizer, hosts: given, ...prepareOptions } = options;
  const prepare = createCheckPrepare({ goal: checkRunGoal(checkStore), acceptGoal: acceptTarget, store: checkStore, sdkVersion: "0.6.255", ...prepareOptions });
  const w = checksWorld({ observation: prepare.observation, ...(register === undefined ? {} : { register }), ...(sanitizer === undefined ? {} : { sanitizer }) });
  const sdk = {
    ...workspaces(host, seen),
    files: {
      read: async (args: { path: string } & Record<string, unknown>) => {
        seen("files.read", args);
        if (host.read !== undefined) return host.read(args.path);
        const content = host.files[args.path];
        if (content === undefined) throw Object.assign(new Error("not found"), { status: 404, code: "ENOENT" });
        const bytes = Buffer.from(content, "utf8");
        return { path: args.path, content, contentEncoding: "utf8", sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length };
      },
    },
    system: { version: async (args: Record<string, unknown>) => (seen("system.version", args), { currentVersion: host.bbVersion }) },
    hosts: {
      get: async (args: Record<string, unknown>) => (seen("hosts.get", args), { id: args["hostId"], os: host.osVersion === null ? null : { version: host.osVersion } }),
      pathsExist: async (args: { paths: string[] } & Record<string, unknown>) => {
        seen("hosts.pathsExist", args);
        if (host.rootExists === "unknown") throw new Error("host offline");
        if (host.rootExists === "unanswered") return { existence: {} };
        return { existence: Object.fromEntries(args.paths.map((path) => [path, host.rootExists])) };
      },
    },
  } as unknown as BbPluginApi["sdk"];
  const hosts = given ?? commandHosts(host, seen);
  const start = () => prepare.transports({
    bb: { sdk, hosts }, application: w.application as never, storage: { uow: w.k.uow }, permissions: { forExecute: w.deps.guard },
    clock: { now: () => w.k.clock.now }, boundary: w.k.subjects.boundary, ownerProof: w.k.subjects.ownerProof,
  });
  start();

  /** `check.run` тем путём, которым его исполнит транспорт. */
  const verify = async (over: Send & { payload?: unknown } = {}, actor: CommandActor = OWNER): Promise<Result> => {
    const body = w.envelope("check.run", over.payload ?? {}, over);
    return prepare.execute(body, w.k.evidence(actor, body));
  };
  return { ...w, host, calls, prepare, verify, reads: (method: string) => calls.filter((call) => call.method === method).map((call) => call.args) };
}
